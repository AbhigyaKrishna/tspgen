import type { GoAuthScheme } from "../http/auth.js";
import type { GoHTTPOperation } from "../http/operations.js";
import type { GoWireOptions } from "../http/options.js";
import { bySpecificity, matcherRelation, type SegmentMatcher, type SegmentParam } from "./segments.js";
import type { GoServerTransport } from "./transport.js";

type Param = GoHTTPOperation["params"][number] & {
  key?: string;
  rest?: boolean;
  negotiated?: string;
  match?: SegmentParam & { variable: string };
};
type Success = GoHTTPOperation["successes"][number];

export interface HandlerContext {
  transport: GoServerTransport;
  wire: GoWireOptions;
  /** Scheme ids per auth option; undefined without auth. */
  auth?: string[][];
  schemes: GoAuthScheme[];
  apiVersion?: { in: "header" | "query"; name: string; value: string };
  parameters: { name: string; type: string }[];
  arguments: string[];
  declaresRequest: boolean;
  /** The registration of a shared route opens the handler (the transport's prelude) and dispatches. */
  shared: boolean;
  /** Wildcard segments to match, by key. */
  matchers: Map<string, SegmentMatcher>;
}

const q = (value: string) => JSON.stringify(value);

function reject(status: string, message: string, ctx: HandlerContext): string[] {
  return [`rejectHTTP(w, ${status}, ${q(message)})`, ...ctx.transport.abort, "return"];
}

/** Local variable holding the groups of a matched segment. */
export function segmentVariable(key: string): string {
  return `segment${key.slice(1)}`;
}

function matchCall(key: string, matcher: SegmentMatcher, transport: GoServerTransport): string {
  return `matchSegment(${transport.pathSegment(key, matcher.rest === true)}, ${q(matcher.pattern)})`;
}

function segmentLines(ctx: HandlerContext): string[] {
  return [...ctx.matchers].flatMap(([key, matcher]) => [
    `${segmentVariable(key)} := ${matchCall(key, matcher, ctx.transport)}`,
    `if ${segmentVariable(key)} == nil {`,
    ...reject("http.StatusNotFound", "not found", ctx),
    "}",
  ]);
}

/** A parameter expanded inside a path segment. */
function matchedLines(param: Param, match: NonNullable<Param["match"]>, ctx: HandlerContext): string[] {
  const raw = `${match.variable}[${match.group}]`;
  const target = `&request.${param.field}`;
  const invalid = reject("http.StatusBadRequest", "invalid path parameter", ctx);
  const matrix = q(match.matrix ?? "");
  const decode =
    match.kind === "list"
      ? [
          `values, err := pathItems(${raw}, ${q(match.separator)}, ${matrix})`,
          "if err == nil {",
          `err = models.DecodeParameterValues(values, ${target}, true, ",")`,
          "}",
          "if err != nil {",
          ...invalid,
          "}",
        ]
      : match.kind === "map"
        ? [
            `if err := decodePathRecord(${raw}, ${q(match.separator)}, ${matrix}, ${match.explode}, ${target}); err != nil {`,
            ...invalid,
            "}",
          ]
        : [
            `value, err := url.PathUnescape(${raw})`,
            "if err == nil {",
            `err = ${param.codec === "json" ? `models.DecodeJSON([]byte(value), ${target}, ${ctx.wire.ignoreUnknown}, ${ctx.wire.validate}, ${ctx.wire.defaults}, ${q(param.shape)})` : `models.DecodeParameter(value, ${target})`}`,
            "}",
            "if err != nil {",
            ...invalid,
            "}",
          ];
  return [param.optional ? `if ${raw} != "" {` : "{", ...decode, "}"];
}

