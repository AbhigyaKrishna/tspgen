import type { PagingFieldIR, PagingIR, PagingParamIR, TypeRef } from "@abhigyakrishna/tspgen-core";
import { goName, typeUse, type GoField, type GoHTTPOperation, type GoIR, type GoOperation } from "@abhigyakrishna/tspgen-go";

export interface GoPaging {
  pages: string;
  items: string;
  link?: string;
  lines: string[];
}

type Strategy = "link" | "token" | "offset" | "pageIndex";

interface Access {
  /** Conditions guarding the read, outermost first. */
  guards: string[];
  expr: string;
  pointer: boolean;
}

/** Reads a body field of `page`, nil-checking every pointer along the way. */
function access(field: PagingFieldIR, root: TypeRef, ir: GoIR): Access | undefined {
  if (field.location !== "body") return undefined;
  const guards: string[] = [];
  let expr = "page";
  let pointer = typeUse(root, ir).pointer;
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
  source: GoOperation, op: GoHTTPOperation, ir: GoIR, client: string,
  call: { auth: string; maxResponseSize: number; wire: { ignoreUnknown: boolean; validate: boolean; defaults: boolean } },
): GoPaging | undefined {
  const paging: PagingIR | undefined = source.paging;
  if (!paging) return undefined;
  const strategy: Strategy | undefined = paging.nextLink ? "link" : paging.continuationToken ? "token" : paging.offset ? "offset" : paging.pageIndex ? "pageIndex" : undefined;
  const success = source.successes[0]!;
  if (!strategy || !op.simple || success.body?.kind !== "json") return undefined;
  const root = success.body.type;
  const items = access(paging.items, root, ir);
  if (!items) return undefined;
  const pageType = op.responseType!;
  const itemType = typeUse(paging.itemType, ir).text;
  const pages = `${op.name}Pages`;
  const lines: string[] = [];
  const itemsOf = [`func ${goName(op.name, ir.options.naming)}PageItems(page ${pageType}) (items []${itemType}) {`, ...read("items", items), "return", "}"];
  const step: string[] = [];
  let input: GoHTTPOperation["params"][number] | undefined;
  if (strategy === "link" || strategy === "token") {
    const field = strategy === "link" ? paging.nextLink! : paging.continuationToken!.response;
    const found = access(field, root, ir);
    if (!found) return undefined;
    if (strategy === "token") {
      input = requestField(op, paging.continuationToken!.request);
      if (!input) return undefined;
    }
    step.push("var next string", ...read("next", found, "fmt.Sprint"), 'if next == "" {', "return", "}",
      "if seen[next] {", `yield(page, fmt.Errorf("${op.name}: the ${strategy === "link" ? "next link" : "continuation token"} %s was returned twice", next))`, "return", "}",
      "seen[next] = true");
    if (strategy === "link") step.push("link = next");
    else {
      const type = typeUse(sourceParamType(source, input!.wireName, input!.location), ir).text;
      step.push(`token := ${type}(next)`, input!.optional ? `request.${input!.field} = &token` : `request.${input!.field} = token`);
    }
  } else {
    input = requestField(op, (strategy === "offset" ? paging.offset : paging.pageIndex)!);
    if (!input) return undefined;
    const type = typeUse(sourceParamType(source, input.wireName, input.location), ir).text;
    if (!/^u?int(8|16|32|64)?$|^float(32|64)$/.test(type)) return undefined;
    const size = paging.pageSize ? requestField(op, paging.pageSize) : undefined;
    const current = input.optional ? `request.${input.field}` : `&request.${input.field}`;
    step.push(
      "count := len(pageItems(page))",
      "if count == 0 {", "return", "}",
      ...(size ? [
        size.optional ? `if request.${size.field} != nil && count < int(*request.${size.field}) {` : `if count < int(request.${size.field}) {`,
        "return", "}",
      ] : []),
      `var current ${type}`,
      `if value := ${current}; value != nil {`, "current = *value", "}",
      `next := current + ${strategy === "offset" ? `${type}(count)` : "1"}`,
      input.optional ? `request.${input.field} = &next` : `request.${input.field} = next`,
    );
  }
  const describe = strategy === "link" ? "following each page's next link until a page has none (a repeated link fails)"
    : strategy === "token" ? "sending each page's continuation token back until a page has none (a repeated token fails)"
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
      ? ['if link == "" {', `page, err = c.${op.name}(ctx, request)`, "} else {", `page, err = c.${op.name}FromLink(ctx, link, request)`, "}"]
      : [`page, err = c.${op.name}(ctx, request)`]),
    "if err != nil {", "yield(page, err)", "return", "}",
    "if !yield(page, nil) {", "return", "}",
    ...step,
    "}",
    "}",
    "}",
    "",
    `// ${op.name}Items iterates the items of every page of ${op.name} (see ${pages}).`,
    `func (c *${client}) ${op.name}Items(ctx context.Context, request ${op.request.name}) func(yield func(${itemType}, error) bool) {`,
    `return func(yield func(${itemType}, error) bool) {`,
    `c.${pages}(ctx, request)(func(page ${pageType}, err error) bool {`,
    "if err != nil {", `var zero ${itemType}`, "yield(zero, err)", "return false", "}",
    `for _, item := range ${goName(op.name, ir.options.naming)}PageItems(page) {`, "if !yield(item, nil) {", "return false", "}", "}",
    "return true",
    "})",
    "}",
    "}",
    "",
    ...itemsOf,
  );
  let link: string | undefined;
  if (strategy === "link") {
    link = `${op.name}FromLink`;
    lines.push(
      "",
      `// ${link} fetches the page of ${op.name} at link (absolute, or relative to BaseURL) with the request's headers and credentials.`,
      `func (c *${client}) ${link}(ctx context.Context, link string, request ${op.request.name}) (result ${pageType}, err error) {`,
      `req, err := c.new${op.name}Request(ctx, request)`,
      "if err != nil {", "return", "}",
      "target, err := url.Parse(link)",
      "if err != nil {", "return", "}",
      "if !target.IsAbs() {",
      'base, parseErr := url.Parse(strings.TrimRight(c.BaseURL, "/") + "/")',
      "if parseErr != nil {", "err = parseErr", "return", "}",
      'target = base.ResolveReference(&url.URL{Path: strings.TrimPrefix(target.Path, "/"), RawQuery: target.RawQuery})',
      "}",
      'getReq, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)',
      "if err != nil {", "return", "}",
      "for name, values := range req.Header {", "getReq.Header[name] = values", "}",
      `resp, err := c.send(getReq, ${call.auth})`,
      "if err != nil {", "return", "}",
      `payload, err := readResponse(resp, ${call.maxResponseSize})`,
      "if err != nil {", "return", "}",
      `if resp.StatusCode != ${op.status} {`,
      "err = &HTTPError{StatusCode: resp.StatusCode, Body: payload, Header: resp.Header}",
      "return",
      "}",
      `err = models.DecodeJSON(payload, &result, ${call.wire.ignoreUnknown}, ${call.wire.validate}, ${call.wire.defaults}, ${JSON.stringify(op.responseShape)})`,
      "return",
      "}",
    );
  }
  return { pages, items: `${op.name}Items`, ...(link ? { link } : {}), lines };
}

function sourceParamType(op: GoOperation, wireName: string, location: string): TypeRef {
  return op.params.find((param) => param.wireName === wireName && param.location === location)!.type;
}
