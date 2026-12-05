import {
  declaresApiVersionParam,
  isDefaultStatus,
  isFixedStatus,
  type ApiVersionOption,
  type AuthIR,
  type StatusCodes,
} from "@abhigyakrishna/tspgen-core";
import type {
  TsGroup,
  TsImport,
  TsIR,
  TsOperation,
  TsParam,
  TsPart,
  TsResultVariant,
  TsStream,
  TsTypeUse,
} from "@abhigyakrishna/tspgen-typescript";
import { names } from "./names.js";
import type { ExpressRoute } from "./paths.js";
import {
  bigKind,
  dateParamSchema,
  isBigIntStringParam,
  isDateParam,
  itemText,
  paramKind,
  type SchemaDialect,
} from "./schema.js";
import { acceptParam, literalHeader } from "./shared-routes.js";

export type PlanIR = TsIR & { modelsPrefix?: string; dialect?: SchemaDialect };

/** Auth schemes of a service, by id: those the server reads itself, and `custom` ones only a verifier can check. */
export interface ServerAuth {
  schemes: Map<string, { auth: AuthIR; kind: "bearer" | "basic" | "apiKey" | "custom" }>;
  /** The `authorize` alternatives of an operation, or undefined without `@useAuth`. */
  alternatives(op: TsOperation): string | undefined;
}

export interface RouteCtx {
  ir: PlanIR;
  validate: boolean;
  use: Set<string>;
  imports: TsImport[];
  /** Module-level declarations (param schemas, hoisted body/response schemas, part descriptors). */
  hoisted: string[];
  /** Deduplicated hoisted schema expressions -> module-level const name. */
  hoistedSchemas: Map<string, string>;
  /** Runtime types the file uses. */
  types: Set<string>;
  /** `api-version` of a versioned service: where the version travels and the served version. */
  apiVersion?: ApiVersionOption & { version: string };
  /** `version: all`: requests for another version go on to the next router. */
  allVersions?: boolean;
  /** `features.opentelemetry`: every route runs in a SERVER span (serverSpan, inSpan). */
  otel?: boolean;
  /** Some multipart response parts are encoded by their schemas. */
  partEncode?: boolean;
  /** Media types other than text/* of bodies read as text. */
  textTypes?: Set<string>;
}

export interface Route {
  route: ExpressRoute;
  lines: string[];
}

const str = (value: string) => JSON.stringify(value);
export const key = (name: string) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : str(name));

function where(p: TsParam): string {
  return `${p.location} parameter '${p.wireName}'`;
}

export function hoistSchema(expr: string, c: RouteCtx): string {
  let name = c.hoistedSchemas.get(expr);
  if (!name) {
    name = `_schema${c.hoistedSchemas.size + 1}`;
    c.hoistedSchemas.set(expr, name);
    c.hoisted.push(`const ${name} = ${expr};`);
  }
  return name;
}

export function rawStreamOf(stream: TsStream | undefined): boolean {
  return stream?.protocol === "bytes" || stream?.protocol === "text";
}

function bodyKind(read: string | undefined, stream: TsStream | undefined): string {
  if (stream?.protocol === "jsonl") return "jsonl";
  if (stream?.protocol === "bytes") return "byteStream";
  if (stream?.protocol === "text") return "textStream";
  if (stream) return "sse";
  return read ?? "json";
}

function isJsonContentType(contentType: string | undefined): boolean {
  return contentType === undefined || /[/+]json(;|$)/i.test(contentType);
}

function statusCondition(codes: StatusCodes, ref: string): string {
  if (isDefaultStatus(codes)) return "true";
  if (isFixedStatus(codes)) return `${ref} === ${codes}`;
  return `${ref} >= ${codes.start} && ${ref} <= ${codes.end}`;
}

/** Whether the operation responds with server-sent events (alone or as a result variant). */
export function streamsEvents(op: TsOperation): boolean {
  const sse = (s: TsStream | undefined) => s !== undefined && (s.protocol === undefined || s.protocol === "sse");
  return op.result.kind === "single" ? sse(op.result.stream) : op.result.decl.variants.some((v) => sse(v.stream));
}

/** A single server-sent event stream: its events may carry `id` / `retry` (SseFields). */
export function singleEvents(op: TsOperation): boolean {
  return (
    op.result.kind === "single" &&
    op.result.stream !== undefined &&
    (op.result.stream.protocol === undefined || op.result.stream.protocol === "sse")
  );
}

