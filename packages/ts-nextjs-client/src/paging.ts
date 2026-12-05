import { pagingStrategy, type PagingStrategy } from "@abhigyakrishna/tspgen-core";
import type { TsHeader, TsOperation, TsPaging, TsPagingField, TsPagingParam } from "@abhigyakrishna/tspgen-typescript";

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const str = (value: string) => JSON.stringify(value);

/** `root.key` / `root["key"]`, optionally through `?.`. */
export function access(root: string, key: string, optional = false): string {
  if (IDENTIFIER.test(key)) return `${root}${optional ? "?." : "."}${key}`;
  return `${root}${optional ? "?." : ""}[${str(key)}]`;
}

/** `...{ key: value }`, spread only when the value is defined (exactOptionalPropertyTypes). */
function setMember(key: string, value: string): string {
  return `...(${value} === undefined ? {} : { ${member(key, value)} })`;
}

/** `{ key: value }` member text. */
function member(key: string, value: string): string {
  return `${IDENTIFIER.test(key) ? key : str(key)}: ${value}`;
}

/** Reads a paging field of a page (`page.links?.next`) and whether the result may be undefined/null. */
export function readField(field: TsPagingField, root: string): { expr: string; nullable: boolean } {
  let expr = root;
  let nullable = false;
  for (const segment of field.path) {
    expr = access(expr, segment.key, nullable);
    nullable ||= segment.nullable;
  }
  return { expr, nullable };
}

/** How a client method takes its inputs, so paging can read and replace one of them. */
export interface CallShape {
  /** The method's arguments before its options, the paging input set to `value` when given. */
  args(value?: string): string[];
  /** The caller's value of the paging input. */
  read(): string;
  /** The type of the paging input (a TanStack Query page param). */
  inputType(): string;
  /** The page size the caller asked for, when the operation declares one. */
  pageSize?: string;
}

export type { PagingStrategy } from "@abhigyakrishna/tspgen-core";

export interface TsPagingPlan {
  strategy: PagingStrategy;
  paging: TsPaging;
  /** The input the strategy steps (token, offset or page index); absent for links. */
  input?: TsPagingParam;
  /** Method names: `<op>Pages`, `<op>Items` and, for next links, `<op>FromLink`. */
  pages: string;
  items: string;
  link?: string;
}

/**
 * The paging helpers `op` gets: undefined when it has no paging to follow (or none at all), `{ reason }` when its shape
 * is one the client cannot express (reported as unsupported-paging). `taken`: the group's/client's member names.
 */
export function pagingPlan(op: TsOperation, taken: Set<string>): TsPagingPlan | { reason: string } | undefined {
  const paging = op.paging;
  if (!paging || op.webSocket) return undefined;
  const strategy: PagingStrategy | undefined = pagingStrategy(paging);
  if (!strategy) return undefined;
  const r = op.result;
  const only = r.kind === "union" && r.decl.variants.length === 1 ? r.decl.variants[0] : undefined;
  if (
    r.kind === "single"
      ? r.stream || r.read || r.headBoolean || r.type.text === "void"
      : !only?.body || only.stream || only.read
  ) {
    return {
      reason: "returns several success responses or no JSON or XML body, which the client does not read as one page",
    };
  }
  const located = only ? locate(paging, only.headers) : paging;
  const input =
    strategy === "token"
      ? paging.continuationToken!.request
      : strategy === "offset"
        ? paging.offset
        : strategy === "pageIndex"
          ? paging.pageIndex
          : undefined;
  if (
    input?.location === "body" &&
    (op.body?.kind !== "single" || op.body.binary || op.body.text || op.body.jsonLines || op.body.rawStream)
  ) {
    return { reason: "sends its paging input in a non-JSON body" };
  }
  if (input && (strategy === "offset" || strategy === "pageIndex")) {
    const param = op.params.find((p) => p.name === input.name);
    if (input.location === "body" || param?.type.text.replaceAll(/ \| (undefined|null)$/g, "") !== "number") {
      return { reason: `declares its @${strategy} outside the parameters or with a type other than number` };
    }
  }
  const name = (suffix: string) => memberNamed(`${op.name}${suffix}`, taken);
  return {
    strategy,
    paging: located,
    ...(input ? { input } : {}),
    pages: name("Pages"),
    items: name("Items"),
    ...(strategy === "link" ? { link: name("FromLink") } : {}),
  };
}

