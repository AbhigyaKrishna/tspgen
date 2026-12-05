import { NoTarget } from "@typespec/compiler";
import {
  reportUnsupportedFeature,
  type FileSpec,
  type TargetContext,
  reportDiagnostic as reportCoreDiagnostic,
} from "@abhigyakrishna/tspgen-core";
import {
  API_VERSION_FILE,
  propertyKey,
  rebase,
  relativeSpecifier,
  RESERVED_WORDS,
  renderImports,
  type TsImport,
  type TsInterface,
  type TsIR,
  type TsOperation,
  type TsHeader,
  type TsParam,
  type TsStream,
  type TsTypeUse,
} from "@abhigyakrishna/tspgen-typescript";
import { apiVersionOf } from "./api-version.js";
import { clientAuth, memberType, type AuthMember, type ClientAuth } from "./auth.js";
import { conversions, convertedImports } from "./conversions.js";
import { planEffectFile } from "./effect.js";
import { checkExactJson, encodesBodies, exactJson, exactJsonImports } from "./exact-json.js";
import { nextExtras } from "./extras.js";
import {
  HOOKS_INTERNALS,
  planFlatReactQuery,
  QUERIES_INTERNALS,
  reactQueryNames,
  varsKeyClash,
} from "./flat-react-query.js";
import { nextjsHelpers, queryObjectType } from "./helpers.js";
import { reportDiagnostic } from "./lib.js";
import type { NextClientOptions } from "./options.js";
import { OTEL_IMPORTS } from "./otel.js";
import {
  flatShape,
  itemsExpr,
  pageLinkViews,
  pagesLines,
  pagingPlan,
  type PagingView,
  type TsPagingPlan,
} from "./paging.js";
import { conditionsFor, FLAT_MEMBERS, patchOf, queryKeyPrefix, requestHelpers } from "./prepare.js";
import { clientServers, type ClientServers } from "./servers.js";

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** Error-model fields not copied onto the error class (set from the response or owned by Error). */
const RESERVED_FIELDS = new Set(["status", "message", "name", "stack", "cause", "body", "problem"]);
/**
 * Globals referenced by templates/ts-nextjs/flat-client.eta (Response, Promise, Record, RequestInit,
 * URLSearchParams, Error, JSON, String, Array, Object, globalThis, encodeURIComponent, fetch, AbortSignal,
 * Omit (RequestDefaults)). A generated declaration with one of these names shadows the global via
 * `import type { X } from "./types"` in client.ts even though only type-position uses of the global are actually
 * affected; the list is kept simple rather than narrowed to exactly which of these appear in type position. Headers,
 * Blob, File and FormData are referenced
 * through globalThis, so same-named generated types are fine. Clients with uploads also use UPLOAD_GLOBALS.
 */
const TEMPLATE_GLOBALS = new Set([
  "Response",
  "Promise",
  "Record",
  "Omit",
  "RequestInit",
  "URLSearchParams",
  "Error",
  "JSON",
  "String",
  "Array",
  "Object",
  "globalThis",
  "encodeURIComponent",
  "fetch",
  "AbortSignal",
]);
/**
 * Globals (BodyInit; Blob, File and FormData are referenced through globalThis) and module-local helpers (RawBody, PartSpec, toFormData) client.ts
 * uses when an operation uploads (multipart or file body); a generated type with one of these names clashes too.
 */
const UPLOAD_GLOBALS = ["BodyInit", "RawBody", "PartSpec", "toFormData"];
/** Module-local helpers client.ts declares when a service uses `@useAuth` (TextEncoder and btoa via globalThis). */
const AUTH_LOCALS = ["AuthScheme", "AuthEntries", "CustomAuthEntries", "resolveAuth", "base64"];
/** Globals and module-local helpers client.ts uses when an operation streams server-sent events. */
const STREAM_GLOBALS = [
  "AsyncGenerator",
  "AsyncIterable",
  "ReadableStream",
  "TextDecoder",
  "Uint8Array",
  "EventSpec",
  "RawEvent",
  "readEvents",
  "decodeEvents",
  "decodeData",
  "MAX_SSE_SIZE",
  "ReadableStreamReadResult",
  "SseReconnect",
  "SseState",
  "reconnectEvents",
  "sseDelay",
  "sseRetryable",
  "TypeError",
];
/** Names tried, in order, for a method's query-object parameter. */
const QUERY_NAMES = ["query", "queryParams", "params"];
/** Names tried, in order, for a method's trailing request-options parameter (`RequestOptions`). */
const INIT_NAMES = ["init", "requestInit", "options"];
/** Names tried, in order, for a method's header and cookie parameter objects. */
const HEADER_NAMES = ["headers", "headerParams"];
const COOKIE_NAMES = ["cookies", "cookieParams"];
const ARRAY_TYPE = /\[\]( \| null)?$|^(readonly )?Array</;
const Z: TsImport = { name: "z", from: "zod", typeOnly: false, external: true };

export interface FlatMethod {
  name: string;
  params: string;
  returnType: string;
  /** Arguments of `this.send(…)` / `this.request(…)`. */
  args: string;
  /** Void result: the method awaits `this.request(…)` and never reads the body. */
  void: boolean;
  /** zod `.parse(…)` statements run before the request (validate option). */
  checks: string[];
  /** A server-sent event or JSON Lines stream: an async generator method. */
  stream?: {
    element: string;
    events: string;
    /** Schema decoding each event. */ decode?: string;
    jsonLines?: boolean;
    /** Raw chunks expression (raw-streams). */ raw?: string;
    /** A server-sent event stream read through reconnectEvents: its method, signal and request arguments (with lastEventId). */ sse?: {
      method: string;
      signal: string;
      args: string;
    };
  };
  /** Reader of a raw (bytes, file, multipart) result: `return <read>(await this.request(…))`. */
  read?: string;
  /** A WebSocket operation: arguments of `this.socket(…)`. */
  webSocket?: string;
  /** `head-as-boolean`: a 404 answer is false. */
  headBoolean?: boolean;
  /** Several success responses / response headers: `if (…) return …;` lines over `response`. */
  variants?: string[];
  /** `@param` JSDoc lines (parameter docs and deprecation). */
  paramDocs?: string[];
  /** Schema decoding the JSON result (it contains a codec): `return <decode>.parse(await this.send(…))`. */
  decode?: string;
  docs?: string;
  deprecated?: string;
  /** Paging helpers (`<op>Pages`, `<op>Items`, `<op>FromLink`) of a `@list` operation. */
  paging?: PagingView;
}