/** A multipart descriptor: `[{ name, key?, kind, multi, optional?, decode?, contentType?, schema? }, …]`. */
function partsExpr(parts: readonly TsPart[], c: RouteCtx, read: boolean, op?: TsOperation): string {
  return `[${parts
    .map((p) => {
      const fields = [`name: ${str(p.name)}`];
      if (p.key !== p.name) fields.push(`key: ${str(p.key)}`);
      fields.push(`kind: ${str(p.kind)}`, `multi: ${p.multi}`);
      if (p.optional) fields.push("optional: true");
      const d = c.ir.dialect;
      const date = read && d !== undefined && p.type.date === true;
      if (date && p.kind === "text") {
        if (p.type.dateWire === "unixTimestamp") fields.push('decode: "number"');
      } else if (p.kind === "text" && paramKind(p.type) !== "string") fields.push(`decode: ${str(paramKind(p.type))}`);
      const contentType = p.contentTypes.find((t) => t !== "*/*");
      if (contentType && p.kind !== "text") fields.push(`contentType: ${str(contentType)}`);
      if (
        !read &&
        op &&
        d &&
        p.type.codec &&
        (p.kind === "json" || (p.kind === "text" && p.type.dateWire !== undefined))
      ) {
        c.partEncode = true;
        fields.push(`encode: (value) => ${encodeExpr(p.type, "value", op, c)}`);
      }
      if (read && d && p.kind !== "file" && !(p.kind === "text" && p.type.big) && (c.validate || p.type.codec)) {
        c.imports.push(d.base, ...d.imports(p.type));
        fields.push(`schema: ${d.schema(p.type)}`);
      }
      return `{ ${fields.join(", ")} }`;
    })
    .join(", ")}]`;
}

function eventsExpr(stream: TsStream): string | undefined {
  if (!stream.events) return undefined;
  return `[${stream.events
    .map((e) => {
      const parts = [`event: ${str(e.event)}`, `data: ${str(e.data)}`];
      if (e.literal !== undefined) parts.push(`literal: ${str(e.literal)}`);
      if (e.terminal) parts.push("terminal: true");
      return `{ ${parts.join(", ")} }`;
    })
    .join(", ")}]`;
}

/** The value of a JSON body as sent: encoded by its schema (codecs, `validateResponses`). */
function encodeExpr(type: TsTypeUse, ref: string, op: TsOperation, c: RouteCtx): string {
  const d = c.ir.dialect;
  if (!d) return ref;
  c.imports.push(d.base, ...d.imports(type));
  c.use.add("encodeWith");
  const schema = hoistSchema(d.schema(type), c);
  return `encodeWith(${schema}, ${ref}, ${Boolean(type.codec)}, validateResponses, ${str(op.id)})`;
}

/** The XML document of a body (encoded by its schema first). */
function xmlExpr(xml: string, type: TsTypeUse, ref: string, op: TsOperation, c: RouteCtx): string {
  c.imports.push(xmlImport(c.ir, "encodeXml"));
  return `encodeXml(${str(xml)}, ${encodeExpr(type, ref, op, c)})`;
}

function xmlImport(ir: PlanIR, name: string): TsImport {
  return { name, from: ir.xml!.file, typeOnly: false, root: "models" };
}

function sendLine(
  type: TsTypeUse | undefined,
  status: string,
  kind: string,
  ref: string,
  contentType: string | undefined,
  op: TsOperation,
  c: RouteCtx,
  extra: { stream?: TsStream; parts?: readonly TsPart[]; xml?: string } = {},
): string {
  c.use.add("send");
  const ct =
    contentType &&
    !(kind === "json" && contentType === "application/json") &&
    !(kind === "sse" && contentType === "text/event-stream")
      ? str(contentType)
      : "undefined";
  const options: string[] = [];
  if (kind === "jsonl" && extra.stream && c.ir.dialect)
    options.push(`encode: (item) => ${encodeExpr(extra.stream.type, "item", op, c)}`);
  if (kind === "sse" && extra.stream) {
    const events = eventsExpr(extra.stream);
    if (events) {
      options.push(`events: ${events}`);
      if (c.ir.dialect) options.push(`encode: (item) => ${encodeExpr(extra.stream.type, "item", op, c)}`);
    }
  }
  if (kind === "multipart") options.push(`parts: ${partsExpr(extra.parts ?? [], c, false, op)}`);
  if (extra.xml !== undefined && type)
    return `return send(res, ${status}, "xml", ${xmlExpr(extra.xml, type, ref, op, c)}, ${str(contentType ?? "application/xml")});`;
  const value = kind === "json" && type ? encodeExpr(type, ref, op, c) : ref;
  const args = ["res", status, str(kind), value];
  if (ct !== "undefined" || options.length > 0) args.push(ct);
  if (options.length > 0) args.push(`{ ${options.join(", ")} }`);
  return `return send(${args.join(", ")});`;
}

