import {
  authKind,
  declaresApiVersionParam,
  type ApiVersionOption,
  authSchemeTarget,
  isDefaultStatus,
  isFixedStatus,
  reportDiagnostic as reportCoreDiagnostic,
  reportUnsupportedFeature,
  resolveMeta,
  type AuthIR,
  type FileSpec,
  type StatusCodes,
  type TargetContext,
} from "@abhigyakrishna/tspgen-core";
import {
  modelsPrefix,
  propertyKey,
  relativeSpecifier,
  renderImports,
  reportDiagnostic,
  type TsGroup,
  type TsImport,
  type TsIR,
  type TsOperation,
  type TsParam,
  type TsPart,
  type TsResultVariant,
  type TsService,
  type TsStream,
  type TsTypeUse,
} from "@abhigyakrishna/tspgen-typescript";
import { reportDiagnostic as reportExpressDiagnostic } from "./lib.js";
import { NoTarget, type Program } from "@typespec/compiler";
import { names } from "./names.js";
import type { ExpressServerOptions } from "./options.js";
import { mockFiles } from "./mocks.js";
import { acceptParam, indistinct, literalHeader, produces, routeKey, shareParams, type Alternative } from "./shared-routes.js";
import { compareRoutes, expressRoute, type ExpressRoute } from "./paths.js";

export const RUNTIME = "server/runtime";
export const WEBSOCKET = "server/websocket";
const INDEX = "server/index";
const DOCS = "server/docs";
const TARGET = "the Express server";
const Z: TsImport = { name: "z", from: "zod", typeOnly: false, external: true };
const SCHEMA: TsImport = { name: "Schema", from: "effect", typeOnly: false, external: true };

/**
 * The generated schemas the server validates with (`schema-library`): the TypeScript emitter's zod schemas
 * (`features.zod`) or Effect schemas (`features.effect`).
 */
export interface SchemaDialect {
  lib: "zod" | "effect";
  base: TsImport;
  schema(t: TsTypeUse): string;
  imports(t: TsTypeUse): TsImport[];
  optional(expr: string): string;
  object(props: readonly string[]): string;
  /** A value already decoded (and checked) by the runtime. */
  passthrough(t: TsTypeUse): string;
  /** Encodes a value with a schema (error bodies). */
  encode(schema: string, ref: string): string;
  /** Decodes a wire value with a schema. */
  decode(schema: string, ref: string): string;
}

const ZOD: SchemaDialect = {
  lib: "zod",
  base: Z,
  schema: (t) => t.schema,
  imports: (t) => t.schemaImports,
  optional: (expr) => expr + ".optional()",
  object: (props) => "z.object({\n" + props.map((p) => "  " + p + ",").join("\n") + "\n})",
  decode: (schema, ref) => schema + ".parse(" + ref + ")",
  passthrough: (t) => "z.custom<" + t.text + ">()",
  encode: (schema, ref) => "z.encode(" + schema + ", " + ref + ")",
};

const EFFECT: SchemaDialect = {
  lib: "effect",
  base: SCHEMA,
  schema: (t) => t.effectSchema ?? "Schema.Unknown",
  imports: (t) => t.effectImports ?? [],
  optional: (expr) => "Schema.optional(" + expr + ")",
  object: (props) => "Schema.Struct({\n" + props.map((p) => "  " + p + ",").join("\n") + "\n})",
  decode: (schema, ref) => "Schema.decodeUnknownSync(" + schema + ")(" + ref + ")",
  passthrough: (t) => "Schema.declare((_: unknown): _ is " + t.text + " => true)",
  encode: (schema, ref) => "Schema.encodeUnknownSync(" + schema + ")(" + ref + ")",
};
const HTTP_ERROR: TsImport = { name: "HttpError", from: "api/errors", typeOnly: false, root: "models" };
const external = (name: string, from: string, typeOnly = false): TsImport => ({ name, from, typeOnly, external: true });

type PlanIR = TsIR & { modelsPrefix?: string; dialect?: SchemaDialect };

const str = (value: string) => JSON.stringify(value);
const key = (name: string) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : str(name));

function file(path: string, ir: PlanIR, imports: TsImport[], body: string, data: Record<string, unknown> = {}): FileSpec {
  return {
    path: path + ".ts",
    template: "ts/file",
    data: { imports: renderImports(path, imports, ir.importExtension, ir.modelsPrefix), body, zod: ir.zod, schemaLib: ir.dialect?.lib, ...data },
  };
}

/** Declarations a parameter's type text may name (aliases, enums), for `paramKind`. */
let declarations: TsIR["declarations"] = [];

/** The scalar kinds a type text stands for: string, number, boolean (resolving aliases, enums and unions). */
function scalarKinds(text: string, seen = new Set<string>()): Set<string> {
  const kinds = new Set<string>();
  for (const member of splitUnion(text)) {
    if (member === "number" || member === "bigint" || /^-?\d[\d.e+-]*$/.test(member)) kinds.add("number");
    else if (member === "boolean" || member === "true" || member === "false") kinds.add("boolean");
    else if (member === "null" || member === "undefined") continue;
    else if (/^\(.*\)$/.test(member)) for (const k of scalarKinds(member.slice(1, -1), seen)) kinds.add(k);
    else {
      const decl = seen.has(member) ? undefined : declarations.find((d) => d.name === member);
      seen.add(member);
      if (decl?.kind === "alias") for (const k of scalarKinds(decl.type.text, seen)) kinds.add(k);
      else if (decl?.kind === "enum") for (const m of decl.members) kinds.add(typeof m.value === "number" ? "number" : "string");
      else kinds.add("string");
    }
  }
  return kinds;
}