export interface FlatErrorClass {
  name: string;
  /** Error model type name, when configured. */
  model?: string;
  fields: { key: string; type: string }[];
  required: string[];
  /** Expression passed to super(). */
  message: string;
  /** Schema decoding the error model (it contains a codec). */
  decode?: string;
}

function unsupported(op: TsOperation): string | undefined {
  const results =
    op.result.kind === "union"
      ? op.result.decl.variants.map((v) => ({
          contentType: v.body ? v.contentType : undefined,
          ok: v.stream !== undefined || v.read !== undefined || v.xml !== undefined,
        }))
      : [
          {
            contentType: op.result.contentType,
            ok: op.result.stream !== undefined || op.result.read !== undefined || op.result.xml !== undefined,
          },
        ];
  if (results.some((r) => r.contentType && !r.contentType.toLowerCase().includes("json") && !r.ok))
    return "a non-JSON response";
  if (
    op.body?.kind === "single" &&
    !op.body.binary &&
    !op.body.jsonLines &&
    !op.body.rawStream &&
    !op.body.text &&
    op.body.xml === undefined &&
    !op.body.contentType.toLowerCase().includes("json")
  )
    return "a non-JSON body";
  return undefined;
}

const PAGING_LOCALS = [
  "page",
  "next",
  "link",
  "seen",
  "cursor",
  "position",
  "count",
  "size",
  "from",
  "target",
  "response",
];

/**
 * Local names of a method's path parameters and body. A reserved word (`class`, `default`, …; also `arguments` and
 * `eval`, invalid as strict-mode parameters) and, when method bodies reference the zod import `z` (validate or
 * dates) — a parameter named `z` are renamed `<name>Value` (`<name>Value2`, … avoiding the method's other names).
 * Parameters are positional, so callers are unaffected; `<Op>Vars` keeps the public names.
 */
function localNames(op: TsOperation, usesZ: boolean, paged: boolean): { path: TsParam[]; body: string | undefined } {
  const path = op.params.filter((p) => p.location === "path");
  const names = [...path.map((p) => p.name), ...(op.body ? [op.body.name] : [])];
  const renamed = [...names];
  // Names the method bodies declare themselves.
  const r = op.result;
  const locals = new Set([
    ...(r.kind === "union" || r.read !== undefined || r.xml !== undefined || r.stream ? ["response"] : []),
    ...(r.kind === "single" && r.headBoolean ? ["error"] : []),
    ...(r.kind === "single" && r.stream ? ["events"] : []),
    ...(paged ? PAGING_LOCALS : []),
  ]);
  names.forEach((n, i) => {
    if (!RESERVED_WORDS.has(n) && n !== "arguments" && n !== "eval" && !(usesZ && n === "z") && !locals.has(n)) return;
    let replacement = `${n}Value`;
    for (let k = 2; renamed.includes(replacement) || names.includes(replacement); k++) replacement = `${n}Value${k}`;
    renamed[i] = replacement;
  });
  return {
    path: path.map((p, i) => ({ ...p, name: renamed[i] })),
    body: op.body ? renamed[path.length] : undefined,
  };
}