function variantLines(v: TsResultVariant, op: TsOperation, c: RouteCtx): string[] {
  const status = v.status !== undefined ? String(v.status) : "result.status";
  const lines = v.headers.map((h) => {
    c.use.add("setHeader");
    const kind = h.type.dateWire === "rfc7231" ? "string" : paramKind(h.type);
    return `setHeader(res, ${str(h.wireName)}, result.headers?.[${str(h.name)}]${kind === "string" ? "" : `, ${str(kind)}`});`;
  });
  if (!v.body) {
    lines.push(`res.status(${status}).end();`, "return;");
    return lines;
  }
  const kind = bodyKind(v.read, v.stream);
  const ref = kind === "json" ? `result.body as ${v.body.text}` : "result.body";
  lines.push(
    sendLine(v.body, status, kind, ref, v.contentType, op, c, {
      ...(v.xml !== undefined ? { xml: v.xml } : {}),
      ...(v.stream ? { stream: v.stream } : {}),
      ...(v.parts ? { parts: v.parts } : {}),
    }),
  );
  return lines;
}

/** The runtime expression reading a parameter's raw value(s). */
function rawExpr(p: TsParam, list: boolean, route: ExpressRoute, use: Set<string>): string {
  const wire = str(p.location === "path" ? (route.groups.get(p.wireName) ?? p.wireName) : p.wireName);
  if (p.location === "path" && !route.groups.has(p.wireName)) return "undefined";
  const reader = { path: "pathParam", query: "queryParam", header: "headerParam", cookie: "cookieParam" }[p.location];
  if (!list) {
    use.add(reader);
    return `${reader}(req, ${wire})`;
  }
  if (p.location === "query" && p.explode && p.delimiter === undefined) {
    use.add("queryParams");
    return `queryParams(req, ${wire})`;
  }
  if (p.location === "header" && p.delimiter === undefined) {
    use.add("headerList");
    return `headerList(req, ${wire})`;
  }
  use.add(reader).add("split");
  return `split(${reader}(req, ${wire}), ${str(p.delimiter ?? ",")})`;
}

function decodeExpr(p: TsParam, route: ExpressRoute, use: Set<string>, schemaCheck: boolean): string {
  const item = itemText(p);
  if (item !== undefined) {
    use.add("decodeList");
    let kind: string;
    if (item === "globalThis.Date") {
      kind = /\bunixTimestampCodec\b|value \* 1000/.test(`${p.type.schema} ${p.type.effectSchema ?? ""}`)
        ? "unixDate"
        : "date";
    } else if (schemaCheck && isBigIntStringParam(p)) {
      kind = "integer";
    } else if ((item === "bigint" || item === "string") && p.type.codec) {
      kind = bigKind(p.type.schema) ?? paramKind(item);
    } else {
      kind = paramKind(item);
    }
    return `decodeList(${rawExpr(p, true, route, use)}, ${str(kind)}, ${str(where(p))}, ${!p.optional})`;
  }
  use.add("decodeParam");
  const kind = schemaCheck && isBigIntStringParam(p) ? "integer" : paramKind(p.type, p.json);
  return `decodeParam(${rawExpr(p, false, route, use)}, ${str(kind)}, ${str(where(p))}, ${!p.optional})`;
}

/** The media types a Content-Type parameter takes, unless it takes any string. */
function declaredTypes(p: TsParam, op: TsOperation): string[] | undefined {
  const literals = literalHeader(p, "content-type");
  if (literals) return literals;
  if (p.location !== "header" || p.wireName.toLowerCase() !== "content-type" || p.type.text === "string")
    return undefined;
  return op.body!.contentTypes ?? [op.body!.contentType];
}