/** Top-level members of a union type text. */
function splitUnion(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  let quote: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if ("(<[{".includes(ch)) depth++;
    else if (")>]}".includes(ch)) depth--;
    else if (ch === "|" && depth === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(text.slice(start).trim());
  return out.filter((m) => m !== "");
}

/**
 * How a parameter / header value decodes and encodes (the runtime's ParamKind): a single scalar kind, or a
 * "|"-joined set for unions mixing them (`"newest" | number` → "string|number": numeric text becomes a number).
 */
export function paramKind(type: TsTypeUse | string, json = false): string {
  if (json) return "json";
  const text = typeof type === "string" ? type : type.text;
  if (typeof type !== "string" && type.date) return type.dateWire === "unixTimestamp" ? "unixDate" : "date";
  if (typeof type !== "string" && type.big) return bigKind(type.schema) ?? "string";
  if (text === "globalThis.Date") return "date";
  const kinds = scalarKinds(text);
  if (kinds.size === 0) return "string";
  return ["string", "number", "boolean"].filter((k) => kinds.has(k)).join("|");
}

/** `big-numbers` parameter kind of a schema naming a big-number codec: "bigint", "integer" (exact text) or "decimal". */
function bigKind(schema: string): string | undefined {
  if (/\bbigInt(Number|String)(Effect)?\b|\bBigInt(Number|String)Effect\b/.test(schema)) return "bigint";
  if (/\b(integerText|IntegerTextEffect)\b/.test(schema)) return "integer";
  if (/\b(decimalText|DecimalTextEffect)\b/.test(schema)) return "decimal";
  return undefined;
}

/** The item type text of an array parameter, or undefined for a single value. */
function itemText(p: TsParam): string | undefined {
  if (p.json) return undefined;
  const text = p.type.text.replace(/ \| null$/, "");
  const match = /^(?:\((.*)\)|(.*))\[\]$/.exec(text) ?? /^(?:readonly )?Array<(.*)>$/.exec(text);
  return match ? (match[1] ?? match[2])! : undefined;
}

function where(p: TsParam): string {
  return p.location + " parameter '" + p.wireName + "'";
}

/** Operations marked `webSocket` (server scope, the `typescript` scope, or the Next.js client's scope). */
function isWebSocket(program: Program, op: TsOperation, report = true): boolean {
  const value = resolveMeta(op.meta, "typescript", "ts-express-server").webSocket ?? resolveMeta(op.meta, "typescript", "ts-nextjs-client").webSocket;
  if (value === undefined || value === false) return false;
  const success = op.result.kind === "union" ? op.result.decl.variants.some((v) => v.body || v.headers.length > 0) : op.result.type.text !== "void";
  const reason =
    value !== true ? "webSocket metadata must be a boolean"
      : op.verb !== "get" ? "it must be a GET operation"
        : op.body ? "it has a request body"
          : success ? "it has a success body or success headers"
            : undefined;
  if (reason) {
    if (report) reportDiagnostic(program, { code: "invalid-websocket", format: { operation: op.id, reason }, target: NoTarget });
    return false;
  }
  return true;
}

/** Auth schemes of a service, by id: those the server reads itself, and `custom` ones only a verifier can check. */
interface ServerAuth {
  schemes: Map<string, { auth: AuthIR; kind: "bearer" | "basic" | "apiKey" | "custom" }>;
  /** The `authorize` alternatives of an operation, or undefined without `@useAuth`. */
  alternatives(op: TsOperation): string | undefined;
}

function serverAuth(program: Program, s: TsService): ServerAuth | undefined {
  const schemes: ServerAuth["schemes"] = new Map();
  for (const auth of s.auth) {
    if (auth.type === "noAuth") continue;
    const kind = authKind(auth);
    schemes.set(auth.id, { auth, kind: kind ?? "custom" });
    if (kind) continue;
    reportCoreDiagnostic(program, {
      code: "unsupported-auth-scheme",
      messageId: "hook",
      format: {
        scheme: auth.id,
        kind: auth.type === "http" ? ("http " + (auth.scheme ?? "")).trim() : auth.type,
        target: TARGET,
        hook: "a custom verifier (auth." + auth.id + ")",
      },
      target: authSchemeTarget(program, s.id, auth),
    });
  }
  const used = s.groups.some((g) => g.operations.some((op) => op.auth?.options.some((o) => o.length > 0)));
  if (!used) return undefined;
  return {
    schemes,
    alternatives(op) {
      if (!op.auth || op.auth.options.length === 0) return undefined;
      // A custom scheme is only satisfied by its verifier: without one, its alternatives fail (closed).
      const options = op.auth.options;
      if (options.every((o) => o.length === 0)) return undefined;
      return "[" + options.map((o) => "[" + [...new Set(o)].map((id) => {
        const { auth, kind } = schemes.get(id)!;
        const location = kind === "apiKey" ? ", in: " + str(auth.in ?? "header") + ", name: " + str(auth.name ?? "") : "";
        const challenge = kind === "custom" && auth.type === "http" && auth.scheme ? ", challenge: " + str(auth.scheme) : "";
        return "{ id: " + str(id) + ", kind: " + str(kind) + location + challenge + " }";
      }).join(", ") + "]").join(", ") + "]";
    },
  };
}

interface Ctx {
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

function hoistSchema(expr: string, c: Ctx): string {
  let name = c.hoistedSchemas.get(expr);
  if (!name) {
    name = `_schema${c.hoistedSchemas.size + 1}`;
    c.hoistedSchemas.set(expr, name);
    c.hoisted.push(`const ${name} = ${expr};`);
  }
  return name;
}

/** Why an operation cannot be served, or undefined. */
function unsupportedReason(op: TsOperation): string | undefined {
  if (op.body?.kind === "multipart" && !(op.body.parts?.length)) return "its multipart body has no parts";
  return undefined;
}

function rawStreamOf(stream: TsStream | undefined): boolean {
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
  if (isFixedStatus(codes)) return ref + " === " + codes;
  return ref + " >= " + codes.start + " && " + ref + " <= " + codes.end;
}

/** A multipart descriptor: `[{ name, key?, kind, multi, optional?, decode?, contentType?, schema? }, …]`. */
function partsExpr(parts: readonly TsPart[], c: Ctx, read: boolean, op?: TsOperation): string {
  return "[" + parts.map((p) => {
    const fields = ["name: " + str(p.name)];
    if (p.key !== p.name) fields.push("key: " + str(p.key));
    fields.push("kind: " + str(p.kind), "multi: " + p.multi);
    if (p.optional) fields.push("optional: true");
    const d = c.ir.dialect;
    // Dates are decoded by their schema, from the wire value.
    const date = read && d !== undefined && p.type.date === true;
    if (date && p.kind === "text") {
      if (p.type.dateWire === "unixTimestamp") fields.push("decode: \"number\"");
    } else if (p.kind === "text" && paramKind(p.type) !== "string") fields.push("decode: " + str(paramKind(p.type)));
    const contentType = p.contentTypes.find((t) => t !== "*/*");
    if (contentType && p.kind !== "text") fields.push("contentType: " + str(contentType));
    if (!read && op && d && p.type.codec && (p.kind === "json" || (p.kind === "text" && p.type.dateWire !== undefined))) {
      c.partEncode = true;
      fields.push("encode: (value) => " + encodeExpr(p.type, "value", op, c));
    }
    if (read && d && p.kind !== "file" && !(p.kind === "text" && p.type.big) && (c.validate || p.type.codec)) {
      c.imports.push(d.base, ...d.imports(p.type));
      fields.push("schema: " + d.schema(p.type));
    }
    return "{ " + fields.join(", ") + " }";
  }).join(", ") + "]";
}

function eventsExpr(stream: TsStream): string | undefined {
  if (!stream.events) return undefined;
  return "[" + stream.events.map((e) => {
    const parts = ["event: " + str(e.event), "data: " + str(e.data)];
    if (e.literal !== undefined) parts.push("literal: " + str(e.literal));
    if (e.terminal) parts.push("terminal: true");
    return "{ " + parts.join(", ") + " }";
  }).join(", ") + "]";
}

/** The value of a JSON body as sent: encoded by its schema (codecs, `validateResponses`). */
function encodeExpr(type: TsTypeUse, ref: string, op: TsOperation, c: Ctx): string {
  const d = c.ir.dialect;
  if (!d) return ref;
  c.imports.push(d.base, ...d.imports(type));
  c.use.add("encodeWith");
  const schema = hoistSchema(d.schema(type), c);
  return "encodeWith(" + schema + ", " + ref + ", " + Boolean(type.codec) + ", validateResponses, " + str(op.id) + ")";
}

/** The XML document of a body (encoded by its schema first). */
function xmlExpr(xml: string, type: TsTypeUse, ref: string, op: TsOperation, c: Ctx): string {
  c.imports.push(xmlImport(c.ir, "encodeXml"));
  return "encodeXml(" + str(xml) + ", " + encodeExpr(type, ref, op, c) + ")";
}

function xmlImport(ir: PlanIR, name: string): TsImport {
  return { name, from: ir.xml!.file, typeOnly: false, root: "models" };
}

function sendLine(type: TsTypeUse | undefined, status: string, kind: string, ref: string, contentType: string | undefined, op: TsOperation, c: Ctx, extra: { stream?: TsStream; parts?: readonly TsPart[]; xml?: string } = {}): string {
  c.use.add("send");
  const ct = contentType && !(kind === "json" && contentType === "application/json") && !(kind === "sse" && contentType === "text/event-stream") ? str(contentType) : "undefined";
  const options: string[] = [];
  if (kind === "jsonl" && extra.stream && c.ir.dialect) options.push("encode: (item) => " + encodeExpr(extra.stream.type, "item", op, c));
  if (kind === "sse" && extra.stream) {
    const events = eventsExpr(extra.stream);
    if (events) {
      options.push("events: " + events);
      if (c.ir.dialect) options.push("encode: (item) => " + encodeExpr(extra.stream.type, "item", op, c));
    }
  }
  if (kind === "multipart") options.push("parts: " + partsExpr(extra.parts ?? [], c, false, op));
  if (extra.xml !== undefined && type) return "return send(res, " + status + ", \"xml\", " + xmlExpr(extra.xml, type, ref, op, c) + ", " + str(contentType ?? "application/xml") + ");";
  const value = kind === "json" && type ? encodeExpr(type, ref, op, c) : ref;
  const args = ["res", status, str(kind), value];
  if (ct !== "undefined" || options.length > 0) args.push(ct);
  if (options.length > 0) args.push("{ " + options.join(", ") + " }");
  return "return send(" + args.join(", ") + ");";
}

function variantLines(v: TsResultVariant, op: TsOperation, c: Ctx): string[] {
  const status = v.status !== undefined ? String(v.status) : "result.status";
  const lines = v.headers.map((h) => {
    c.use.add("setHeader");
    const kind = h.type.dateWire === "rfc7231" ? "string" : paramKind(h.type);
    return "setHeader(res, " + str(h.wireName) + ", result.headers?.[" + str(h.name) + "]" + (kind === "string" ? "" : ", " + str(kind)) + ");";
  });
  if (!v.body) {
    lines.push("res.status(" + status + ").end();", "return;");
    return lines;
  }
  const kind = bodyKind(v.read, v.stream);
  const ref = kind === "json" ? "result.body as " + v.body.text : "result.body";
  lines.push(sendLine(v.body, status, kind, ref, v.contentType, op, c, { ...(v.xml !== undefined ? { xml: v.xml } : {}), ...(v.stream ? { stream: v.stream } : {}), ...(v.parts ? { parts: v.parts } : {}) }));
  return lines;
}

/** The runtime expression reading a parameter's raw value(s). */
function rawExpr(p: TsParam, list: boolean, route: ExpressRoute, use: Set<string>): string {
  const wire = str(p.location === "path" ? route.groups.get(p.wireName) ?? p.wireName : p.wireName);
  if (p.location === "path" && !route.groups.has(p.wireName)) return "undefined";
  const reader = { path: "pathParam", query: "queryParam", header: "headerParam", cookie: "cookieParam" }[p.location];
  if (!list) {
    use.add(reader);
    return reader + "(req, " + wire + ")";
  }
  if (p.location === "query" && p.explode && p.delimiter === undefined) {
    use.add("queryParams");
    return "queryParams(req, " + wire + ")";
  }
  if (p.location === "header" && p.delimiter === undefined) {
    use.add("headerList");
    return "headerList(req, " + wire + ")";
  }
  use.add(reader).add("split");
  return "split(" + reader + "(req, " + wire + "), " + str(p.delimiter ?? ",") + ")";
}

function isDateParam(p: TsParam): boolean {
  if (p.json) return false;
  const item = itemText(p);
  if (item !== undefined) return item === "globalThis.Date";
  return p.type.date === true || p.type.text === "globalThis.Date | null";
}

function isBigIntStringParam(p: TsParam): boolean {
  if (p.json) return false;
  return /\bbigIntString\b|\bBigIntStringEffect\b/.test(p.type.schema + " " + (p.type.effectSchema ?? ""));
}

function dateParamSchema(p: TsParam, d: SchemaDialect): string {
  const raw = d.schema(p.type);
  if (d.lib === "zod") {
    return raw.replace(/\b(dateTimeCodec|httpDateCodec|unixTimestampCodec)\b/g, "z.instanceof(globalThis.Date)");
  }
  return raw
    .replace(/Schema\.DateFromString/g, "Schema.Date")
    .replace(/Schema\.(?:String|Number)\.pipe\(Schema\.decodeTo\(Schema\.Date, SchemaTransformation\.transform\(\{[^}]*\}\)\)\)/g, "Schema.Date");
}

function decodeExpr(p: TsParam, route: ExpressRoute, use: Set<string>, schemaCheck: boolean): string {
  const item = itemText(p);
  if (item !== undefined) {
    use.add("decodeList");
    let kind: string;
    if (item === "globalThis.Date") {
      kind = /\bunixTimestampCodec\b|value \* 1000/.test(p.type.schema + " " + (p.type.effectSchema ?? "")) ? "unixDate" : "date";
    } else if (schemaCheck && isBigIntStringParam(p)) {
      kind = "integer";
    } else if ((item === "bigint" || item === "string") && p.type.codec) {
      kind = bigKind(p.type.schema) ?? paramKind(item);
    } else {
      kind = paramKind(item);
    }
    return "decodeList(" + rawExpr(p, true, route, use) + ", " + str(kind) + ", " + str(where(p)) + ", " + !p.optional + ")";
  }
  use.add("decodeParam");
  const kind = schemaCheck && isBigIntStringParam(p) ? "integer" : paramKind(p.type, p.json);
  return "decodeParam(" + rawExpr(p, false, route, use) + ", " + str(kind) + ", " + str(where(p)) + ", " + !p.optional + ")";
}

/** The media types a Content-Type parameter takes, unless it takes any string. */
function declaredTypes(p: TsParam, op: TsOperation): string[] | undefined {
  const literals = literalHeader(p, "content-type");
  if (literals) return literals;
  if (p.location !== "header" || p.wireName.toLowerCase() !== "content-type" || p.type.text === "string") return undefined;
  return op.body!.contentTypes ?? [op.body!.contentType];
}

/** Statements decoding (and validating) the parameters into `input`. */
function paramLines(g: TsGroup, op: TsOperation, route: ExpressRoute, c: Ctx, shared = false): string[] {
  if (op.params.length === 0) return [];
  const d = c.ir.dialect;
  const needsCheck = d !== undefined && (c.validate || op.params.some((p) => p.json && p.type.codec));
  const fields = op.params.map((p) => {
    c.imports.push(...p.type.imports);
    // The route was chosen by the Accept header, which may hold ranges.
    const accept = shared ? acceptParam(p) : undefined;
    // A declared Content-Type also matches with parameters (charset).
    const contentType = op.body ? declaredTypes(p, op) : undefined;
    if (contentType) {
      c.use.add("contentTypeParam").add("decodeParam");
      return key(p.name) + ": decodeParam(contentTypeParam(req, " + JSON.stringify(contentType) + "), \"string\", " + str(where(p)) + ", " + !p.optional + ")";
    }
    if (accept?.length === 1) return key(p.name) + ": " + str(accept[0]!);
    return key(p.name) + ": " + decodeExpr(p, route, c.use, c.validate && d !== undefined);
  });
  if (needsCheck && d) {
    // Pre-decoded scalar/array dates keep their array/nullable constraints via Date instanceof/Schema.Date;
    // structured JSON parameters and big-number codecs always run their full schemas.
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
      return key(p.name) + ": " + (p.optional ? d.optional(inner) : inner);
    });
    c.hoisted.push("const " + schema + " = " + d.object(props) + ";");
    c.imports.push(d.base);
    c.use.add("check");
    return ["const input = check(" + schema + ", {", ...fields.map((f) => "  " + f + ","), "}, \"request parameters\");"];
  }
  return ["const input = {", ...fields.map((f) => "  " + f + ","), "} as Omit<" + names.params(g, op) + ", " + str(op.body?.name ?? "") + ">;"];
}