function rawValues(param: Param, ctx: HandlerContext): { lines: string[]; values: string } {
  const name = q(param.wireName);
  switch (param.location) {
    case "path": {
      const path = ctx.transport.pathValue(param.key!, param.rest === true);
      if (!path.fallible) return { lines: [], values: `[]string{${path.expression}}` };
      return {
        lines: [
          `raw, pathErr := ${path.expression}`,
          "if pathErr != nil {",
          ...reject("http.StatusBadRequest", "invalid path parameter", ctx),
          "}",
        ],
        values: "[]string{raw}",
      };
    }
    case "query":
      return { lines: [], values: `r.URL.Query()[${name}]` };
    case "header":
      return {
        lines: [],
        values:
          param.codec === "list" && param.delimiter === ","
            ? `models.SplitHeaderValues(r.Header.Values(${name}))`
            : `r.Header.Values(${name})`,
      };
    case "cookie":
      return { lines: [], values: `cookieValues(r, ${name})` };
  }
}

function parameterLines(param: Param, ctx: HandlerContext): string[] {
  // An optional path parameter absent from this route variant stays nil.
  if (param.location === "path" && !param.key) return [];
  if (param.negotiated !== undefined)
    return [`_ = models.DecodeParameter(${q(param.negotiated)}, &request.${param.field})`];
  if (param.match) return matchedLines(param, param.match, ctx);
  const { lines, values } = rawValues(param, ctx);
  const target = `&request.${param.field}`;
  const headerList = param.location === "header" && param.codec === "list" && param.delimiter === ",";
  const decode =
    param.codec === "json"
      ? `models.DecodeJSON([]byte(values[0]), ${target}, ${ctx.wire.ignoreUnknown}, ${ctx.wire.validate}, ${ctx.wire.defaults}, ${q(param.shape)})`
      : param.codec === "list"
        ? `models.DecodeParameterValues(values, ${target}, ${headerList || (param.explode && param.location === "query")}, ${q(param.delimiter)})`
        : `models.DecodeParameter(values[0], ${target})`;
  const present =
    param.location === "path"
      ? "true"
      : param.codec === "list" && (headerList || param.explode)
        ? "len(values) > 0"
        : "len(values) > 0";
  return [
    "{",
    ...lines,
    `values := ${values}`,
    `if ${present} {`,
    `if err := ${decode}; err != nil {`,
    ...reject("http.StatusBadRequest", `invalid ${param.location} parameter`, ctx),
    "}",
    ...(param.optional
      ? ["}"]
      : ["} else {", ...reject("http.StatusBadRequest", `missing ${param.location} parameter`, ctx), "}"]),
    "}",
  ];
}

function bodyLines(op: GoHTTPOperation, ctx: HandlerContext): string[] {
  const body = op.body;
  if (!body) return [];
  const accepts = `[]string{${body.contentTypes.map(q).join(", ")}}`;
  const read = [
    `data, ok := readHTTPBody(w, r, ${body.optional}, ${accepts})`,
    "if !ok {",
    ...ctx.transport.abort,
    "return",
    "}",
  ];
  switch (body.kind) {
    case "json":
      return [
        `if !readHTTPJSON(w, r, &request.Body, ${body.optional}, ${body.nullable}, ${q(body.shape)}) {`,
        ...ctx.transport.abort,
        "return",
        "}",
      ];
    case "xml":
      return [
        ...read,
        "if data != nil {",
        `if err := models.DecodeXML(data, &request.Body, ${ctx.wire.ignoreUnknown}, ${ctx.wire.validate}, ${ctx.wire.defaults}, ${q(body.xmlRoot!)}); err != nil {`,
        ...reject("http.StatusBadRequest", "invalid XML body", ctx),
        "}",
        "}",
      ];
    case "text":
      return [
        ...read,
        "if data != nil {",
        "if err := models.DecodeParameter(string(data), &request.Body); err != nil {",
        ...reject("http.StatusBadRequest", "invalid text body", ctx),
        "}",
        "}",
      ];
    case "bytes":
      return [...read, "request.Body = data"];
    case "file":
      return [
        ...read,
        "if data != nil {",
        'request.Body = &File{Filename: dispositionFilename(r.Header.Get("Content-Disposition")), ContentType: r.Header.Get("Content-Type"), Contents: data}',
        "}",
      ];
    case "multipart":
      return [
        `data, ok := readHTTPBody(w, r, ${body.optional}, []string{"multipart/*"})`,
        "if !ok {",
        ...ctx.transport.abort,
        "return",
        "}",
        "if data != nil {",
        'parts, err := readFormParts(r.Header.Get("Content-Type"), bytes.NewReader(data))',
        "if err != nil {",
        ...reject("http.StatusBadRequest", "invalid multipart body", ctx),
        "}",
        `form, err := read${body.form!.name}(parts)`,
        "if err != nil {",
        ...reject("http.StatusBadRequest", "invalid multipart body", ctx),
        "}",
        "request.Body = form",
        "}",
      ];
    case "jsonl":
      return [
        `if ct := r.Header.Get("Content-Type"); ct != "" && !acceptsMedia(ct, ${accepts}) {`,
        ...reject("http.StatusUnsupportedMediaType", "unsupported content type", ctx),
        "}",
        `request.Body = readJSONLines(r, func(line []byte, item *${body.item!.type}) error {`,
        `return models.DecodeJSON(line, item, ${ctx.wire.ignoreUnknown}, ${ctx.wire.validate}, ${ctx.wire.defaults}, ${q(body.item!.shape)})`,
        "})",
      ];
    case "raw-bytes":
    case "raw-text":
    case "sse":
      return ["request.Body = r.Body"];
  }
}