/** Statements decoding (and validating) the parameters into `input`. */
function paramLines(g: TsGroup, op: TsOperation, route: ExpressRoute, c: RouteCtx, shared = false): string[] {
  if (op.params.length === 0) return [];
  const d = c.ir.dialect;
  const needsCheck = d !== undefined && (c.validate || op.params.some((p) => p.json && p.type.codec));
  const fields = op.params.map((p) => {
    c.imports.push(...p.type.imports);
    const accept = shared ? acceptParam(p) : undefined;
    const contentType = op.body ? declaredTypes(p, op) : undefined;
    if (contentType) {
      c.use.add("contentTypeParam").add("decodeParam");
      return `${key(p.name)}: decodeParam(contentTypeParam(req, ${JSON.stringify(contentType)}), "string", ${str(where(p))}, ${!p.optional})`;
    }
    if (accept?.length === 1) return `${key(p.name)}: ${str(accept[0])}`;
    return `${key(p.name)}: ${decodeExpr(p, route, c.use, c.validate && d !== undefined)}`;
  });
  if (needsCheck && d) {
    const schema = names.paramsSchema(g, op);
    const props = op.params.map((p) => {
      let inner: string;
      if (!c.validate && !(p.json && p.type.codec)) {
        inner = d.passthrough(p.type);
      } else if (isDateParam(p)) {
        inner = dateParamSchema(p, d);
      } else {
        inner = d.schema(p.type);
        c.imports.push(...d.imports(p.type));
      }
      return `${key(p.name)}: ${p.optional ? d.optional(inner) : inner}`;
    });
    c.hoisted.push(`const ${schema} = ${d.object(props)};`);
    c.imports.push(d.base);
    c.use.add("check");
    return [`const input = check(${schema}, {`, ...fields.map((f) => `  ${f},`), '}, "request parameters");'];
  }
  return [
    "const input = {",
    ...fields.map((f) => `  ${f},`),
    `} as Omit<${names.params(g, op)}, ${str(op.body?.name ?? "")}>;`,
  ];
}

/** Parser middleware and the expression reading the body. */
function bodyRead(g: TsGroup, op: TsOperation, c: RouteCtx): { middleware?: string; expr: string } {
  const body = op.body!;
  const { ir, use } = c;
  const bodyWhere = '"request body"';
  c.imports.push(...body.type.imports);
  const opt = body.optional ? " | undefined" : "";
  if (body.kind === "multipart") {
    use.add("multipartBody");
    const descriptor = names.partsConst(g, op);
    c.hoisted.push(`const ${descriptor}: PartSpec[] = ${partsExpr(body.parts ?? [], c, true)};`);
    c.types.add("PartSpec");
    return {
      middleware: "parsers.raw",
      expr: `multipartBody(req, ${descriptor}, ${bodyWhere}, ${!body.optional}) as unknown as ${body.type.text}${opt}`,
    };
  }
  if (body.jsonLines) {
    use.add("jsonLinesBody");
    const item = body.jsonLines;
    const d = ir.dialect;
    if (d && (c.validate || item.codec)) {
      c.imports.push(d.base, ...d.imports(item));
      use.add("check");
      const schema = hoistSchema(d.schema(item), c);
      return {
        expr: `jsonLinesBody(req, (item, where) => check(${schema}, item, where)) as AsyncIterable<${item.text}>`,
      };
    }
    return { expr: `jsonLinesBody(req) as AsyncIterable<${item.text}>` };
  }
  if (body.rawStream) {
    use.add("rawStreamBody");
    return { expr: `rawStreamBody(req, ${str(body.rawStream)})` };
  }
  if (body.kind === "file" || body.binary) {
    use.add("rawBody").add("requestBody");
    const read = `rawBody(req, ${body.kind === "file"})`;
    return {
      middleware: "parsers.raw",
      expr: `(requestBody(req, ${bodyWhere}, ${!body.optional}), ${read} as ${body.type.text}${opt})`,
    };
  }
  if (body.xml !== undefined) {
    use.add("xmlBody");
    c.imports.push(xmlImport(ir, "decodeXml"));
    const read = `xmlBody(req, (text) => decodeXml(${str(body.xml)}, text), ${bodyWhere}, ${!body.optional})`;
    const d = ir.dialect;
    if (d && (c.validate || body.type.codec)) {
      c.imports.push(d.base, ...d.imports(body.type));
      use.add("check");
      const schema = hoistSchema(body.optional ? d.optional(d.schema(body.type)) : d.schema(body.type), c);
      return {
        middleware: "parsers.xml",
        expr: `check(${schema}, ${read}, ${bodyWhere})${d.lib === "effect" ? ` as ${body.type.text}${opt}` : ""}`,
      };
    }
    return { middleware: "parsers.xml", expr: `${read} as ${body.type.text}${opt}` };
  }
  if (body.text || !isJsonContentType(body.contentType)) {
    use.add("requestBody").add("decodeParam");
    for (const type of body.contentTypes ?? [body.contentType]) {
      const media = type.split(";")[0].trim().toLowerCase();
      if (!media.startsWith("text/")) (c.textTypes ??= new Set()).add(media);
    }
    return {
      middleware: "parsers.text",
      expr: `decodeParam(requestBody(req, ${bodyWhere}, ${!body.optional}) as string | undefined, ${str(paramKind(body.type))}, ${bodyWhere}, ${!body.optional}) as ${body.type.text}${opt}`,
    };
  }
  use.add("requestBody");
  const raw = `requestBody(req, ${bodyWhere}, ${!body.optional})`;
  const d = ir.dialect;
  if (d && (c.validate || body.type.codec)) {
    c.imports.push(d.base, ...d.imports(body.type));
    use.add("check");
    const schema = hoistSchema(body.optional ? d.optional(d.schema(body.type)) : d.schema(body.type), c);
    return {
      middleware: "parsers.json",
      expr: `check(${schema}, ${raw}, ${bodyWhere})${d.lib === "effect" ? ` as ${body.type.text}${opt}` : ""}`,
    };
  }
  return { middleware: "parsers.json", expr: `${raw} as ${body.type.text}${opt}` };
}