/** Parser middleware and the expression reading the body. */
function bodyRead(g: TsGroup, op: TsOperation, c: Ctx): { middleware?: string; expr: string } {
  const body = op.body!;
  const { ir, use } = c;
  const bodyWhere = "\"request body\"";
  c.imports.push(...body.type.imports);
  const opt = body.optional ? " | undefined" : "";
  if (body.kind === "multipart") {
    use.add("multipartBody");
    const descriptor = names.partsConst(g, op);
    c.hoisted.push("const " + descriptor + ": PartSpec[] = " + partsExpr(body.parts ?? [], c, true) + ";");
    c.types.add("PartSpec");
    return { middleware: "parsers.raw", expr: "multipartBody(req, " + descriptor + ", " + bodyWhere + ", " + !body.optional + ") as unknown as " + body.type.text + opt };
  }
  if (body.jsonLines) {
    use.add("jsonLinesBody");
    const item = body.jsonLines;
    const d = ir.dialect;
    if (d && (c.validate || item.codec)) {
      c.imports.push(d.base, ...d.imports(item));
      use.add("check");
      const schema = hoistSchema(d.schema(item), c);
      return { expr: "jsonLinesBody(req, (item, where) => check(" + schema + ", item, where)) as AsyncIterable<" + item.text + ">" };
    }
    return { expr: "jsonLinesBody(req) as AsyncIterable<" + item.text + ">" };
  }
  if (body.rawStream) {
    use.add("rawStreamBody");
    return { expr: "rawStreamBody(req, " + str(body.rawStream) + ")" };
  }
  if (body.kind === "file" || body.binary) {
    use.add("rawBody").add("requestBody");
    const read = "rawBody(req, " + (body.kind === "file") + ")";
    return { middleware: "parsers.raw", expr: "(requestBody(req, " + bodyWhere + ", " + !body.optional + "), " + read + " as " + body.type.text + opt + ")" };
  }
  if (body.xml !== undefined) {
    use.add("xmlBody");
    c.imports.push(xmlImport(ir, "decodeXml"));
    const read = "xmlBody(req, (text) => decodeXml(" + str(body.xml) + ", text), " + bodyWhere + ", " + !body.optional + ")";
    const d = ir.dialect;
    if (d && (c.validate || body.type.codec)) {
      c.imports.push(d.base, ...d.imports(body.type));
      use.add("check");
      const schema = hoistSchema(body.optional ? d.optional(d.schema(body.type)) : d.schema(body.type), c);
      return { middleware: "parsers.xml", expr: "check(" + schema + ", " + read + ", " + bodyWhere + ")" + (d.lib === "effect" ? " as " + body.type.text + opt : "") };
    }
    return { middleware: "parsers.xml", expr: read + " as " + body.type.text + opt };
  }
  if (body.text || !isJsonContentType(body.contentType)) {
    use.add("requestBody").add("decodeParam");
    for (const type of body.contentTypes ?? [body.contentType]) {
      const media = type.split(";")[0]!.trim().toLowerCase();
      if (!media.startsWith("text/")) (c.textTypes ??= new Set()).add(media);
    }
    return {
      middleware: "parsers.text",
      expr: "decodeParam(requestBody(req, " + bodyWhere + ", " + !body.optional + ") as string | undefined, " + str(paramKind(body.type)) + ", " + bodyWhere + ", " + !body.optional + ") as " + body.type.text + opt,
    };
  }
  use.add("requestBody");
  const raw = "requestBody(req, " + bodyWhere + ", " + !body.optional + ")";
  const d = ir.dialect;
  if (d && (c.validate || body.type.codec)) {
    c.imports.push(d.base, ...d.imports(body.type));
    use.add("check");
    const schema = hoistSchema(body.optional ? d.optional(d.schema(body.type)) : d.schema(body.type), c);
    return { middleware: "parsers.json", expr: "check(" + schema + ", " + raw + ", " + bodyWhere + ")" + (d.lib === "effect" ? " as " + body.type.text + opt : "") };
  }
  return { middleware: "parsers.json", expr: raw + " as " + body.type.text + opt };
}