function writeBody(body: NonNullable<Success["body"]>, value: string, status: string, ctx: HandlerContext): string[] {
  const ct = q(body.contentType);
  let call: string;
  switch (body.kind) {
    case "json":
      call = `writeHTTPJSON(w, ${status}, ${value})`;
      break;
    case "xml":
      call = `writeHTTPXML(w, ${status}, ${ct}, ${value}, ${q(body.xmlRoot!)})`;
      break;
    case "text":
      call = `writeHTTPText(w, ${status}, ${ct}, ${value})`;
      break;
    case "bytes":
      call = `writeHTTPBytes(w, ${status}, ${ct}, ${value})`;
      break;
    case "file":
      call = `writeHTTPFile(w, ${status}, ${ct}, ${value})`;
      break;
    case "multipart":
      call = `writeHTTPMultipart(w, ${status}, ${ct}, ${value})`;
      break;
    case "jsonl":
      call = `writeHTTPStream(w, r, ${status}, ${ct}, ${value}, func(item ${body.item!.type}) ([]byte, error) {
payload, err := models.EncodeJSON(item, ${ctx.wire.encodeDefaults}, ${ctx.wire.explicitNulls})
return append(payload, '\\n'), err
})`;
      break;
    case "sse":
      call = body.event
        ? `writeHTTPStream(w, r, ${status}, "text/event-stream", ${value}, func(event ${body.event.name}) ([]byte, error) {
message, err := encode${body.event.name}(event)
return formatSSE(message), err
})`
        : `writeHTTPStream(w, r, ${status}, "text/event-stream", ${value}, func(message SSEMessage) ([]byte, error) { return formatSSE(message), nil })`;
      break;
    case "raw-bytes":
    case "raw-text":
      call = `writeHTTPRaw(w, ${status}, ${ct}, ${value})`;
      break;
  }
  return [`if err := ${call}; err != nil {`, ...ctx.transport.record("err"), "}"];
}

function headerLines(success: Success, ctx: HandlerContext): string[] {
  return success.headers.flatMap((header) => [
    header.optional || header.type.startsWith("[]") ? `if !isNilValue(result.${header.field}) {` : "{",
    `values, err := encodeParameter(result.${header.field}, ${header.codec === "json"}, false, ${q(header.delimiter)})`,
    "if err != nil {",
    ...reject("http.StatusInternalServerError", "Internal Server Error", ctx).slice(0, -1),
    ...ctx.transport.record("err"),
    "return",
    "}",
    "for _, value := range values {",
    `w.Header().Add(${q(header.wireName)}, value)`,
    "}",
    "}",
  ]);
}