/** `requireApiVersion` (400 unless the request carries the served version), unless the operation declares the parameter itself. */
function versionLine(op: TsOperation, c: RouteCtx): string[] {
  if (!c.apiVersion || declaresApiVersionParam(op.params, c.apiVersion)) return [];
  c.use.add("requireApiVersion");
  return ["requireApiVersion(req, apiVersion);"];
}

function authLine(op: TsOperation, auth: ServerAuth | undefined, c: RouteCtx, ctx: string): string[] {
  const alternatives = auth?.alternatives(op);
  if (alternatives === undefined) return [];
  c.use.add("authorize");
  return [`await authorize(${ctx}, ${alternatives}, options.auth);`];
}

function routeArg(route: ExpressRoute): string {
  return route.path !== undefined ? str(route.path) : `/${route.regex}/`;
}

export function httpRoute(
  g: TsGroup,
  op: TsOperation,
  route: ExpressRoute,
  auth: ServerAuth | undefined,
  c: RouteCtx,
  when?: string,
): Route {
  const lines: string[] = [
    ...authLine(op, auth, c, "ctx"),
    ...versionLine(op, c),
    ...paramLines(g, op, route, c, when !== undefined),
  ];
  const errors = xmlErrors(op, c);
  if (errors !== undefined) lines.unshift(`xmlErrors(res, ${errors});`);
  const handler = `handlers.${names.groupProperty(g)}.${op.name}`;
  let middleware: string | undefined;
  let bodyExpr: string | undefined;
  if (op.body) ({ middleware, expr: bodyExpr } = bodyRead(g, op, c));
  const args: string[] = [];
  if (op.params.length > 0 || op.body) {
    const parts = [
      ...(op.params.length > 0 ? ["...input"] : []),
      ...(op.body ? [`${key(op.body.name)}: ${bodyExpr}`] : []),
    ];
    lines.push(`const params: ${names.params(g, op)} = { ${parts.join(", ")} };`);
    args.push("params");
  }
  args.push("ctx");
  const call = `${handler}(${args.join(", ")})`;
  const r = op.result;
  c.imports.push(...r.type.imports);
  if (r.kind === "single") {
    if (r.type.text === "void" && !r.stream) {
      lines.push(`await ${call};`, `res.status(${r.status}).end();`);
    } else {
      lines.push(`const result = await ${call};`);
      const kind = bodyKind(r.read, r.stream);
      lines.push(
        sendLine(r.type, String(r.status), kind, "result", r.contentType, op, c, {
          ...(r.xml !== undefined ? { xml: r.xml } : {}),
          ...(r.stream ? { stream: r.stream } : {}),
          ...(r.parts ? { parts: r.parts } : {}),
        }),
      );
    }
  } else {
    c.imports.push(
      ...r.decl.variants.flatMap((v) => [...(v.body?.imports ?? []), ...v.headers.flatMap((h) => h.type.imports)]),
    );
    lines.push(
      `const result = (await ${call}) as { status: number; body?: unknown; headers?: Record<string, unknown> };`,
    );
    const variants = r.decl.variants;
    variants.forEach((v, i) => {
      let cond = statusCondition(v.statusCodes, "result.status");
      const later = variants.slice(i + 1).some((w) => statusCondition(w.statusCodes, "result.status") === cond);
      if (later && v.body) {
        c.use.add("bodyIs");
        const shape = `bodyIs(result.body, ${str(bodyKind(v.read, v.stream))})`;
        cond = cond === "true" ? shape : `${cond} && ${shape}`;
      }
      const inner = variantLines(v, op, c);
      if (cond === "true") lines.push(...inner);
      else lines.push(`if (${cond}) {`, ...inner.map((l) => `  ${l}`), "}");
    });
    if (!variants.some((v) => isDefaultStatus(v.statusCodes))) {
      c.use.add("undeclaredStatus");
      lines.push(`undeclaredStatus(res, result.status, ${str(op.id)});`);
    }
  }
  if (c.otel) c.use.add("serverSpan").add("inSpan");
  const routeHandler = c.otel ? "inSpan(async (req, res) => {" : "async (req, res) => {";
  const header = `router.${op.verb}(${routeArg(route)}, ${[...(when !== undefined ? [when] : []), ...(c.otel ? [`serverSpan(${str(op.path)})`] : []), ...(middleware ? [middleware] : []), routeHandler].join(", ")}`;
  const ctxFields = `req, res${streamsEvents(op) ? ', lastEventId: req.get("last-event-id")' : ""}`;
  return {
    route,
    lines: [
      header,
      `  const ctx: HandlerContext = { ${ctxFields} };`,
      ...lines.map((l) => `  ${l}`),
      c.otel ? "}));" : "});",
    ],
  };
}

