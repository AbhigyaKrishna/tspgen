import {
  pagingStrategy,
  type PagingStrategy,
  type PagingFieldIR,
  type PagingIR,
  type PagingParamIR,
  type TypeRef,
} from "@abhigyakrishna/tspgen-core";
import {
  goName,
  typeUse,
  type GoField,
  type GoHTTPOperation,
  type GoIR,
  type GoOperation,
} from "@abhigyakrishna/tspgen-go";
import { authLiteral, errorMapping, successBranch, type ClientMethodContext, type ClientOperation } from "./method.js";

export interface GoPaging {
  pages: string;
  items: string;
  link?: string;
  /** Page helpers (features.page-links). */
  helpers: string[];
  lines: string[];
}

type Strategy = PagingStrategy;

interface Access {
  /** Conditions guarding the read, outermost first. */
  guards: string[];
  expr: string;
  pointer: boolean;
}

/** Reads a header or body field of `page`, nil-checking every pointer along the way. */
function access(field: PagingFieldIR, op: ClientOperation, root: TypeRef, ir: GoIR): Access | undefined {
  const guards: string[] = [];
  let expr = "page";
  let pointer = typeUse(root, ir).pointer;
  if (!op.simple) {
    guards.push("page != nil");
    if (field.location === "header") {
      const header = op.successes[0].headers.find(
        (item) => item.wireName.toLowerCase() === field.header?.toLowerCase(),
      );
      return header?.codec === "text"
        ? { guards, expr: `page.${header.field}`, pointer: header.type.startsWith("*") }
        : undefined;
    }
    expr = `page.${op.successes[0].body!.field}`;
  }
  if (field.location !== "body") return undefined;
  let ref: TypeRef | undefined = root;
  for (const segment of field.path) {
    if (pointer) guards.push(`${expr} != nil`);
    const id: string | undefined = segment.model ?? (ref?.kind === "named" ? ref.id : undefined);
    const decl: GoIR["declarations"][number] | undefined = ir.declarations.find((item) => item.id === id);
    if (decl?.kind !== "struct") return undefined;
    const goField: GoField | undefined = decl.fields.find((item: GoField) => item.wireName === segment.wireName);
    if (!goField) return undefined;
    expr = `${expr}.${goField.name}`;
    pointer = goField.type.pointer;
    ref = goField.ref.kind === "nullable" ? goField.ref.of : goField.ref;
  }
  return { guards, expr, pointer };
}

function read(target: string, found: Access, convert = ""): string[] {
  const guards = [...found.guards, ...(found.pointer ? [`${found.expr} != nil`] : [])];
  const value = found.pointer ? `*${found.expr}` : found.expr;
  const assign = `${target} = ${convert}${convert ? `(${value})` : value}`;
  return guards.length ? [`if ${guards.join(" && ")} {`, assign, "}"] : [assign];
}

function requestField(op: GoHTTPOperation, input: PagingParamIR): GoHTTPOperation["params"][number] | undefined {
  if (input.location === "body") return undefined;
  return op.params.find((param) => param.location === input.location && param.wireName === input.wireName);
}