function responseLines(op: GoHTTPOperation, ctx: HandlerContext): string[] {
  if (op.simple) {
    const success = op.successes[0];
    if (!success.body) return [`w.WriteHeader(${op.status})`];
    return writeBody(success.body, "result", String(op.status), ctx);
  }
  const lines = [
    "if result == nil {",
    `result = &${op.response!.name}{}`,
    "}",
    "status := result.StatusCode",
    "if status == 0 {",
    `status = ${op.successes[0].defaultStatus}`,
    "}",
    "switch {",
  ];
  const write = (success: Success) => [
    ...headerLines(success, ctx),
    ...(success.body
      ? success.shared?.last && success.body.pointer
        ? [
            `if !isNilValue(result.${success.body.field}) {`,
            ...writeBody(success.body, `*result.${success.body.field}`, "status", ctx),
            "} else {",
            "w.WriteHeader(status)",
            "}",
          ]
        : writeBody(success.body, `${success.body.pointer ? "*" : ""}result.${success.body.field}`, "status", ctx)
      : ["w.WriteHeader(status)"]),
  ];
  for (const success of op.successes) {
    if (!success.shared) {
      lines.push(`case ${success.condition}:`, ...write(success));
      continue;
    }
    // Responses sharing a status: the first body field the service set selects the response (the last otherwise).
    if (success.shared.first) lines.push(`case ${success.condition}:`);
    if (success.shared.last) {
      lines.push(
        ...(success.shared.first ? [] : ["} else {"]),
        ...write(success),
        ...(success.shared.first ? [] : ["}"]),
      );
    } else {
      lines.push(
        `${success.shared.first ? "" : "} else "}if !isNilValue(result.${success.body!.field}) {`,
        ...write(success),
      );
    }
  }
  lines.push(
    "default:",
    'rejectHTTP(w, http.StatusInternalServerError, "Internal Server Error")',
    ...ctx.transport.record('fmt.Errorf("undeclared response status %d", status)'),
    "}",
  );
  return lines;
}

function authLines(op: GoHTTPOperation, ctx: HandlerContext): string[] {
  if (!ctx.auth) return [];
  const used = new Set(ctx.auth.flat());
  const challenges = ctx.schemes
    .filter(
      (scheme) =>
        used.has(scheme.id) && (scheme.kind === "bearer" || scheme.kind === "basic" || scheme.kind === "custom"),
    )
    .map((scheme) =>
      scheme.kind === "bearer" ? "Bearer" : scheme.kind === "basic" ? "Basic" : (scheme.scheme ?? scheme.id),
    );
  return [
    `authCtx, authErr := o.authenticate(r, [][]string{${ctx.auth.map((option) => `{${option.map(q).join(", ")}}`).join(", ")}})`,
    "if authErr != nil {",
    `unauthorized(w, authErr, []string{${[...new Set(challenges)].map(q).join(", ")}})`,
    ...ctx.transport.record("authErr"),
    "return",
    "}",
    "r = r.WithContext(authCtx)",
    ...(ctx.transport.syncRequest ?? []),
  ];
}

function apiVersionLines(ctx: HandlerContext): string[] {
  const version = ctx.apiVersion;
  if (!version) return [];
  const read = version.in === "header" ? `r.Header.Get(${q(version.name)})` : `r.URL.Query().Get(${q(version.name)})`;
  return [
    `if o.validateAPIVersion && ${read} != ${q(version.value)} {`,
    ...reject("http.StatusBadRequest", `invalid or missing API version (expected ${version.value})`, ctx),
    "}",
  ];
}

interface RouteMember {
  handler: string;
  media: { consumes: string[]; optional: boolean; produces: string[] };
  matchers: Map<string, SegmentMatcher>;
}