/** A member name not in `taken`, which it is added to. */
export function memberNamed(base: string, taken: Set<string>): string {
  let candidate = base;
  for (let i = 2; taken.has(candidate); i++) candidate = `${base}${i}`;
  taken.add(candidate);
  return candidate;
}

/** The paging values of a result with response headers: in its `body` or `headers`. */
function locate(paging: TsPaging, headers: readonly TsHeader[]): TsPaging {
  const field = (f: TsPagingField): TsPagingField => {
    if (f.location === "body") return { ...f, path: [{ key: "body", nullable: false }, ...f.path] };
    const header = headers.find((h) => h.wireName.toLowerCase() === f.header?.toLowerCase());
    return {
      ...f,
      path: [
        { key: "headers", nullable: false },
        { key: header?.name ?? f.header ?? "", nullable: header?.optional ?? true },
      ],
    };
  };
  return {
    ...paging,
    items: field(paging.items),
    ...(paging.nextLink ? { nextLink: field(paging.nextLink) } : {}),
    ...(paging.prevLink ? { prevLink: field(paging.prevLink) } : {}),
    ...(paging.firstLink ? { firstLink: field(paging.firstLink) } : {}),
    ...(paging.lastLink ? { lastLink: field(paging.lastLink) } : {}),
    ...(paging.continuationToken
      ? { continuationToken: { ...paging.continuationToken, response: field(paging.continuationToken.response) } }
      : {}),
  };
}

/** The page size input usable for stopping (a parameter, not a body property). */
export function pageSizeParam(plan: TsPagingPlan): TsPagingParam | undefined {
  const size = plan.paging.pageSize;
  return size && size.location !== "body" ? size : undefined;
}

/** The items of `page` as an array expression. */
export function itemsExpr(plan: TsPagingPlan, page: string): string {
  const { expr, nullable } = readField(plan.paging.items, page);
  return nullable ? `(${expr} ?? [])` : expr;
}

/**
 * Body lines of `<op>Pages` (an async generator): `call(args)` is the awaited method call for one page,
 * `linkCall(link)` the call fetching the page at a next link.
 */
export function pagesLines(
  plan: TsPagingPlan,
  shape: CallShape,
  call: (args: string[]) => string,
  linkCall: (link: string) => string,
  opName: string,
): string[] {
  const empty = (v: string) => `${v} === undefined || ${v} === null || String(${v}) === ""`;
  if (plan.strategy === "link") {
    const next = readField(plan.paging.nextLink!, "page").expr;
    return [
      `let page = await ${call(shape.args())};`,
      "yield page;",
      "const seen = new Set<string>();",
      "for (;;) {",
      `  const next = ${next};`,
      `  if (${empty("next")}) return;`,
      "  const link = String(next);",
      `  if (seen.has(link)) throw new Error(\`${opName} returned the next link \${link} twice\`);`,
      "  seen.add(link);",
      `  page = await ${linkCall("link")};`,
      "  yield page;",
      "}",
    ];
  }
  if (plan.strategy === "token") {
    const next = readField(plan.paging.continuationToken!.response, "page").expr;
    return [
      `let cursor = ${shape.read()};`,
      "const seen = new Set<string>();",
      "for (;;) {",
      `  const page = await ${call(shape.args("cursor"))};`,
      "  yield page;",
      `  const next = ${next};`,
      `  if (${empty("next")}) return;`,
      `  if (seen.has(String(next))) throw new Error(\`${opName} returned the continuation token \${String(next)} twice\`);`,
      "  seen.add(String(next));",
      "  cursor = next;",
      "}",
    ];
  }
  return [
    `let position = ${shape.read()} ?? 0;`,
    "for (;;) {",
    `  const page = await ${call(shape.args("position"))};`,
    "  yield page;",
    `  const count = ${itemsExpr(plan, "page")}.length;`,
    "  if (count === 0) return;",
    ...(shape.pageSize
      ? [`  const size = ${shape.pageSize};`, "  if (size !== undefined && size !== null && count < size) return;"]
      : []),
    `  position += ${plan.strategy === "offset" ? "count" : "1"};`,
    "}",
  ];
}