/** `requireApiVersion` (400 unless the request carries the served version), unless the operation declares the parameter itself. */
function versionLine(op: TsOperation, c: Ctx): string[] {
  if (!c.apiVersion || declaresApiVersionParam(op.params, c.apiVersion)) return [];
  c.use.add("requireApiVersion");
  return ["requireApiVersion(req, apiVersion);"];
}

function authLine(op: TsOperation, auth: ServerAuth | undefined, c: Ctx, ctx: string): string[] {
  const alternatives = auth?.alternatives(op);
  if (alternatives === undefined) return [];
  c.use.add("authorize");
  return ["await authorize(" + ctx + ", " + alternatives + ", options.auth);"];
}

interface Route {
  route: ExpressRoute;
  lines: string[];
}

function routeArg(route: ExpressRoute): string {
  return route.path !== undefined ? str(route.path) : "/" + route.regex + "/";
}

function httpRoute(g: TsGroup, op: TsOperation, route: ExpressRoute, auth: ServerAuth | undefined, c: Ctx, when?: string): Route {
  const lines: string[] = [...authLine(op, auth, c, "ctx"), ...versionLine(op, c), ...paramLines(g, op, route, c, when !== undefined)];
  const errors = xmlErrors(op, c);
  if (errors !== undefined) lines.unshift("xmlErrors(res, " + errors + ");");
  const handler = "handlers." + names.groupProperty(g) + "." + op.name;
  let middleware: string | undefined;
  let bodyExpr: string | undefined;
  if (op.body) ({ middleware, expr: bodyExpr } = bodyRead(g, op, c));
  const args: string[] = [];
  if (op.params.length > 0 || op.body) {
    const parts = [...(op.params.length > 0 ? ["...input"] : []), ...(op.body ? [key(op.body.name) + ": " + bodyExpr] : [])];
    lines.push("const params: " + names.params(g, op) + " = { " + parts.join(", ") + " };");
    args.push("params");
  }
  args.push("ctx");
  const call = handler + "(" + args.join(", ") + ")";
  const r = op.result;
  c.imports.push(...r.type.imports);
  if (r.kind === "single") {
    if (r.type.text === "void" && !r.stream) {
      lines.push("await " + call + ";", "res.status(" + r.status + ").end();");
    } else {
      lines.push("const result = await " + call + ";");
      const kind = bodyKind(r.read, r.stream);
      lines.push(sendLine(r.type, String(r.status), kind, "result", r.contentType, op, c, { ...(r.xml !== undefined ? { xml: r.xml } : {}), ...(r.stream ? { stream: r.stream } : {}), ...(r.parts ? { parts: r.parts } : {}) }));
    }
  } else {
    c.imports.push(...r.decl.variants.flatMap((v) => [...(v.body?.imports ?? []), ...v.headers.flatMap((h) => h.type.imports)]));
    lines.push("const result = (await " + call + ") as { status: number; body?: unknown; headers?: Record<string, unknown> };");
    const variants = r.decl.variants;
    variants.forEach((v, i) => {
      let cond = statusCondition(v.statusCodes, "result.status");
      // Variants sharing a status are told apart by their body's shape (bytes, file, text, stream or JSON).
      const later = variants.slice(i + 1).some((w) => statusCondition(w.statusCodes, "result.status") === cond);
      if (later && v.body) {
        c.use.add("bodyIs");
        const shape = "bodyIs(result.body, " + str(bodyKind(v.read, v.stream)) + ")";
        cond = cond === "true" ? shape : cond + " && " + shape;
      }
      const inner = variantLines(v, op, c);
      if (cond === "true") lines.push(...inner);
      else lines.push("if (" + cond + ") {", ...inner.map((l) => "  " + l), "}");
    });
    if (!variants.some((v) => isDefaultStatus(v.statusCodes))) {
      c.use.add("undeclaredStatus");
      lines.push("undeclaredStatus(res, result.status, " + str(op.id) + ");");
    }
  }
  // features.opentelemetry: the span starts before any body parser; the handler runs in its context.
  if (c.otel) c.use.add("serverSpan").add("inSpan");
  const routeHandler = c.otel ? "inSpan(async (req, res) => {" : "async (req, res) => {";
  const header = "router." + op.verb + "(" + routeArg(route) + ", " + [...(when !== undefined ? [when] : []), ...(c.otel ? ["serverSpan(" + str(op.path) + ")"] : []), ...(middleware ? [middleware] : []), routeHandler].join(", ");
  // Event streams see the Last-Event-ID a reconnecting client sends.
  const ctxFields = "req, res" + (streamsEvents(op) ? ", lastEventId: req.get(\"last-event-id\")" : "");
  return { route, lines: [header, "  const ctx: HandlerContext = { " + ctxFields + " };", ...lines.map((l) => "  " + l), c.otel ? "}));" : "});"] };
}