function method(
  op: TsOperation,
  validate: boolean,
  usesZ: boolean,
  auth: string | undefined,
  next: Record<string, unknown> | undefined,
  paging?: TsPagingPlan,
  exact = false,
  encode = false,
  otel = false,
  zod = false,
  hoistQuery?: (opName: string, schema: string) => string,
  errorName = "Error",
  pageLinks?: Set<string>,
): FlatMethod {
  const { path, body: bodyName } = localNames(op, usesZ, paging !== undefined);
  // features.opentelemetry: request() takes the route template naming the operation's span, after the path.
  const route = otel ? [JSON.stringify(op.path)] : [];
  const query = op.params.filter((p) => p.location === "query");
  // An optional path parameter stays positional: callers pass undefined to leave its segment out.
  const params = path.map((p) => `${p.name}: ${p.type.text}${p.optional ? " | undefined" : ""}`);
  const queryRequired = query.some((p) => !p.optional);
  if (op.body) {
    const optionalTail = op.body.optional && !op.params.some((p) => p.location !== "path" && !p.optional);
    params.push(
      optionalTail
        ? `${bodyName}?: ${op.body.type.text}`
        : `${bodyName}: ${op.body.type.text}${op.body.optional ? " | undefined" : ""}`,
    );
  }
  const taken = new Set([...path.map((p) => p.name), ...(bodyName ? [bodyName] : [])]);
  const queryName = pickName(QUERY_NAMES, "params", taken);
  if (query.length > 0) {
    params.push(`${queryName}: ${queryObjectType(query)}${queryRequired ? "" : " = {}"}`);
    taken.add(queryName);
  }
  // Header and cookie parameters: objects keyed by wire name, after the query object.
  const extra: { name: string; params: TsParam[] }[] = [];
  for (const [location, candidates] of [
    ["header", HEADER_NAMES],
    ["cookie", COOKIE_NAMES],
  ] as const) {
    const list = op.params.filter((p) => p.location === location);
    if (list.length === 0) continue;
    const name = pickName(candidates, candidates[0], taken);
    taken.add(name);
    params.push(`${name}: ${queryObjectType(list)}${list.some((p) => !p.optional) ? "" : " = {}"}`);
    extra.push({ name, params: list });
  }
  const paramsObject = (list: { name: string; params: TsParam[] } | undefined) =>
    list
      ? `{ ${list.params.map((p) => `${JSON.stringify(p.wireName)}: ${nextjsHelpers.paramValue({ ...p, optional: true }, `${list.name}[${JSON.stringify(p.wireName)}]`)}`).join(", ")} }`
      : "undefined";
  const headerObject = extra.find((e) => e.params[0].location === "header");
  const cookieObject = extra.find((e) => e.params[0].location === "cookie");
  const initName = pickName(INIT_NAMES, "init", taken);
  params.push(`${initName}?: ${op.webSocket ? "WebSocketOptions" : "RequestOptions"}`);
  const stream = op.result.kind === "single" ? op.result.stream : undefined;
  const exploded = query.filter((p) => p.explode && isArray(p)).map((p) => JSON.stringify(p.wireName));
  // Delimited arrays and non-ISO dates are converted to their wire values before toQuery sees them.
  const converted = query.filter((p) => p.delimiter !== undefined || p.type.dateWire !== undefined || p.json);
  const queryArg =
    converted.length > 0
      ? `{ ...${queryName}, ${converted.map((p) => `${propertyKey(p.wireName)}: ${nextjsHelpers.paramValue({ ...p, optional: true }, `${queryName}[${JSON.stringify(p.wireName)}]`)}`).join(", ")} }`
      : queryName;
  const queryCall = exploded.length > 0 ? `toQuery(${queryArg}, [${exploded.join(", ")}])` : `toQuery(${queryArg})`;
  // Path parameters by their local (possibly renamed) names; optional ones expand to nothing when undefined.
  const parts = nextjsHelpers.pathParts(op, (p) => path.find((x) => x.wireName === p.wireName)!.name);
  const url = parts.dynamic ? parts.text : op.path.replaceAll(/[`\\]|\$\{/g, (m) => `\\${m}`);
  const dynamic = parts.dynamic || query.length > 0;
  const urlExpr = dynamic ? `\`${url}${query.length > 0 ? `\${${queryCall}}` : ""}\`` : JSON.stringify(op.path);
  const checks: string[] = [];
  if (validate) {
    for (const p of path.filter((x) => x.constrained)) {
      const check = p.type.codec ? `z.encode(${p.type.schema}, ${p.name});` : `${p.type.schema}.parse(${p.name});`;
      checks.push(p.optional ? `if (${p.name} !== undefined) ${check}` : check);
    }
    if (op.body) {
      // undefined-valued keys are dropped first, as JSON.stringify drops them from what is sent; codec schemas
      // (Dates) are checked by encoding, since parsing expects wire strings
      const input = `withoutUndefined(${bodyName})`;
      const check = op.body.type.codec
        ? `z.encode(${op.body.type.schema}, ${input} as ${op.body.type.text});`
        : `${op.body.type.schema}.parse(${input});`;
      checks.push(op.body.optional ? `if (${bodyName} !== undefined) ${check}` : check);
    }
    if (query.length > 0) {
      const fields = query.map((p) => `${propertyKey(p.wireName)}: ${p.type.schema}${p.optional ? ".optional()" : ""}`);
      const object = `z.object({ ${fields.join(", ")} })`;
      const schemaRef = hoistQuery ? hoistQuery(op.name, object) : object;
      checks.push(
        query.some((p) => p.type.codec) ? `z.encode(${schemaRef}, ${queryName});` : `${schemaRef}.parse(${queryName});`,
      );
    }
  }
  // @meta next defaults sit under the caller's options; a stream also asks for text/event-stream.
  const defaults = next ? `next: ${JSON.stringify(next)}, ` : "";
  const declared = op.result.kind === "single" ? op.result.contentType : undefined;
  const variantStreams = op.result.kind === "union" ? op.result.decl.variants.filter((v) => v.stream) : [];
  const unionAccept =
    variantStreams.length > 0 && op.result.kind === "union"
      ? [...new Set(op.result.decl.variants.flatMap((v) => (v.contentType ? [v.contentType] : [])))].join(", ")
      : undefined;
  const accept =
    stream?.protocol === "jsonl"
      ? (declared ?? "application/jsonl")
      : stream?.protocol === "bytes" || stream?.protocol === "text"
        ? (declared ?? "*/*")
        : "text/event-stream";
  const conditions = conditionsFor(op);
  const initSource = conditions.length > 0 ? `withConditions(${initName}, ${JSON.stringify(conditions)})` : initName;
  const initArg =
    stream || unionAccept || op.accept !== undefined
      ? `{ ${defaults}...${initSource}, accept: ${JSON.stringify(unionAccept ?? (stream ? accept : op.accept))} }`
      : defaults
        ? `{ ${defaults}...${initSource} }`
        : initSource;
  // @param lines: positional parameters keep their docs; parameter objects list their documented members.
  const describe = (p: { docs?: string; deprecated?: string }) =>
    [p.docs, p.deprecated ? `(deprecated: ${p.deprecated})` : ""].filter(Boolean).join(" ");
  const paramDocs = [
    ...path.filter((p) => Boolean(p.docs) || Boolean(p.deprecated)).map((p) => `@param ${p.name} ${describe(p)}`),
    ...(op.body && bodyName && (op.body.docs || op.body.deprecated) ? [`@param ${bodyName} ${describe(op.body)}`] : []),
    ...[...(query.length > 0 ? [{ name: queryName, params: query }] : []), ...extra].flatMap((o) =>
      o.params
        .filter((p) => Boolean(p.docs) || Boolean(p.deprecated))
        .map((p) => `@param ${o.name}.${p.wireName} ${describe(p)}`),
    ),
  ];
  const withExtra =
    extra.length > 0 ? `withParams(${initArg}, ${paramsObject(headerObject)}, ${paramsObject(cookieObject)})` : initArg;
  // An event stream's request, sent again with Last-Event-ID when it reconnects (reconnectEvents).
  const sseInit = `{ ${defaults}...${initSource}, accept: "text/event-stream", lastEventId }`;
  const sseArgs = [
    JSON.stringify(op.verb.toUpperCase()),
    urlExpr,
    ...route,
    bodyName ? bodyArg(op, bodyName, exact, encode, zod) : "undefined",
    extra.length > 0 ? `withParams(${sseInit}, ${paramsObject(headerObject)}, ${paramsObject(cookieObject)})` : sseInit,
    ...(auth ? [auth] : []),
  ];
  const args = [
    JSON.stringify(op.verb.toUpperCase()),
    urlExpr,
    ...route,
    bodyName ? bodyArg(op, bodyName, exact, encode, zod) : "undefined",
    withExtra,
    ...(auth ? [auth] : []),
  ];
  if (op.webSocket) {
    const socketArgs = [
      urlExpr,
      extra.length > 0
        ? `withParams(${initName}, ${paramsObject(headerObject)}, ${paramsObject(cookieObject)})`
        : initName,
      ...(auth ? [auth] : []),
    ].join(", ");
    return {
      name: op.name,
      params: params.join(", "),
      returnType: "WebSocket",
      void: false,
      args: socketArgs,
      checks,
      ...(paramDocs.length > 0 ? { paramDocs } : {}),
      webSocket: socketArgs,
      ...(op.docs ? { docs: op.docs } : {}),
      ...(op.deprecated ? { deprecated: op.deprecated } : {}),
    };
  }
  const single = op.result.kind === "single" ? op.result : undefined;
  const read =
    single?.xml !== undefined
      ? xmlRead(single.xml, single.type, zod)
      : single
        ? nextjsHelpers.readExpr(single.read, single.parts, single.type, zod)?.replace("(res", "(response")
        : undefined;
  const decode = single && zod && !stream && !read && op.result.type.codec ? op.result.type.schema : undefined;
  let pagingView: PagingView | undefined;
  if (paging) {
    const slots = {
      path: path.map((p) => ({
        name: op.params.find((x) => x.location === "path" && x.wireName === p.wireName)!.name,
        local: p.name,
      })),
      ...(bodyName ? { body: bodyName } : {}),
      ...(query.length > 0 ? { query: queryName } : {}),
      ...(headerObject ? { headers: headerObject.name } : {}),
      ...(cookieObject ? { cookies: cookieObject.name } : {}),
    };
    const shape = flatShape(op, paging, slots, false);
    const forward = [...shape.args(), initName].join(", ");
    const sendArgs = [
      '"GET"',
      "resolvePageLink(this.baseUrl, link)",
      ...route,
      "undefined",
      extra.length > 0
        ? `withParams(${initArg}, ${paramsObject(headerObject)}, ${paramsObject(cookieObject)})`
        : initArg,
      ...(auth ? [auth] : []),
    ].join(", ");
    pagingView = {
      op: op.name,
      strategy: paging.strategy,
      pages: paging.pages,
      items: paging.items,
      signature: params.join(", "),
      pageType: op.result.type.text,
      itemType: op.paging!.itemType.text,
      pagesLines: pagesLines(
        paging,
        shape,
        (a) => `this.${op.name}(${[...a, initName].join(", ")})`,
        (link) => `this.${paging.link}(${[link, forward].join(", ")})`,
        op.name,
      ),
      itemsLine: `for await (const page of this.${paging.pages}(${forward})) yield* ${itemsExpr(paging, "page")};`,
      pageSize: shape.pageSize !== undefined,
      ...(pageLinks
        ? {
            links: pageLinkViews(
              paging,
              op.name,
              pageLinks,
              (link) => `this.${paging.link}(${[link, forward].join(", ")})`,
            ),
          }
        : {}),
      ...(paging.link
        ? {
            link: {
              name: paging.link,
              lines:
                single && !read
                  ? [
                      decode
                        ? `return ${decode}.parse(await this.send(${sendArgs}));`
                        : `return this.send(${sendArgs});`,
                    ]
                  : [
                      `const response = await this.request(${sendArgs});`,
                      ...(read
                        ? [`return ${read};`]
                        : [...variantLines(op, zod), `throw new ${errorName}(response.status, undefined);`]),
                    ],
            },
          }
        : {}),
      plan: paging,
    };
  }
  if (op.result.kind === "union") {
    return {
      name: op.name,
      params: params.join(", "),
      returnType: op.result.type.text,
      void: false,
      args: args.join(", "),
      checks,
      ...(paramDocs.length > 0 ? { paramDocs } : {}),
      variants: variantLines(op, zod),
      ...(pagingView ? { paging: pagingView } : {}),
      ...(op.docs ? { docs: op.docs } : {}),
      ...(op.deprecated ? { deprecated: op.deprecated } : {}),
    };
  }
  return {
    name: op.name,
    params: params.join(", "),
    returnType: op.result.type.text,
    void: op.result.type.text === "void",
    ...(single?.headBoolean ? { headBoolean: true } : {}),
    args: args.join(", "),
    checks,
    ...(paramDocs.length > 0 ? { paramDocs } : {}),
    ...(decode ? { decode } : {}),
    ...(read ? { read } : {}),
    ...(stream
      ? {
          stream: {
            element: stream.type.text,
            events: nextjsHelpers.eventsExpr(op),
            ...(zod && stream.type.codec ? { decode: stream.type.schema } : {}),
            ...(stream.protocol === "jsonl" ? { jsonLines: true } : {}),
            ...(stream.protocol === "bytes" || stream.protocol === "text"
              ? { raw: nextjsHelpers.rawStreamExpr(stream, "response") }
              : {}),
            ...(nextjsHelpers.isSse(op)
              ? {
                  sse: {
                    method: JSON.stringify(op.verb.toUpperCase()),
                    signal: `${initName}?.signal`,
                    args: sseArgs.join(", "),
                  },
                }
              : {}),
          },
        }
      : {}),
    ...(op.docs ? { docs: op.docs } : {}),
    ...(op.deprecated ? { deprecated: op.deprecated } : {}),
    ...(pagingView ? { paging: pagingView } : {}),
  };
}

/** Reads an XML `response`. */
function xmlRead(xml: string, type: TsTypeUse, zod: boolean): string {
  const value = `decodeXml(${JSON.stringify(xml)}, await response.text())`;
  return zod && type.codec ? `${type.schema}.parse(${value})` : `${value} as ${type.text}`;
}

/** `if (<status>) return { status, body?, headers? };` lines of a result union, over the flat client's `response`. */
function variantLines(op: TsOperation, zod: boolean): string[] {
  if (op.result.kind !== "union") return [];
  const over = (expr: string) =>
    expr.replaceAll(/\((this\.config, )?res([,)])/g, "(response$2").replaceAll(/\bres\./g, "response.");
  return op.result.decl.variants.map((v, i, all) => {
    const status = over(nextjsHelpers.statusCondition(v.statusCodes));
    const later = all
      .slice(i + 1)
      .some((w) => nextjsHelpers.statusCondition(w.statusCodes) === nextjsHelpers.statusCondition(v.statusCodes));
    const media =
      later && v.contentType
        ? ` && (response.headers.get("content-type") ?? "").toLowerCase().startsWith(${JSON.stringify(v.contentType.toLowerCase())})`
        : "";
    const parts = [`status: ${v.status ?? "response.status"}`];
    if (v.stream) {
      const s = v.stream;
      const rawStream =
        s.protocol === "jsonl"
          ? "readJsonLines(response.body)"
          : s.protocol === "bytes" || s.protocol === "text"
            ? nextjsHelpers.rawStreamExpr(s, "response")
            : `decodeEvents(response.body, ${streamEvents(s)})`;
      if (zod && s.type.codec && s.protocol !== "bytes" && s.protocol !== "text") {
        parts.push(
          `body: (async function* () { for await (const item of ${rawStream}) yield ${s.type.schema}.parse(item); })() as ${v.body!.text}`,
        );
      } else {
        parts.push(`body: ${rawStream} as ${v.body!.text}`);
      }
    } else if (v.body) {
      const read = nextjsHelpers.readExpr(v.read, v.parts, v.body, zod);
      parts.push(
        `body: ${v.xml !== undefined ? xmlRead(v.xml, v.body, zod) : read ? `await ${over(read)}` : zod && v.body.codec ? `${v.body.schema}.parse(await readJson(response))` : `(await readJson(response)) as ${v.body.text}`}`,
      );
    }
    const header = (h: TsHeader) =>
      h.optional
        ? `...optionalEntry(${JSON.stringify(h.name)}, ${over(nextjsHelpers.headerExpr(h))})`
        : `${nextjsHelpers.key(h.name)}: ${over(nextjsHelpers.headerExpr(h))}`;
    if (v.headers.length > 0) parts.push(`headers: { ${v.headers.map(header).join(", ")} }`);
    return `if (${status}${media}) return { ${parts.join(", ")} };`;
  });
}

/** Static event descriptors of a typed stream (see `nextjsHelpers.eventsExpr`). */
function streamEvents(stream: TsStream): string {
  if (!stream.events) return "undefined";
  return `[${stream.events
    .map((e) => {
      const parts = [`event: ${JSON.stringify(e.event)}`, `data: ${JSON.stringify(e.data)}`];
      if (e.literal !== undefined)
        parts.push(`literal: ${JSON.stringify(e.literal)}`, `value: ${JSON.stringify(e.value)}`);
      if (e.terminal) parts.push("terminal: true");
      return `{ ${parts.join(", ")} }`;
    })
    .join(", ")}]`;
}

/** The first of `candidates` not in `taken`, else `<fallback>2`, `<fallback>3`, … */
function pickName(candidates: readonly string[], fallback: string, taken: ReadonlySet<string>): string {
  const found = candidates.find((n) => !taken.has(n));
  if (found) return found;
  let i = 2;
  while (taken.has(`${fallback}${i}`)) i++;
  return `${fallback}${i}`;
}

/** The body argument of send()/request(): uploads are wrapped in RawBody so they are not JSON-encoded. */
function bodyArg(op: TsOperation, name: string, exact: boolean, encode: boolean, zod: boolean): string {
  const body = op.body!;
  let raw: string;
  // A codec JSON body is encoded first, so exact numbers and dates go out in their declared form.
  const json = body.kind === "single" && !body.binary && !body.jsonLines && !body.text && !body.rawStream;
  const encoded = `z.encode(${body.type.schema}, ${name})`;
  if (body.xml !== undefined || hasOwnJsonType(op)) {
    const patch = patchOf(op);
    const value =
      patch?.codec && encode && zod
        ? `patchBody(${patch.schema}, ${name})`
        : zod && body.type.codec && (encode || body.xml !== undefined)
          ? encoded
          : name;
    const text =
      body.xml !== undefined
        ? `encodeXml(${JSON.stringify(body.xml)}, ${value})`
        : `${exact ? "stringifyJson" : "JSON.stringify"}(${value})`;
    const wrapped = `new RawBody(${text}, ${JSON.stringify(body.contentType)})`;
    return body.optional ? `${name} === undefined ? undefined : ${wrapped}` : wrapped;
  }
  if (encode && zod && json && body.type.codec) {
    return body.optional ? `${name} === undefined ? undefined : ${encoded}` : encoded;
  }
  if (body.kind === "multipart")
    raw = `new RawBody(toFormData(${name}, ${nextjsHelpers.partsExpr(body.parts ?? [], encode && zod ? "encode" : undefined)}))`;
  else if (body.binary)
    raw = `new RawBody(${name} as BodyInit, (${name} instanceof globalThis.Blob && ${name}.type) || ${JSON.stringify(body.contentType)})`;
  else if (body.jsonLines)
    raw = `new RawBody(jsonLinesBody(${name}${encode && zod && body.jsonLines.codec ? `, (item) => z.encode(${body.jsonLines.schema}, item as ${body.jsonLines.text})` : ""}), ${JSON.stringify(body.contentType)})`;
  else if (body.text) raw = `new RawBody(String(${name}), ${JSON.stringify(body.contentType)})`;
  else if (body.rawStream)
    raw = `new RawBody(rawStreamBody(${name}, ${JSON.stringify(body.rawStream)}, ${JSON.stringify(body.contentType)}), ${JSON.stringify(body.contentType)})`;
  else if (body.kind === "file")
    raw = `new RawBody(${name}, ${name}.type || ${JSON.stringify(body.file?.contentTypes[0] ?? "application/octet-stream")})`;
  else return name;
  return body.optional ? `${name} === undefined ? undefined : ${raw}` : raw;
}

/** A JSON body of another media type than `application/json` (`application/merge-patch+json`). */
function hasOwnJsonType(op: TsOperation): boolean {
  const body = op.body;
  if (!body || !nextjsHelpers.isJson(op) || body.xml !== undefined) return false;
  return body.contentType.toLowerCase().split(";")[0].trim() !== "application/json";
}

/** A body sent as is through RawBody: multipart, file, raw binary or JSON Lines. */
function isUpload(op: TsOperation): boolean {
  return (
    op.body?.kind === "multipart" ||
    op.body?.kind === "file" ||
    op.body?.binary === true ||
    op.body?.jsonLines !== undefined ||
    op.body?.rawStream !== undefined ||
    op.body?.text === true ||
    op.body?.xml !== undefined ||
    hasOwnJsonType(op)
  );
}

/** Module-local readers client.ts declares for raw results and JSON Lines (see readers.eta). */
function readerNames(
  reads: readonly string[],
  jsonLinesResponses: boolean,
  jsonLinesRequests: boolean,
  raw: readonly string[] = [],
  rawRequests = false,
): string[] {
  return [
    ...(raw.includes("bytes") ? ["streamBytes"] : []),
    ...(raw.includes("text") ? ["streamText", "charsetOf"] : []),
    ...(rawRequests ? ["rawStreamBody", "RawChunks", "encodeText", "charsetOf"] : []),
    ...(reads.includes("bytes") ? ["readBytes"] : []),
    ...(reads.includes("file") || reads.includes("multipart") ? ["dispositionName"] : []),
    ...(reads.includes("file") ? ["readFile"] : []),
    ...(reads.includes("multipart")
      ? ["readMultipart", "readParts", "ResponsePartSpec", "ReceivedPart", "TextDecoder", "TextEncoder"]
      : []),
    ...(jsonLinesResponses
      ? ["readJsonLines", "MAX_JSON_LINE", "AsyncGenerator", "ReadableStream", "TextDecoder", "Uint8Array"]
      : []),
    ...(jsonLinesRequests
      ? [
          "jsonLinesBody",
          "ReadableStream",
          "TextEncoder",
          "AsyncIterable",
          "Iterable",
          "AsyncIterator",
          "Iterator",
          "Uint8Array",
        ]
      : []),
  ];
}

function isArray(p: TsParam): boolean {
  return ARRAY_TYPE.test(p.type.text);
}

function errorClass(name: string, model: TsInterface | undefined, zod: boolean): FlatErrorClass {
  if (!model) return { name, fields: [], required: [], message: "`Request failed with status ${status}`" };
  const message = model.properties.find((p) => p.wireName === "message" && p.type.text === "string");
  return {
    name,
    model: model.name,
    fields: model.properties
      .filter((p) => IDENTIFIER.test(p.key) && !RESERVED_FIELDS.has(p.key))
      .map((p) => ({ key: p.key, type: p.type.text })),
    required: model.properties.filter((p) => !p.optional).map((p) => p.wireName),
    message: message
      ? "body?.message ?? `Request failed with status ${status}`"
      : "`Request failed with status ${status}`",
    ...(zod && model.properties.some((p) => p.type.codec) ? { decode: `${model.name}Schema` } : {}),
  };
}

/** `<Service>Auth` members with their spelled-out provider types. */
function flatMembers(members: AuthMember[]): (AuthMember & { type: string })[] {
  return members.map((m) => ({ ...m, type: memberType(m.kind, "flat") }));
}

/**
 * client.ts (one class per service + error class) and index.ts, plus queries.ts and hooks.ts with react-query;
 * nothing when a limitation is hit.
 */
export function planFlatFiles(
  ir: TsIR & { modelsPrefix?: string },
  options: NextClientOptions,
  ctx: TargetContext,
): FileSpec[] {
  const fail = (
    code: Parameters<typeof reportDiagnostic>[1]["code"],
    format: Record<string, string>,
    messageId?: string,
  ): FileSpec[] => {
    reportDiagnostic(ctx.program, { code, format, target: NoTarget, ...(messageId ? { messageId } : {}) } as Parameters<
      typeof reportDiagnostic
    >[1]);
    return [];
  };
  reportUnsupportedFeature(ctx.program, ctx.features, "server-actions", 'client-style "flat"');
  reportUnsupportedFeature(ctx.program, ctx.features, "server-only", 'client-style "flat"');
  if (!ir.zod) {
    reportUnsupportedFeature(
      ctx.program,
      ctx.features,
      "validate",
      "`features.zod` off on @abhigyakrishna/tspgen-typescript",
    );
  }
  const reactQuery = options.features["react-query"];
  if (!reactQuery) reportUnsupportedFeature(ctx.program, ctx.features, "hooks", "`features.react-query` off");
  const hooks = reactQuery && options.features.hooks;
  const services = ir.services.filter((s) => s.groups.length > 0);
  if (services.length === 0) return [];
  // Per-operation @meta (next, staleTime), read once so an invalid value warns once.
  const extras = nextExtras(
    ctx,
    services.flatMap((s) => s.groups),
  );
  const validate = options.features.validate && ir.zod;
  // Dates decode through zod codecs: results, events and error bodies reference `z` and the schemas.
  const dates = ir.dateType === "date";
  // big-numbers: JSON goes through parseJson/stringifyJson; codec bodies are encoded with zod before sending.
  const effectClient = options.features.effect;
  const exact = exactJson(ir, effectClient);
  checkExactJson(ctx, ir, effectClient);
  const encode = encodesBodies(ir, effectClient);
  const usesZ = validate || dates || encode;
  const helpers = requestHelpers(
    services.flatMap((s) => s.groups.flatMap((g) => g.operations)),
    options,
  );
  const otel = options.features.opentelemetry;

  let model: TsInterface | undefined;
  if (options["error-model"]) {
    const found = ir.declarations.find((d) => d.name === options["error-model"] || d.id === options["error-model"]);
    if (found?.kind !== "interface") return fail("unknown-error-model", { name: options["error-model"] });
    model = found;
  }

  const errorName = options["error-class"] ?? `${services[0].name}Error`;
  if (!IDENTIFIER.test(errorName) || RESERVED_WORDS.has(errorName)) {
    return fail("invalid-error-class", { name: errorName });
  }
  const clientNames = services.map((s) => `${s.name}Client`);
  const usesUploads = services.some((s) => s.groups.some((g) => g.operations.some(isUpload)));
  const auths = new Map<string, ClientAuth>();
  for (const s of services) {
    const found = clientAuth(ctx.program, s, "the flat client");
    if (found) auths.set(s.id, found);
  }
  const authNames = services.filter((s) => auths.has(s.id)).map((s) => `${s.name}Auth`);
  const rqNames = reactQuery ? reactQueryNames(services, hooks) : [];
  const allOps = services.flatMap((s) => s.groups.flatMap((g) => g.operations));
  const opStreams = allOps.flatMap((op) =>
    op.result.kind === "single"
      ? op.result.stream
        ? [op.result.stream]
        : []
      : op.result.decl.variants.flatMap((v) => (v.stream ? [v.stream] : [])),
  );
  const usesStreams = opStreams.some((s) => (s.protocol ?? "sse") === "sse");
  const jsonLinesResponses = opStreams.some((s) => s.protocol === "jsonl");
  const jsonLinesRequests = allOps.some((op) => op.body?.jsonLines !== undefined);
  const rawStreamResponses = [
    ...new Set(opStreams.flatMap((s) => (s.protocol === "bytes" || s.protocol === "text" ? [s.protocol] : []))),
  ];
  const rawStreamRequests = allOps.some((op) => op.body?.rawStream !== undefined);
  const reads = [
    ...new Set(
      allOps.flatMap((op) =>
        op.result.kind === "single"
          ? op.result.read
            ? [op.result.read]
            : []
          : op.result.decl.variants.flatMap((v) => (v.read && !v.stream ? [v.read] : [])),
      ),
    ),
  ];
  const servers = new Map<string, ClientServers>();
  for (const s of services) {
    const found = clientServers(s, "server-urls");
    if (found) servers.set(s.id, found);
  }
  const serverNames = [...servers.values()].flatMap((s) =>
    s.urls.flatMap((u) => [u.name, ...(u.variables.length > 0 ? [u.type] : [])]),
  );
  const responseXml = allOps.flatMap((op) =>
    op.result.kind === "single" ? [op.result.xml] : op.result.decl.variants.map((v) => v.xml),
  );
  const errorXml = [...new Set(allOps.flatMap((op) => op.errors.flatMap((e) => (e.xml !== undefined ? [e.xml] : []))))];
  const requestXml = allOps.some((op) => op.body?.xml !== undefined);
  const xmlNames = [
    ...(requestXml ? ["encodeXml"] : []),
    ...(errorXml.length > 0 || responseXml.some((x) => x !== undefined) ? ["decodeXml"] : []),
  ];
  if (!options.features.paging)
    reportUnsupportedFeature(ctx.program, ctx.features, "page-links", "`features.paging` off");
  const usesUnions = allOps.some((op) => op.result.kind === "union" && !op.webSocket);
  const usesParams = allOps.some((op) => op.params.some((p) => p.location === "header" || p.location === "cookie"));
  const exported = new Set([
    errorName,
    "ClientOptions",
    "RequestOptions",
    "RequestDefaults",
    "NextFetchOptions",
    "HeadersInput",
    ...(services.some((s) => s.groups.some((g) => g.operations.some((op) => op.webSocket)))
      ? ["WebSocketOptions", "WebSocketFactory"]
      : []),
    ...clientNames,
    ...authNames,
    ...serverNames,
    ...(options.features.retry ? ["RetryOptions"] : []),
    ...rqNames.filter((n) => n.exported).map((n) => n.name),
  ]);
  // With validate, client.ts imports zod's `z`, which a generated type named z would clash with. The React Query
  // files import TanStack Query and React names and declare a module-local context per service. `Date` is not
  // reserved: dateUse's text is `globalThis.Date`, so a generated type named `Date` cannot shadow it (see
  // type-map.ts), and `toText`'s own `instanceof Date` is a value reference a type-only import can't shadow.
  const internal = new Set([
    ...TEMPLATE_GLOBALS,
    ...(usesUploads ? UPLOAD_GLOBALS : []),
    ...(usesStreams ? STREAM_GLOBALS : []),
    ...readerNames(reads, jsonLinesResponses, jsonLinesRequests, rawStreamResponses, rawStreamRequests),
    ...(allOps.some((op) => op.webSocket) ? ["WebSocket", "defaultWebSocket", "toWebSocketUrl", "closeOnAbort"] : []),
    ...(allOps.some((op) => op.result.kind === "union")
      ? ["readJson", "requireHeader", "optionalHeader", "optionalEntry"]
      : []),
    ...(allOps.some((op) => op.params.some((p) => p.location === "header" || p.location === "cookie"))
      ? ["withParams", "paramText"]
      : []),
    ...(usesZ ? ["z"] : []),
    ...xmlNames,
    ...(options.features.retry ? ["RETRY_STATUS", "IDEMPOTENT", "retryAfter", "retryDelay", "withRetry"] : []),
    ...(options.features.paging && allOps.some((op) => op.paging)
      ? ["AsyncGenerator", "Set", "String", "resolvePageLink", "requestUrl", "isSameOrigin", "URL"]
      : []),
    ...(dates ? ["toText"] : []),
    ...(helpers.conditions ? ["RequestConditions", "withConditions"] : []),
    ...(helpers.repeatability ? ["repeatabilityRequestId"] : []),
    ...(helpers.patch ? ["MergePatch", "isPlain", "withoutNulls", "withNulls", "mergePatchSchema", "patchBody"] : []),
    ...(exact ? ["parseJson", "stringifyJson"] : []),
    ...(otel ? [...OTEL_IMPORTS.map((i) => i.name), "tracedFetch", "URL"] : []),
    ...(auths.size > 0 ? AUTH_LOCALS : []),
    // Key paths (`shopKeys.nodes.all`) are not identifiers; they only matter for the duplicate check below.
    ...(reactQuery
      ? [
          ...QUERIES_INTERNALS,
          ...(hooks ? HOOKS_INTERNALS : []),
          ...rqNames.filter((n) => !n.exported && !n.name.includes(".")).map((n) => n.name),
        ]
      : []),
  ]);
  // index.ts re-exports both the types and client.ts, so any shared name is ambiguous there.
  const clash = ir.declarations.find((d) => exported.has(d.name) || internal.has(d.name));
  if (clash)
    return fail("flat-client-name-clash", { name: clash.name }, exported.has(clash.name) ? undefined : "local");

  const imports: TsImport[] = [];
  const clients = [];
  const pagingViews: Record<string, PagingView> = {};
  const querySchemas: { name: string; schema: string }[] = [];
  const hoistedNames = new Set<string>([...exported, ...internal, ...ir.declarations.map((d) => d.name)]);
  const hoistQuery = (opName: string, schema: string): string => {
    const base = `_${opName}QuerySchema`;
    let name = base;
    for (let i = 2; hoistedNames.has(name); i++) name = `${base}${i}`;
    hoistedNames.add(name);
    querySchemas.push({ name, schema });
    return name;
  };
  for (const service of services) {
    const auth = auths.get(service.id);
    const seen = new Map<string, string>();
    const pagingTaken = new Set([...FLAT_MEMBERS, ...service.groups.flatMap((g) => g.operations.map((op) => op.name))]);
    const groups = [];
    for (const group of service.groups) {
      const methods: FlatMethod[] = [];
      for (const op of group.operations) {
        const first = seen.get(op.name);
        if (first) return fail("duplicate-operation-name", { first, second: op.id, name: op.name });
        seen.set(op.name, op.id);
        const reason = unsupported(op);
        if (reason) return fail("flat-client-unsupported", { operation: op.id, reason });
        const skipped = reactQuery && !nextjsHelpers.isStream(op) ? varsKeyClash(op) : undefined;
        if (skipped) {
          reportDiagnostic(ctx.program, {
            code: "flat-react-query-skipped",
            format: { operation: op.id, reason: skipped },
            target: NoTarget,
          });
        }
        imports.push(
          ...op.params.flatMap((p) => p.type.imports),
          ...(op.body?.type.imports ?? []),
          ...op.result.type.imports,
          ...(op.result.kind === "union"
            ? op.result.decl.variants.flatMap((v) => [...(v.body?.imports ?? []), ...(v.stream?.type.imports ?? [])])
            : []),
        );
        const planned = options.features.paging ? pagingPlan(op, pagingTaken) : undefined;
        if (planned && "reason" in planned) {
          reportCoreDiagnostic(ctx.program, {
            code: "unsupported-paging",
            format: { operation: op.id, reason: `${planned.reason} (Next.js flat client)` },
            target: NoTarget,
          });
        }
        const m = method(
          op,
          validate,
          usesZ,
          auth?.descriptor(op),
          extras[op.id]?.next,
          planned && !("reason" in planned) ? planned : undefined,
          exact,
          encode,
          otel,
          ir.zod,
          hoistQuery,
          errorName,
          options.features["page-links"] ? pagingTaken : undefined,
        );
        if (m.paging) {
          pagingViews[op.id] = m.paging;
          imports.push(...op.paging!.itemType.imports);
        }
        if ((encode || op.body?.xml !== undefined) && ir.zod && (op.body?.type.codec || patchOf(op)?.codec))
          imports.push(Z, ...op.body!.type.schemaImports);
        if (ir.zod) imports.push(...convertedImports(op, encode, Z));
        if (m.checks.length > 0) {
          imports.push(
            Z,
            ...op.params.filter((p) => p.location === "query" || p.constrained).flatMap((p) => p.type.schemaImports),
            ...(op.body?.type.schemaImports ?? []),
          );
        }
        if (
          m.decode ||
          m.stream?.decode ||
          (ir.zod && op.result.kind === "single" && op.result.xml !== undefined && op.result.type.codec)
        )
          imports.push(Z, ...op.result.type.schemaImports);
        if (ir.zod && op.result.kind === "union") {
          for (const v of op.result.decl.variants) {
            if (v.stream?.type.codec && v.stream.protocol !== "bytes" && v.stream.protocol !== "text") {
              imports.push(Z, ...v.stream.type.schemaImports);
            } else if (v.body && !v.read && v.body.codec) {
              imports.push(Z, ...v.body.schemaImports);
            }
          }
        }
        methods.push(m);
      }
      groups.push({ title: group.name, methods });
    }
    const usesSend = groups.some((g) => g.methods.some((m) => !m.void && !m.stream));
    clients.push({
      ...(service.docs ? { docs: service.docs } : {}),
      name: `${service.name}Client`,
      groups,
      usesSend,
      ...(apiVersionOf(ir, options, service) !== undefined
        ? { apiVersion: JSON.stringify(apiVersionOf(ir, options, service)) }
        : {}),
      ...(servers.has(service.id) ? { server: servers.get(service.id)! } : {}),
      ...(auth
        ? { auth: { name: `${service.name}Auth`, service: service.name, members: flatMembers(auth.members) } }
        : {}),
    });
  }
  if (reactQuery) {
    // Names are unique within a service (duplicate-operation-name); hooks, Vars and keys must be across services too,
    // and must not take another service's `<Service>Auth`.
    const owners = new Map<string, string>(services.filter((s) => auths.has(s.id)).map((s) => [`${s.name}Auth`, s.id]));
    for (const { name, owner } of rqNames) {
      const first = owners.get(name);
      if (first !== undefined && first !== owner)
        return fail("flat-react-query-name-clash", { first, second: owner, name });
      owners.set(name, owner);
    }
  }
  if (model) {
    imports.push(
      { name: model.name, from: model.file, typeOnly: true, root: "models" },
      ...model.properties.flatMap((p) => p.type.imports),
    );
    if (ir.zod && model.properties.some((p) => p.type.codec)) {
      imports.push({ name: `${model.name}Schema`, from: model.file, typeOnly: false, root: "models" });
    }
  }
  const ops = services.flatMap((s) => s.groups.flatMap((g) => g.operations));
  const queryParams = ops.flatMap((op) => op.params.filter((p) => p.location === "query"));
  const ext = ir.importExtension;
  const prefix = ir.modelsPrefix ?? "";
  const typeFiles = (
    ir.layout === "single-file"
      ? ["types"]
      : ir.barrel
        ? ["models/index"]
        : [...ir.declarations.map((d) => d.file), ...(ir.apiVersions.length > 0 ? [API_VERSION_FILE] : [])]
  ).map((f) => rebase(f, prefix));
  return [
    {
      path: "client.ts",
      template: "ts/file",
      data: {
        imports: renderImports(
          "client",
          [
            ...imports,
            ...(helpers.patch && ir.zod ? [Z] : []),
            ...exactJsonImports(ir, effectClient),
            ...(otel ? OTEL_IMPORTS : []),
            ...[...servers.values()].flatMap((s) => s.imports),
            ...xmlNames.map((name): TsImport => ({ name, from: ir.xml!.file, typeOnly: false, root: "models" })),
          ],
          ext,
          prefix,
        ),
        exact,
        helpers,
        zod: ir.zod,
        ...conversions(allOps, encode, ir.zod),
        errorXml,
        body: "ts-nextjs/flat-client",
        clients,
        querySchemas,
        error: errorClass(errorName, model, ir.zod),
        usesQuery: queryParams.length > 0,
        usesUploads,
        usesAuth: auths.size > 0,
        apiVersion: clients.some((c) => c.apiVersion !== undefined) ? options["api-version"] : undefined,
        usesStreams,
        usesSse: allOps.some(nextjsHelpers.isSse),
        /** Streamed requests/responses (SSE, JSON Lines) pass an Accept header. */
        usesWebSockets: allOps.some((op) => op.webSocket === true),
        usesUnions,
        usesParams,
        /** Result unions with optional response headers. */
        usesOptionalHeaders: allOps.some(
          (op) => op.result.kind === "union" && op.result.decl.variants.some((v) => v.headers.some((h) => h.optional)),
        ),
        usesRequiredHeaders: allOps.some(
          (op) => op.result.kind === "union" && op.result.decl.variants.some((v) => v.headers.some((h) => !h.optional)),
        ),
        usesAccept:
          usesStreams ||
          jsonLinesResponses ||
          rawStreamResponses.length > 0 ||
          allOps.some((op) => op.accept !== undefined),
        jsonLinesResponses,
        jsonLinesRequests,
        rawStreamResponses,
        rawStreamRequests,
        reads,
        /** toQuery comma-joins arrays and takes the list of exploded keys. */
        usesArrays: queryParams.some(isArray),
        /** Body checks validate a copy without undefined-valued keys. */
        usesWithoutUndefined: validate && ops.some((op) => op.body !== undefined),
        usesDates: dates,
        usesLinks: Object.values(pagingViews).some((p) => p.link !== undefined),
        otel,
      },
    },
    {
      path: "index.ts",
      template: "ts/file",
      data: {
        imports: [],
        body: "ts/barrel",
        exports: [
          ...(ir.declarations.length > 0 ? typeFiles : []),
          "client",
          ...(servers.size > 0 ? ["server-urls"] : []),
          ...(options.features.effect ? ["effect"] : []),
          ...(reactQuery ? ["queries"] : []),
        ]
          .map((f) => relativeSpecifier("index", f, ext))
          .toSorted(),
      },
    },
    ...(servers.size > 0
      ? [
          {
            path: "server-urls.ts",
            template: "ts/file",
            data: { imports: [], body: "ts-nextjs/servers", servers: [...servers.values()] },
          },
        ]
      : []),
    ...(options.features.effect ? [planEffectFile(ir, options, ctx, pagingViews)] : []),
    ...(reactQuery
      ? planFlatReactQuery(
          ir,
          services,
          extras,
          { hooks, keyPrefix: queryKeyPrefix(options, ctx) },
          pagingViews,
          exact && ir.bigNumbers === "bigint",
        )
      : []),
  ];
}