/**
 * The TanStack Query `useInfiniteQuery` options of a paging operation: `call(args)` calls the client method,
 * `linkCall(pageParam)` the next-link method.
 */
export function infiniteOptions(
  plan: TsPagingPlan,
  shape: CallShape,
  call: (args: string[]) => string,
  linkCall: (link: string) => string,
): { pageParam: string; lines: string[] } {
  if (plan.strategy === "link") {
    const next = readField(plan.paging.nextLink!, "page").expr;
    return {
      pageParam: "string | undefined",
      lines: [
        `queryFn: ({ pageParam, signal }) => (pageParam === undefined ? ${call(shape.args())} : ${linkCall("pageParam")}),`,
        "initialPageParam: undefined as string | undefined,",
        "getNextPageParam: (page) => {",
        `  const next = ${next};`,
        '  return next === undefined || next === null || String(next) === "" ? undefined : String(next);',
        "},",
      ],
    };
  }
  if (plan.strategy === "token") {
    const next = readField(plan.paging.continuationToken!.response, "page").expr;
    return {
      pageParam: shape.inputType(),
      lines: [
        `queryFn: ({ pageParam, signal }) => ${call(shape.args("pageParam"))},`,
        `initialPageParam: ${shape.read()},`,
        "getNextPageParam: (page, _pages, last) => {",
        `  const next = ${next};`,
        '  return next === undefined || next === null || String(next) === "" || next === last ? undefined : next;',
        "},",
      ],
    };
  }
  return {
    pageParam: "number",
    lines: [
      `queryFn: ({ pageParam, signal }) => ${call(shape.args("pageParam"))},`,
      `initialPageParam: ${shape.read()} ?? 0,`,
      "getNextPageParam: (page, _pages, last) => {",
      `  const count = ${itemsExpr(plan, "page")}.length;`,
      ...(shape.pageSize ? [`  const size = ${shape.pageSize};`] : []),
      `  return count === 0${shape.pageSize ? " || (size !== undefined && size !== null && count < size)" : ""} ? undefined : last + ${plan.strategy === "offset" ? "count" : "1"};`,
      "},",
    ],
  };
}

/**
 * Grouped style: the method takes one params object (`params`, of type `paramsType`; none when the operation has no
 * inputs) before its options.
 */
export function groupedShape(
  op: TsOperation,
  plan: TsPagingPlan,
  params: string,
  paramsType: string,
  hasParams: boolean,
): CallShape {
  const input = plan.input;
  const body = op.body;
  const size = pageSizeParam(plan);
  return {
    args(value) {
      if (!hasParams) return [];
      if (value === undefined || !input) return [params];
      if (input.location === "body") {
        return [
          `{ ...${params}, ${member(body!.name, `{ ...${access(params, body!.name)}, ${setMember(input.name, value)} }`)} }`,
        ];
      }
      return [`{ ...${params}, ${setMember(input.name, value)} }`];
    },
    read() {
      if (!input) return "undefined";
      if (input.location === "body") return access(access(params, body!.name), input.name, body!.optional);
      return access(params, input.name);
    },
    inputType() {
      if (!input) return "undefined";
      if (input.location === "body") return `NonNullable<${paramsType}[${str(body!.name)}]>[${str(input.name)}]`;
      return `${paramsType}[${str(input.name)}]`;
    },
    ...(size ? { pageSize: access(params, size.name) } : {}),
  };
}