/** The operation's XML error bodies, as ErrorEncoders; undefined without any. */
function xmlErrors(op: TsOperation, c: Ctx): string | undefined {
  const errors = op.errors.filter((e) => e.xml !== undefined);
  if (errors.length === 0) return undefined;
  c.use.add("xmlErrors");
  c.imports.push(xmlImport(c.ir, "encodeXml"));
  const encoders = [...new Map(errors.map((e) => {
    c.imports.push(...e.errorClass.imports.map((i) => ({ ...i, typeOnly: false })));
    const d = c.ir.dialect;
    let ref = "body";
    if (d && e.body!.codec) {
      c.imports.push(d.base, ...d.imports(e.body!), ...e.body!.imports);
      ref = d.encode(hoistSchema(d.schema(e.body!), c), "body as " + e.body!.text);
    }
    return [e.errorClass.text, "[" + e.errorClass.text + ", (body) => encodeXml(" + str(e.xml!) + ", " + ref + ")]"] as const;
  })).values()];
  return "[" + encoders.join(", ") + "], " + str(errors[0]!.contentType ?? "application/xml");
}

function socketRoute(g: TsGroup, op: TsOperation, route: ExpressRoute, auth: ServerAuth | undefined, c: Ctx): Route {
  const lines = [...authLine(op, auth, c, "ctx"), ...versionLine(op, c), ...paramLines(g, op, route, c)];
  const args = op.params.length > 0 ? ["params", "socket", "ctx"] : ["socket", "ctx"];
  if (op.params.length > 0) lines.push("const params: " + names.params(g, op) + " = { ...input };");
  lines.push("return (socket) => handlers." + names.groupProperty(g) + "." + op.name + "(" + args.join(", ") + ");");
  return {
    route,
    lines: [
      "{",
      "  pattern: /" + route.regex + "/,",
      "  prepare: async (req) => {",
      "    const ctx: UpgradeContext = { req };",
      ...lines.map((l) => "    " + l),
      "  },",
      "},",
    ],
  };
}