/** Pages/Items iterators (and FromLink for next links) of a @list operation, or a reason it gets none. */
export function pagingMethods(
  source: GoOperation,
  op: ClientOperation,
  ir: GoIR,
  client: string,
  ctx: ClientMethodContext,
): GoPaging | undefined {
  const paging: PagingIR | undefined = source.paging;
  if (!paging) return undefined;
  const strategy: Strategy | undefined = pagingStrategy(paging);
  const success = source.successes[0];
  const pageLinks = ctx.pageLinks
    ? (
        [
          ["Prev", paging.prevLink],
          ["First", paging.firstLink],
          ["Last", paging.lastLink],
        ] as const
      ).filter(([, field]) => field)
    : [];
  const inHeaders = [paging.nextLink, paging.continuationToken?.response, ...pageLinks.map(([, field]) => field)].some(
    (field) => field?.location === "header",
  );
  if (source.successes.length !== 1 || (!op.simple && !inHeaders)) return undefined;
  if (!strategy || (success.body?.kind !== "json" && success.body?.kind !== "xml")) return undefined;
  const root = success.body.type;
  const items = access(paging.items, op, root, ir);
  if (!items) return undefined;
  const pageType = op.responseType!;
  const itemType = typeUse(paging.itemType, ir).text;
  const pages = `${op.name}Pages`;
  const lines: string[] = [];
  const itemsOf = [
    `func ${goName(op.name, ir.options.naming)}PageItems(page ${pageType}) (items []${itemType}) {`,
    ...read("items", items),
    "return",
    "}",
  ];
  const step: string[] = [];
  let input: GoHTTPOperation["params"][number] | undefined;
  if (strategy === "link" || strategy === "token") {
    const field = strategy === "link" ? paging.nextLink! : paging.continuationToken!.response;
    const found = access(field, op, root, ir);
    if (!found) return undefined;
    if (strategy === "token") {
      input = requestField(op, paging.continuationToken!.request);
      if (!input) return undefined;
    }
    step.push(
      "var next string",
      ...read("next", found, "fmt.Sprint"),
      'if next == "" {',
      "return",
      "}",
      "if seen[next] {",
      `var zero ${pageType}`,
      `yield(zero, fmt.Errorf("${op.name}: the ${strategy === "link" ? "next link" : "continuation token"} %s was returned twice", next))`,
      "return",
      "}",
      "seen[next] = true",
    );
    if (strategy === "link") step.push("link = next");
    else {
      const type = typeUse(sourceParamType(source, input!.wireName, input!.location), ir).text;
      step.push(
        `token := ${type}(next)`,
        input!.optional ? `request.${input!.field} = &token` : `request.${input!.field} = token`,
      );
    }
  } else {
    input = requestField(op, (strategy === "offset" ? paging.offset : paging.pageIndex)!);
    if (!input) return undefined;
    const type = typeUse(sourceParamType(source, input.wireName, input.location), ir).text;
    if (!/^u?int(8|16|32|64)?$|^float(32|64)$/.test(type)) return undefined;
    const isFloat = type.startsWith("float");
    const size = paging.pageSize ? requestField(op, paging.pageSize) : undefined;
    const sizeType = size ? typeUse(sourceParamType(source, size.wireName, size.location), ir).text : undefined;
    const numericSize = sizeType !== undefined && /^u?int(8|16|32|64)?$|^float(32|64)$/.test(sizeType);
    const sizeCheck: string[] = [];
    if (size) {
      if (numericSize) {
        sizeCheck.push(
          size.optional
            ? `if request.${size.field} != nil && count < int(*request.${size.field}) {`
            : `if count < int(request.${size.field}) {`,
          "return",
          "}",
        );
      } else {
        const valueExpr = size.optional ? `*request.${size.field}` : `request.${size.field}`;
        sizeCheck.push(
          ...(size.optional ? [`if request.${size.field} != nil {`] : []),
          `if limit, parseErr := strconv.Atoi(fmt.Sprint(${valueExpr})); parseErr == nil && count < limit {`,
          "return",
          "}",
          ...(size.optional ? ["}"] : []),
        );
      }
    }
    const current = input.optional ? `request.${input.field}` : `&request.${input.field}`;
    const delta = strategy === "offset" ? "count" : "1";
    const overflowCheck = isFloat ? "next <= current" : `int(delta) != ${delta} || next <= current`;
    step.push(
      "count := len(pageItems(page))",
      "if count == 0 {",
      "return",
      "}",
      ...sizeCheck,
      `var current ${type}`,
      `if value := ${current}; value != nil {`,
      "current = *value",
      "}",
      `delta := ${type}(${delta})`,
      "next := current + delta",
      `if ${overflowCheck} {`,
      `var zero ${pageType}`,
      `yield(zero, fmt.Errorf("${op.name}: ${strategy} overflow"))`,
      "return",
      "}",
      input.optional ? `request.${input.field} = &next` : `request.${input.field} = next`,
    );
  }
  const describe =
    strategy === "link"
      ? "following each page's next link until a page has none (a repeated link fails)"
      : strategy === "token"
        ? "sending each page's continuation token back until a page has none (a repeated token fails)"
        : `advancing the ${strategy === "offset" ? "offset by each page's item count" : "page index by one"} until a page is empty`;
  lines.push(
    `// ${pages} iterates the pages of ${op.name}, ${describe}. A failure is yielded last.`,
    `func (c *${client}) ${pages}(ctx context.Context, request ${op.request.name}) func(yield func(${pageType}, error) bool) {`,
    `return func(yield func(${pageType}, error) bool) {`,
    `pageItems := ${goName(op.name, ir.options.naming)}PageItems`,
    "_ = pageItems",
    ...(strategy === "link" || strategy === "token" ? ["seen := map[string]bool{}"] : []),
    ...(strategy === "link" ? ['link := ""'] : []),
    "for {",
    `var page ${pageType}`,
    "var err error",
    ...(strategy === "link"
      ? [
          'if link == "" {',
          `page, err = c.${op.name}(ctx, request)`,
          "} else {",
          `page, err = c.${op.name}FromLink(ctx, link, request)`,
          "}",
        ]
      : [`page, err = c.${op.name}(ctx, request)`]),
    "if err != nil {",
    "yield(page, err)",
    "return",
    "}",
    "if !yield(page, nil) {",
    "return",
    "}",
    ...step,
    "}",
    "}",
    "}",
    "",
    `// ${op.name}Items iterates the items of every page of ${op.name} (see ${pages}).`,
    `func (c *${client}) ${op.name}Items(ctx context.Context, request ${op.request.name}) func(yield func(${itemType}, error) bool) {`,
    `return func(yield func(${itemType}, error) bool) {`,
    `c.${pages}(ctx, request)(func(page ${pageType}, err error) bool {`,
    "if err != nil {",
    `var zero ${itemType}`,
    "yield(zero, err)",
    "return false",
    "}",
    `for _, item := range ${goName(op.name, ir.options.naming)}PageItems(page) {`,
    "if !yield(item, nil) {",
    "return false",
    "}",
    "}",
    "return true",
    "})",
    "}",
    "}",
    "",
    ...itemsOf,
  );
  let link: string | undefined;
  const helpers: string[] = [];
  for (const [kind, field] of pageLinks) {
    const found = access(field!, op, root, ir);
    if (!found) continue;
    const name = `${op.name}${kind}Page`;
    helpers.push(name);
    lines.push(
      "",
      `// ${name} fetches the ${kind === "Prev" ? "previous" : kind.toLowerCase()} page named by page's link; ErrNoPage when it has none.`,
      `func (c *${client}) ${name}(ctx context.Context, page ${pageType}, request ${op.request.name}) (result ${pageType}, err error) {`,
      "var link string",
      ...read("link", found, "fmt.Sprint"),
      'if link == "" {',
      "err = ErrNoPage",
      "return",
      "}",
      `return c.${op.name}FromLink(ctx, link, request)`,
      "}",
    );
  }
  if (strategy === "link" || helpers.length) {
    link = `${op.name}FromLink`;
    const auth = authLiteral(ctx);
    lines.push(
      "",
      `// ${link} fetches the page of ${op.name} at link (absolute, or relative to BaseURL); credentials are sent only to the same origin.`,
      `func (c *${client}) ${link}(ctx context.Context, link string, request ${op.request.name}) (result ${pageType}, err error) {`,
      `req, err := c.new${op.name}Request(ctx, request)`,
      "if err != nil {",
      "return",
      "}",
      "target, err := url.Parse(link)",
      "if err != nil {",
      "return",
      "}",
      'base, parseErr := url.Parse(strings.TrimRight(c.BaseURL, "/") + "/")',
      "if parseErr != nil {",
      "err = parseErr",
      "return",
      "}",
      "if !target.IsAbs() {",
      'if target.Host != "" {',
      "target = base.ResolveReference(target)",
      "} else {",
      'target = base.ResolveReference(&url.URL{Path: strings.TrimPrefix(target.Path, "/"), RawQuery: target.RawQuery})',
      "}",
      "}",
      "trusted := sameOrigin(base, target)",
      "getReq, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)",
      "if err != nil {",
      "return",
      "}",
      "for name, values := range req.Header {",
      'if strings.EqualFold(name, "Content-Type") {',
      "continue",
      "}",
      'if !trusted && (strings.EqualFold(name, "Authorization") || strings.EqualFold(name, "Cookie")) {',
      "continue",
      "}",
      "getReq.Header[name] = append([]string(nil), values...)",
      "}",
      ...(auth !== "nil"
        ? [
            "var sendAuth [][]string",
            "if trusted {",
            `sendAuth = ${auth}`,
            "}",
            "resp, err := c.send(getReq, sendAuth)",
          ]
        : ["resp, err := c.send(getReq, nil)"]),
      "if err != nil {",
      "return",
      "}",
      `payload, err := readResponse(resp, ${ctx.maxResponseSize})`,
      "if err != nil {",
      "return",
      "}",
      ...(op.simple ? [] : ["status := resp.StatusCode"]),
      op.simple ? `if resp.StatusCode != ${op.status} {` : `if !(${op.successes[0].condition}) {`,
      "err = &HTTPError{StatusCode: resp.StatusCode, Body: payload, Header: resp.Header}",
      ...errorMapping(op, ctx),
      "return",
      "}",
      ...successBranch(op, op.successes[0], ctx, false),
      "return",
      "}",
    );
  }
  return { pages, items: `${op.name}Items`, ...(link ? { link } : {}), helpers, lines };
}

function sourceParamType(op: GoOperation, wireName: string, location: string): TypeRef {
  return op.params.find((param) => param.wireName === wireName && param.location === location)!.type;
}