/**
 * Flat style: positional arguments (path parameters, body, query object, header object, cookie object) under the
 * given local names; `varsType` is the type whose keys (`query`, `body`, path parameter names) hold them, for page
 * param types.
 */
export function flatShape(
  op: TsOperation,
  plan: TsPagingPlan,
  slots: { path: { name: string; local: string }[]; body?: string; query?: string; headers?: string; cookies?: string },
  optionalObjects: boolean,
  varsType?: string,
): CallShape {
  const input = plan.input;
  const size = pageSizeParam(plan);
  const objectOf = (location: TsPagingParam["location"]) =>
    location === "query"
      ? slots.query
      : location === "header"
        ? slots.headers
        : location === "cookie"
          ? slots.cookies
          : location === "body"
            ? slots.body
            : undefined;
  const varsKey = (location: TsPagingParam["location"]) =>
    location === "query" ? "query" : location === "header" ? "headers" : location === "cookie" ? "cookies" : "body";
  const readParam = (p: TsPagingParam) => {
    if (p.location === "path") return slots.path.find((x) => x.name === p.name)?.local ?? p.name;
    const key = p.location === "body" ? p.name : p.wireName;
    return access(objectOf(p.location)!, key, optionalObjects || (p.location === "body" && op.body?.optional === true));
  };
  return {
    args(value) {
      const replace = (slot: string, location: TsPagingParam["location"]) => {
        if (value === undefined || !input || input.location !== location) return slot;
        return `{ ...${slot}, ${setMember(input.location === "body" ? input.name : input.wireName, value)} }`;
      };
      return [
        ...slots.path.map((p) =>
          value !== undefined && input?.location === "path" && input.name === p.name ? value : p.local,
        ),
        ...(slots.body ? [replace(slots.body, "body")] : []),
        ...(slots.query ? [replace(slots.query, "query")] : []),
        ...(slots.headers ? [replace(slots.headers, "header")] : []),
        ...(slots.cookies ? [replace(slots.cookies, "cookie")] : []),
      ];
    },
    read: () => (input ? readParam(input) : "undefined"),
    inputType() {
      if (!input || !varsType) return "unknown";
      if (input.location === "path") return `${varsType}[${str(input.name)}]`;
      return `NonNullable<${varsType}[${str(varsKey(input.location))}]>[${str(input.location === "body" ? input.name : input.wireName)}]`;
    },
    ...(size ? { pageSize: readParam(size) } : {}),
  };
}

/** What templates/ts-nextjs/paging-methods.eta renders for one operation (both client styles). */
export interface PagingView {
  op: string;
  strategy: TsPagingPlan["strategy"];
  pages: string;
  items: string;
  signature: string;
  pageType: string;
  itemType: string;
  pagesLines: string[];
  itemsLine: string;
  pageSize: boolean;
  link?: { name: string; lines: string[] };
  /** `page-links`: methods fetching the page another link of a page points to. */
  links?: { name: string; kind: string; next: string; call: string }[];
  /** grouped style: the React Query infinite hook. */
  infinite?: { hook: string; pageParam: string; lines: string[]; key: string };
  plan: TsPagingPlan;
}

/** `page-links`: the previous/first/last page methods of an operation following next links. */
export function pageLinkViews(
  plan: TsPagingPlan,
  opName: string,
  taken: Set<string>,
  linkCall: (link: string) => string,
): NonNullable<PagingView["links"]> {
  if (!plan.link) return [];
  return (["prev", "first", "last"] as const).flatMap((kind) => {
    const field = plan.paging[`${kind}Link`];
    if (!field) return [];
    const name = memberNamed(`${opName}${kind.charAt(0).toUpperCase()}${kind.slice(1)}Page`, taken);
    return [
      {
        name,
        kind: kind === "prev" ? "previous" : kind,
        next: readField(field, "from").expr,
        call: linkCall("String(target)"),
      },
    ];
  });
}