function paramsDecl(g: TsGroup, op: TsOperation, jsdoc: (docs?: string, indent?: string, deprecated?: string) => string): string | undefined {
  const fields = [
    ...op.params.map((p) => ({ key: p.name, type: p.type.text, optional: p.optional, docs: p.docs, deprecated: p.deprecated })),
    ...(op.body ? [{ key: op.body.name, type: op.body.type.text, optional: op.body.optional, docs: op.body.docs, deprecated: op.body.deprecated }] : []),
  ];
  if (fields.length === 0) return undefined;
  const lines = fields.map((f) => jsdoc(f.docs, "  ", f.deprecated) + "  " + key(f.key) + (f.optional ? "?" : "") + ": " + f.type + ";");
  return "export interface " + names.params(g, op) + " {\n" + lines.join("\n") + "\n}";
}

export interface ExpressGroup {
  group: TsGroup;
  operations: TsOperation[];
  paramsDecls: string[];
}

function jsdoc(docs?: string, indent = "", deprecated?: string): string {
  const sanitize = (text: string) => text.replace(/\*\//g, "* /").replace(/\r\n|\r|\n|\u2028|\u2029/g, "\n");
  const lines = [
    ...(docs ? sanitize(docs).split("\n") : []),
    ...(deprecated ? sanitize("@deprecated " + deprecated).split("\n") : []),
  ];
  if (lines.length === 0) return "";
  return indent + "/**\n" + lines.map((l) => indent + " *" + (l ? " " + l : "")).join("\n") + "\n" + indent + " */\n";
}

/** Whether the operation responds with server-sent events (alone or as a result variant). */
function streamsEvents(op: TsOperation): boolean {
  const sse = (s: TsStream | undefined) => s !== undefined && (s.protocol === undefined || s.protocol === "sse");
  return op.result.kind === "single" ? sse(op.result.stream) : op.result.decl.variants.some((v) => sse(v.stream));
}

/** A single server-sent event stream: its events may carry `id` / `retry` (SseFields). */
function singleEvents(op: TsOperation): boolean {
  return op.result.kind === "single" && op.result.stream !== undefined && (op.result.stream.protocol === undefined || op.result.stream.protocol === "sse");
}

/** The type a handler returns: streams may be any (async) iterable or a ReadableStream; events may carry SseFields. */
function returnType(op: TsOperation): string {
  const r = op.result;
  if (r.kind === "single" && r.stream) {
    const item = singleEvents(op) ? "(" + r.stream.type.text + ") & SseFields" : r.stream.type.text;
    return "AsyncIterable<" + item + "> | Iterable<" + item + ">" + (rawStreamOf(r.stream) ? " | ReadableStream<" + item + ">" : "");
  }
  return r.type.text;
}

/** A planned service: its file, and what the mock server needs of it. */
export interface PlannedService {
  spec: FileSpec;
  sockets: boolean;
  groups: ExpressGroup[];
  socketOps: Set<TsOperation>;
  routed: boolean;
  /** Some routes are shared by several operations. */
  shared: boolean;
  /** Some multipart response parts are encoded by their schemas. */
  partEncode: boolean;
  /** Media types other than text/* of bodies read as text. */
  textTypes: string[];
  /** Some operations take a declared Content-Type. */
  contentTypes: boolean;
  authIds: string[];
}

function serviceFile(program: Program, ir: PlanIR, s: TsService, validate: boolean, validateResponses: boolean, apiVersion?: Ctx["apiVersion"], otel = false, allVersions = false): PlannedService | undefined {
  const c: Ctx = { ir, validate, use: new Set(), imports: [], hoisted: [], hoistedSchemas: new Map(), types: new Set(), ...(apiVersion ? { apiVersion } : {}), ...(otel ? { otel } : {}) };
  if (apiVersion && allVersions) c.use.add("otherVersion");
  const auth = serverAuth(program, s);
  const groups: ExpressGroup[] = [];
  const routes: Route[] = [];
  const sockets: Route[] = [];
  const socketOps = new Set<TsOperation>();
  // Operations sharing a verb and path, in declaration order: told apart by Accept and Content-Type.
  const byRoute = new Map<string, TsOperation[]>();
  for (const op of s.groups.flatMap((g) => g.operations)) {
    if (unsupportedReason(op) || isWebSocket(program, op, false)) continue;
    const same = byRoute.get(routeKey(op)) ?? [];
    byRoute.set(routeKey(op), [...same, op]);
  }
  const unreachable = new Map<TsOperation, string>();
  const sharedOf = new Map<string, { ops: TsOperation[]; name: string; route?: ExpressRoute }>();
  for (const [key, ops] of byRoute) {
    if (ops.length < 2) continue;
    const kept: TsOperation[] = [];
    for (const op of ops) {
      const clash = indistinct(op, kept);
      if (clash) unreachable.set(op, "it has the verb and path of '" + clash.id + "', and neither Accept nor Content-Type tells them apart");
      else kept.push(op);
    }
    if (kept.length < 2) continue;
    const name = "alternatives" + (sharedOf.size + 1);
    sharedOf.set(key, { ops: kept, name });
    const alternatives = kept.map((op): Alternative => ({
      ...(produces(op) ? { accepts: produces(op)! } : {}),
      ...(op.body ? { consumes: op.body.contentTypes ?? [op.body.contentType], ...(op.body.optional ? { bodyOptional: true } : {}) } : {}),
    }));
    c.types.add("RouteAlternative");
    c.hoisted.push("const " + name + ": RouteAlternative[] = " + JSON.stringify(alternatives) + ";");
  }
  for (const g of s.groups) {
    const operations: TsOperation[] = [];
    for (const op of g.operations) {
      const reason = unsupportedReason(op) ?? unreachable.get(op);
      if (reason) {
        reportExpressDiagnostic(program, { code: "express-server-unsupported", format: { operation: op.id, reason }, target: NoTarget });
        continue;
      }
      const socket = isWebSocket(program, op);
      const route = expressRoute(program, op, socket);
      if (route === undefined) continue;
      operations.push(op);
      if (socket) {
        socketOps.add(op);
        sockets.push(socketRoute(g, op, route, auth, c));
      } else {
        const shared = sharedOf.get(routeKey(op));
        if (!shared) {
          routes.push(httpRoute(g, op, route, auth, c));
          continue;
        }
        c.use.add("when");
        const joint = shareParams(route, (shared.route ??= route));
        routes.push(httpRoute(g, op, joint, auth, c, "when(" + shared.name + ", " + shared.ops.indexOf(op) + ")"));
      }
    }
    if (operations.length === 0) continue;
    groups.push({ group: g, operations, paramsDecls: operations.flatMap((op) => paramsDecl(g, op, jsdoc) ?? []) });
  }
  if (groups.length === 0) return undefined;
  // Stable sort: literal segments before parameters before wildcards, RegExp routes last.
  const ordered = routes.map((r, i) => ({ r, i })).sort((a, b) => compareRoutes(a.r.route, b.r.route) || a.i - b.i).map((x) => x.r);
  const orderedSockets = sockets.map((r, i) => ({ r, i })).sort((a, b) => compareRoutes(a.r.route, b.r.route, true) || a.i - b.i).map((x) => x.r);
  const parsers = ordered.some((r) => r.lines[0]!.includes("parsers."));
  // Typed error bodies with date codecs are encoded by their schema.
  const encoders = new Map<string, string>();
  const d = ir.dialect;
  if (d) {
    for (const op of groups.flatMap((eg) => eg.operations)) {
      for (const e of op.errors) {
        if (!e.body?.codec || encoders.has(e.errorClass.text)) continue;
        c.imports.push(...e.errorClass.imports.map((i) => ({ ...i, typeOnly: false })), d.base, ...d.imports(e.body));
        const schema = hoistSchema(d.schema(e.body), c);
        encoders.set(e.errorClass.text, "[" + e.errorClass.text + ", (body) => " + d.encode(schema, "body as " + e.body.text) + "]");
        c.imports.push(...e.body.imports);
      }
    }
  }
  const path = names.serviceFile(s);
  const runtime = (name: string, typeOnly = false): TsImport => ({ name, from: RUNTIME, typeOnly });
  const ws = (name: string, typeOnly = false): TsImport => ({ name, from: WEBSOCKET, typeOnly });
  const schemes = auth ? [...auth.schemes.values()] : [];
  const imports: TsImport[] = [
    ...(ordered.length > 0 ? [external("Router", "express"), runtime("errorHandler"), runtime("HandlerContext", true), runtime("RouterOptions", true)] : []),
    ...(parsers ? [runtime("bodyParsers")] : []),
    ...(encoders.size > 0 ? [runtime("ErrorEncoder", true)] : []),
    ...(schemes.some((x) => x.kind !== "custom") ? [runtime("AuthVerifier", true)] : []),
    ...(schemes.some((x) => x.kind === "custom") ? [runtime("CustomAuthVerifier", true)] : []),
    ...(schemes.some((x) => x.kind === "basic") ? [runtime("BasicCredentials", true)] : []),
    ...(sockets.length > 0 ? [external("WebSocket", "ws", true), external("Server", "node:http", true), ws("attachWebSockets"), ws("UpgradeContext", true), ws("WebSocketOptions", true), ws("WebSocketServer", true)] : []),
    ...[...c.use].map((n) => runtime(n)),
    ...[...c.types].map((n) => runtime(n, true)),
    ...(groups.some((eg) => eg.operations.some((op) => !socketOps.has(op) && singleEvents(op))) ? [runtime("SseFields", true)] : []),
    ...c.imports,
  ];
  const handlerSignature = (g: TsGroup, op: TsOperation) => {
    const params = op.params.length > 0 || op.body ? "params: " + names.params(g, op) + ", " : "";
    if (socketOps.has(op)) return op.name + "(" + params + "socket: WebSocket, ctx: UpgradeContext): void | Promise<void>;";
    const result = returnType(op);
    return op.name + "(" + params + "ctx: HandlerContext): Promise<" + result + "> | " + result + ";";
  };
  const authMembers = schemes.map(({ auth: a, kind }) => kind === "custom" ? {
    key: propertyKey(a.id),
    optional: true,
    type: "CustomAuthVerifier",
    docs: "Checks the " + (a.type === "http" ? "http " + (a.scheme ?? "") : a.type) + " scheme, which the server cannot read itself; without it, alternatives needing it fail.",
  } : ({
    key: propertyKey(a.id),
    optional: false,
    type: "AuthVerifier<" + (kind === "basic" ? "BasicCredentials" : "string") + ">",
    docs: kind === "basic" ? "Checks HTTP Basic credentials." : kind === "bearer" ? "Checks a bearer token (Authorization: Bearer …)." : "Checks the API key sent in the " + (a.in ?? "header") + " '" + (a.name ?? "") + "'.",
  }));
  return {
    sockets: sockets.length > 0,
    groups,
    socketOps,
    routed: ordered.length > 0,
    shared: sharedOf.size > 0,
    partEncode: c.partEncode === true,
    textTypes: [...(c.textTypes ?? [])],
    contentTypes: c.use.has("contentTypeParam"),
    authIds: schemes.map((x) => x.auth.id),
    spec: file(path, ir, imports, "ts-express/service", {
      service: s,
      groups,
      hoisted: c.hoisted,
      routes: ordered.map((r) => r.lines.join("\n")),
      sockets: orderedSockets.map((r) => r.lines.join("\n")),
      parsers,
      encoders: [...encoders.values()],
      validateResponses,
      allVersions: apiVersion !== undefined && allVersions,
      apiVersion: routes.length > 0 || sockets.length > 0 ? apiVersion : undefined,
      authMembers,
      // Only custom schemes: every verifier is optional, and so is `auth`.
      authOptional: authMembers.every((m) => m.optional),
      names,
      jsdoc,
      handlerSignature,
    }),
  };
}

/** The version a versioned service serves, with where requests carry it, when `api-version` is set. */
function apiVersionOf(ir: TsIR, options: ExpressServerOptions, service: TsService): Ctx["apiVersion"] {
  const option = options["api-version"];
  const version = ir.api.services.find((s) => s.id === service.id)?.version?.value;
  return option && version !== undefined ? { ...option, version } : undefined;
}

/** `swagger-ui`; versions generated together have their own default paths. */
function docsFile(ir: PlanIR, options: ExpressServerOptions, service: TsService, ctx: TargetContext): FileSpec {
  const version = ctx.emitterOptions["all-versions"];
  const suffix = typeof version === "string" ? "/" + version.replace(/[^A-Za-z0-9._~-]+/g, "-") : "";
  return file(DOCS, ir, [external("Router", "express"), external("readFile", "node:fs/promises")], "ts-express/docs", {
    document: options["openapi-path"],
    docsPath: options["docs-path"] ?? "/docs" + suffix,
    openapiPath: options["openapi-route"] ?? "/openapi" + suffix,
    title: ir.api.services.find((s) => s.id === service.id)?.title ?? service.name,
  });
}

export function planExpressFiles(tsIR: TsIR, options: ExpressServerOptions, ctx: TargetContext): FileSpec[] {
  const requested = options["schema-library"];
  const lib = requested ?? (tsIR.zod ? "zod" : tsIR.effect ? "effect" : undefined);
  const available = lib === "zod" ? tsIR.zod : lib === "effect" ? tsIR.effect === true : false;
  if (requested && !available) {
    reportCoreDiagnostic(ctx.program, {
      code: "unsupported-feature",
      messageId: "option",
      format: { key: "schema-library: " + requested, reason: "without features." + requested + " on the TypeScript emitter; requests are not validated" },
      target: NoTarget,
    });
  }
  const dialect = available ? (lib === "zod" ? ZOD : EFFECT) : undefined;
  const ir: PlanIR = { ...tsIR, modelsPrefix: modelsPrefix(ctx.outputDir, ctx.modelsOutputDir), ...(dialect ? { dialect } : {}) };
  declarations = ir.declarations;
  const validate = options.features.validate && dialect !== undefined;
  if (!dialect) {
    reportUnsupportedFeature(ctx.program, ctx.features, "validate", "neither features.zod nor features.effect on the TypeScript emitter");
    reportUnsupportedFeature(ctx.program, ctx.features, "validate-responses", "neither features.zod nor features.effect on the TypeScript emitter");
  }
  const validateResponses = options.features["validate-responses"] && dialect !== undefined;
  const otel = options.features.opentelemetry;
  const allVersions = typeof ctx.emitterOptions["all-versions"] === "string";
  const services = ir.services.filter((s) => s.groups.length > 0);
  const planned = services.flatMap((s) => {
    const result = serviceFile(ctx.program, ir, s, validate, validateResponses, apiVersionOf(ir, options, s), otel, allVersions);
    return result ? [{ service: s, ...result }] : [];
  });
  if (planned.length === 0) return [];
  const sockets = planned.some((p) => p.sockets);
  const apiVersioned = services.some((s) => apiVersionOf(ir, options, s) !== undefined);
  // `big-numbers`: JSON is parsed and written with the codecs file's lossless parseJson/stringifyJson.
  const exact = ir.exactJson === true && ir.codecsFile !== undefined;
  const codecs = (name: string): TsImport => ({ name, from: ir.codecsFile!, typeOnly: false, root: "models" });
  return [
    file(
      RUNTIME,
      ir,
      [
        ...(exact ? [] : [external("json", "express")]),
        external("raw", "express"),
        external("text", "express"),
        external("ErrorRequestHandler", "express", true),
        external("NextFunction", "express", true),
        external("Request", "express", true),
        external("RequestHandler", "express", true),
        external("Response", "express", true),
        external("IncomingHttpHeaders", "node:http", true),
        HTTP_ERROR,
        ...(dialect ? [dialect.base] : []),
        ...(exact ? [codecs("parseJson"), codecs("stringifyJson")] : []),
        ...(otel
          ? [external("context", "@opentelemetry/api"), external("propagation", "@opentelemetry/api"), external("SpanKind", "@opentelemetry/api"), external("SpanStatusCode", "@opentelemetry/api"), external("trace", "@opentelemetry/api"), external("Context", "@opentelemetry/api", true), external("Span", "@opentelemetry/api", true)]
          : []),
      ],
      "ts-express/runtime",
      { apiVersion: apiVersioned, allVersions: apiVersioned && allVersions, partEncode: planned.some((p) => p.partEncode), textTypes: [...new Set(planned.flatMap((p) => p.textTypes))], contentTypes: planned.some((p) => p.contentTypes), exact, otel, xml: ir.xml !== undefined, shared: planned.some((p) => p.shared) },
    ),
    ...(sockets
      ? [
          file(
            WEBSOCKET,
            ir,
            [
              external("WebSocketServer", "ws"),
              external("WebSocket", "ws", true),
              external("STATUS_CODES", "node:http"),
              external("IncomingMessage", "node:http", true),
              external("Server", "node:http", true),
              external("Duplex", "node:stream", true),
              HTTP_ERROR,
              ...(exact ? [codecs("stringifyJson")] : []),
            ],
            "ts-express/websocket",
            { apiVersion: apiVersioned, allVersions: apiVersioned && allVersions, exact },
          ),
        ]
      : []),
    ...planned.map((p) => p.spec),
    ...(options.features.mocks ? mockFiles(ir, dialect, planned, file, options.features["swagger-ui"] && options["openapi-path"] !== undefined) : []),
    ...(options.features["swagger-ui"] ? [docsFile(ir, options, services[0]!, ctx)] : []),
    file(INDEX, ir, [], "ts-express/index", {
      exports: [RUNTIME, ...(sockets ? [WEBSOCKET] : []), ...(options.features["swagger-ui"] ? [DOCS] : []), ...planned.map((p) => names.serviceFile(p.service))].map((f) => relativeSpecifier(INDEX, f, ir.importExtension)),
    }),
  ];
}