/** The operation's XML error bodies, as ErrorEncoders; undefined without any. */
function xmlErrors(op: TsOperation, c: RouteCtx): string | undefined {
  const errors = op.errors.filter((e) => e.xml !== undefined);
  if (errors.length === 0) return undefined;
  c.use.add("xmlErrors");
  c.imports.push(xmlImport(c.ir, "encodeXml"));
  const encoders = [
    ...new Map(
      errors.map((e) => {
        c.imports.push(...e.errorClass.imports.map((i) => ({ ...i, typeOnly: false })));
        const d = c.ir.dialect;
        let ref = "body";
        if (d && e.body!.codec) {
          c.imports.push(d.base, ...d.imports(e.body!), ...e.body!.imports);
          ref = d.encode(hoistSchema(d.schema(e.body!), c), `body as ${e.body!.text}`);
        }
        return [e.errorClass.text, `[${e.errorClass.text}, (body) => encodeXml(${str(e.xml!)}, ${ref})]`] as const;
      }),
    ).values(),
  ];
  return `[${encoders.join(", ")}], ${str(errors[0].contentType ?? "application/xml")}`;
}

export function socketRoute(
  g: TsGroup,
  op: TsOperation,
  route: ExpressRoute,
  auth: ServerAuth | undefined,
  c: RouteCtx,
): Route {
  const lines = [...authLine(op, auth, c, "ctx"), ...versionLine(op, c), ...paramLines(g, op, route, c)];
  const args = op.params.length > 0 ? ["params", "socket", "ctx"] : ["socket", "ctx"];
  if (op.params.length > 0) lines.push(`const params: ${names.params(g, op)} = { ...input };`);
  lines.push(`return (socket) => handlers.${names.groupProperty(g)}.${op.name}(${args.join(", ")});`);
  return {
    route,
    lines: [
      "{",
      `  pattern: /${route.regex}/,`,
      "  prepare: async (req) => {",
      "    const ctx: UpgradeContext = { req };",
      ...lines.map((l) => `    ${l}`),
      "  },",
      "},",
    ],
  };
}