/** Statements selecting the operation of a shared route; each case is one handler. */
export function dispatchLines(operations: RouteMember[], transport: GoServerTransport): string[] {
  const groups: RouteMember[][] = [];
  for (const op of bySpecificity(operations)) {
    const group = groups.find((members) => matcherRelation(members[0].matchers, op.matchers) === "same");
    if (group) group.push(op);
    else groups.push([op]);
  }
  if (groups.length === 1) return [...transport.prelude, ...mediaLines(groups[0], transport)];
  const lines = [...transport.prelude, "switch {"];
  for (const group of groups) {
    const calls = [...group[0].matchers].map(([key, matcher]) => `${matchCall(key, matcher, transport)} != nil`);
    lines.push(
      calls.length ? `case ${calls.join(" && ")}:` : "default:",
      ...(group.length > 1 ? mediaLines(group, transport) : [group[0].handler]),
    );
  }
  if (groups.every((group) => group[0].matchers.size))
    lines.push("default:", 'rejectHTTP(w, http.StatusNotFound, "not found")', ...transport.abort);
  return [...lines, "}"];
}

/** Selects by Content-Type and Accept. */
function mediaLines(operations: RouteMember[], transport: GoServerTransport): string[] {
  const list = (media: string[]) => `[]string{${media.map(q).join(", ")}}`;
  return [
    "switch selectRoute(w, r, []routeMedia{",
    ...operations.map(
      ({ media }) =>
        `{consumes: ${list(media.consumes)}, optional: ${media.optional}, produces: ${list(media.produces)}},`,
    ),
    "}) {",
    ...operations.flatMap((op, index) => [`case ${index}:`, op.handler]),
    "default:",
    ...transport.abort,
    "}",
  ];
}

/** Statements of one route handler: decode, check, call the service and write its response. */
export function handlerLines(op: GoHTTPOperation & { params: Param[] }, ctx: HandlerContext): string[] {
  const usesSSE = op.successes.some((success) => success.body?.kind === "sse");
  const results = op.responseType ? "result, err" : "err";
  const lines = [
    ...(ctx.shared ? [] : ctx.transport.prelude),
    ...segmentLines(ctx),
    ...authLines(op, ctx),
    ...apiVersionLines(ctx),
    ...(usesSSE
      ? [
          'r = r.WithContext(context.WithValue(r.Context(), lastEventIDKey{}, r.Header.Get("Last-Event-ID")))',
          ...(ctx.transport.syncRequest ?? []),
        ]
      : []),
    ...(ctx.declaresRequest ? [`var request ${op.request.name}`] : []),
    ...op.params.flatMap((param) => parameterLines(param, ctx)),
  ];
  for (const param of op.params) {
    if (ctx.wire.validate || param.literal) {
      lines.push(
        `if err := ${param.check}; err != nil {`,
        ...reject("http.StatusBadRequest", `invalid ${param.location} parameter`, ctx),
        "}",
      );
    }
  }
  lines.push(...bodyLines(op, ctx));
  if (op.body?.check && ctx.wire.validate) {
    lines.push(
      `if err := ${op.body.check}; err != nil {`,
      ...reject("http.StatusBadRequest", op.body.kind === "json" ? "invalid JSON body" : "invalid body", ctx),
      "}",
    );
  }
  if (op.webSocket) {
    lines.push(
      "conn, err := websocket.Accept(w, r, o.webSocket)",
      "if err != nil {",
      ...ctx.transport.record("err"),
      "return",
      "}",
      `if err := service.${op.name}(${ctx.arguments.join(", ")}); err != nil {`,
      'conn.Close(websocket.StatusInternalError, "internal error")',
      ...ctx.transport.record("err"),
      "return",
      "}",
      'conn.Close(websocket.StatusNormalClosure, "")',
    );
    return lines;
  }
  lines.push(
    `${results} := service.${op.name}(${ctx.arguments.join(", ")})`,
    "if err != nil {",
    "serviceHTTPError(w, err)",
    ...ctx.transport.record("err"),
    "return",
    "}",
    ...responseLines(op, ctx),
  );
  return lines;
}
