import {
  camel,
  codecImports,
  isJsonContentType,
  kotlinString as str,
  listElement,
  paramDecode,
  paramEncode,
  serializedIn,
  serializerExpr,
  jsonSerializer,
  serializerImports,
  typeName,
  type KtBody,
  type KtOperation,
  type KtParam,
  type KtTypeUse,
} from "@abhigyakrishna/tspgen-kotlin";
import type { ServerOperation } from "./context.js";
import type { KtorServerOptions } from "./options.js";
import type { PathExpansion, RoutedOperation, TailcardParam } from "./paths.js";
import { streamLine } from "./sse.js";
import type { ServerUnit } from "./units.js";

const STATUS: Record<number, string> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "NoContent",
  206: "PartialContent",
  301: "MovedPermanently",
  302: "Found",
  303: "SeeOther",
  304: "NotModified",
  307: "TemporaryRedirect",
  308: "PermanentRedirect",
  400: "BadRequest",
  401: "Unauthorized",
  403: "Forbidden",
  404: "NotFound",
  409: "Conflict",
  500: "InternalServerError",
};

const SOURCES = { path: "pathParam", query: "queryParam", header: "headerParam", cookie: "cookieParam" } as const;

/** `{ <parse> }` turning the wire string into `type`; undefined when the string is used as-is. */
export function converter(type: KtTypeUse): string | undefined {
  const parsed = paramDecode("it", type);
  return parsed === "it" ? undefined : `{ ${parsed} }`;
}

export function convert(expr: string, wire: string, type: KtTypeUse, safe: boolean): string {
  const conv = converter(type);
  return conv ? `${expr}${safe ? "?" : ""}.convertParam(${wire}) ${conv}` : expr;
}

/** Kotlin expression turning a value into its wire string (kotlinx encoding for non-primitives). */
export function encode(expr: string, type: KtTypeUse): string {
  return paramEncode(expr, type);
}

/** Whether a request body is read as XML. */
export function receivesXml(op: KtOperation): boolean {
  return op.body?.type.xml !== undefined;
}

/** XML bodies of an operation: request, success and typed error bodies. */
export function xmlTypes(op: KtOperation): KtTypeUse[] {
  return [
    ...(op.body ? [op.body.type] : []),
    ...responseBodies(op),
    ...op.errors.flatMap((e) => (e.body ? [e.body] : [])),
  ].filter((t) => t.xml);
}

/** A raw bytes response of a declared type other than Ktor's default for byte arrays. */
export function rawBytesType(type: KtTypeUse, contentType: string | undefined): string | undefined {
  return type.text === "ByteArray" &&
    contentType &&
    /^[\w.+-]+\/[\w.+-]+(\s*;.*)?$/.test(contentType) &&
    contentType !== "application/octet-stream"
    ? contentType
    : undefined;
}

/** A JSON request body read with `receiveJson` and an explicit serializer (see `serializerExpr`). */
function jsonBody(body: KtBody): boolean {
  return !body.type.xml && isJsonContentType(body.contentType) && serializerExpr(body.type) !== undefined;
}

/** The request body is read with `receiveJson` and an explicit serializer (see `serializerExpr`). */
export function receivesJson(op: KtOperation): boolean {
  return !(op as Partial<ServerOperation>).upload && op.body !== undefined && jsonBody(op.body);
}

/** Response bodies of an operation's success results: the single result (not a stream) or each variant's. */
function responseBodies(op: KtOperation): KtTypeUse[] {
  const r = op.result;
  if (r.kind === "sealed") return r.decl.variants.flatMap((v) => (v.body ? [v.body] : []));
  return r.stream || r.type.text === "Unit" ? [] : [r.type];
}

/** Some success body is written with `respondJson` and an explicit serializer. */
export function respondsJson(op: KtOperation): boolean {
  return responseBodies(op).some((t) => !t.xml && serializerExpr(t) !== undefined);
}

/** Imports of the explicit serializers an operation's routes use for its request and response bodies. */
export function bodySerializerImports(op: KtOperation): string[] {
  return [
    ...(receivesJson(op) || receivesXml(op)
      ? [...serializerImports(op.body!.type), ...(op.body!.type.xml?.imports ?? [])]
      : []),
    ...responseBodies(op).flatMap((type) => [
      ...serializerImports(type),
      ...(type.xml?.imports ?? []),
      ...(type.multipart?.parts.flatMap((part) => [...codecImports(part.type), ...serializerImports(part.type)]) ?? []),
    ]),
  ];
}

function multipartResponse(status: string, type: KtTypeUse, value: string): string {
  const body = type.multipart!;
  const parts = body.parts.map((part) => {
    const field = `multipart.${part.name}`;
    const name = str(part.wireName);
    const entry = (item: string) => {
      if (part.kind === "file")
        return `MultipartValue(${name}, ${item}.bytes, ${item}.contentType ?: ${str(part.contentTypes[0] ?? "application/octet-stream")}, ${item}.filename ?: ${name})`;
      const text =
        part.kind === "json"
          ? `serverJson.encodeToString(${jsonSerializer(part.type)}, ${item})`
          : paramEncode(item, part.type);
      return `MultipartValue(${name}, (${text}).encodeToByteArray(), ${str(part.kind === "json" ? (part.contentTypes[0] ?? "application/json") : "text/plain; charset=UTF-8")})`;
    };
    return part.multi
      ? `${field}${part.optional ? "?" : ""}.forEach { add(${entry("it")}) }`
      : part.optional
        ? `${field}?.let { add(${entry("it")}) }`
        : `add(${entry(field)})`;
  });
  return `${value}.let { multipart -> call.respondMultipart(${status}, ${str(body.contentType)}, buildList { ${parts.join("; ")} }) }`;
}

function plain(name: string): string {
  return name.replaceAll("`", "");
}

export interface HandlerField {
  name: string;
  type: KtTypeUse;
}

export interface ResourceParam {
  name: string;
  serialName?: string;
  type: string;
  optional: boolean;
}

function requestFields(op: KtOperation): HandlerField[] {
  const upload = (op as Partial<ServerOperation>).upload;
  return [
    ...op.params.map((p) => ({ name: p.name, type: p.type })),
    ...(upload ? upload.fields : op.body ? [{ name: op.body.name, type: op.body.type }] : []),
    ...((op as Partial<ServerOperation>).context ?? []).map((c) => ({ name: c.name, type: c.type })),
  ];
}

function requestName(op: KtOperation): string {
  return `${typeName(plain(op.name))}Request`;
}

/**
 * Classes with a generated serializer (BigDecimal, java.time) that a `routing-style: resources` operation's
 * `@Resource` class needs for its path/query param properties: kotlinx has no native serializer for them, and the
 * resource class (unlike a data class property) carries no per-property `@Serializable(with = ...)` annotation, so
 * the routes file needs `@file:UseSerializers(...)` instead.
 */
export function resourceSerializedClasses(op: KtOperation): string[] {
  return op.params.filter((p) => p.location === "path" || p.location === "query").flatMap((p) => serializedIn(p.type));
}

/** Resources' form decoder cannot run JSON wire serializers or non-exploded lists; decode those routes with the DSL. */
export function needsDslRoute(op: KtOperation): boolean {
  return (
    Boolean((op as Partial<ServerOperation>).webSocket) ||
    Boolean((op as Partial<ServerOperation>).dispatch) ||
    Boolean((op as RoutedOperation).dslRoute) ||
    op.params.some(
      (parameter) =>
        requiresWireCodec(parameter.type) ||
        (parameter.location === "query" && !parameter.explode && listElement(parameter.type) !== undefined),
    )
  );
}

function requiresWireCodec(type: KtTypeUse): boolean {
  return (
    type.encodedParam === true ||
    type.structuredParam === true ||
    type.value !== undefined ||
    (type.underlying !== undefined && requiresWireCodec(type.underlying)) ||
    (type.element !== undefined && requiresWireCodec(type.element))
  );
}

/** The value of a literal Accept or Content-Type header the route itself has checked already. */
function fixedHeader(op: ServerOperation, p: KtParam): string | undefined {
  if (p.location !== "header" || p.optional || p.literals?.length !== 1) return undefined;
  const name = p.wireName.toLowerCase();
  const checked =
    (name === "accept" && Boolean(op.dispatch?.accept)) ||
    (name === "content-type" && (Boolean(op.dispatch?.contentType) || receivesXml(op)));
  return checked ? p.literals[0] : undefined;
}

/** A list or map path parameter read back from its RFC 6570 expansion. */
function expandedPath(p: KtParam, { operator, explode }: PathExpansion, item: KtTypeUse | undefined): string {
  const wire = str(p.wireName);
  const tail = (p as TailcardParam).tailcard;
  const separator = explode && (operator === "." || operator === ";") ? operator : ",";
  const raw = tail
    ? `call.parameters.getAll(${wire})?.takeIf { it.isNotEmpty() }`
    : `call.parameters[${wire}]?.takeIf { it.isNotEmpty() }?.split(${str(separator)})`;
  const steps: string[] = [];
  if (item) {
    if (explode && operator === ";") steps.push(`map { it.removePrefix(${str(`${p.wireName}=`)}) }`);
    const convertItem = convert("it", wire, item, false);
    if (convertItem !== "it") steps.push(`map { ${convertItem} }`);
  } else {
    steps.push(`decodePathMap<${p.type.text.replace(/\?$/, "")}>(${wire}, ${explode})`);
  }
  const value = [raw, ...steps].join("?.");
  return p.optional ? value : `(${value}).required(${wire})`;
}

/** Exposed to templates as `it.h.ktorServer`. */
export const ktorServerHelpers = {
  needsDslRoute,
  status(code: number): string {
    const name = STATUS[code];
    return name ? `HttpStatusCode.${name}` : `HttpStatusCode.fromValue(${code})`;
  },

  /** Checks of the request parameters, without those of headers the route has checked already. */
  paramChecks(op: ServerOperation): string[] {
    return op.params.flatMap((p) => (fixedHeader(op, p) === undefined ? (p.checks ?? []) : []));
  },

  /** Wrapper calls selecting a route among those sharing its path and method, outermost first. */
  selectors(op: ServerOperation): string[] {
    const { accept, contentType } = op.dispatch ?? {};
    return [
      ...(contentType ? [`consumes(${contentType.map(str).join(", ")})`] : []),
      ...(accept ? [`produces(${accept.map(str).join(", ")})`] : []),
    ];
  },

  httpMethod(verb: string): string {
    return `HttpMethod.${verb.charAt(0).toUpperCase()}${verb.slice(1)}`;
  },

  /** Kotlin expression reading and converting a request parameter inside a route handler. */
  paramExpr(p: KtParam, op?: ServerOperation): string {
    const fixed = op && fixedHeader(op, p);
    if (fixed !== undefined) return str(fixed);
    const wire = str(p.wireName);
    const source = `call.${SOURCES[p.location]}(${wire})`;
    const item = p.type.encodedParam ? undefined : listElement(p.type);
    const expansion = p.location === "path" ? (p as TailcardParam).expansion : undefined;
    if (expansion) return expandedPath(p, expansion, item);
    if (item) {
      const mapped = converter(item) ? `.map { ${convert("it", wire, item, false)} }` : "";
      if (p.location === "query" && p.explode) {
        const values = `call.queryParams(${wire})`;
        return p.optional ? `${values}.takeIf { it.isNotEmpty() }${mapped ? `?${mapped}` : ""}` : `${values}${mapped}`;
      }
      const values = `${source}?.split(",")${mapped ? `?${mapped}` : ""}`;
      return p.optional ? values : `(${values}).required(${wire})`;
    }
    if (p.location === "path" && (p as TailcardParam).tailcard) {
      const joined = `call.parameters.getAll(${wire})?.joinToString("/")?.takeIf { it.isNotEmpty() }`;
      return p.optional
        ? convert(joined, wire, p.type, true)
        : convert(`(${joined}).required(${wire})`, wire, p.type, false);
    }
    // An optional path parameter (`{name?}` route) may be absent.
    if (p.location === "path" && p.optional)
      return convert(`call.parameters[${wire}]?.takeIf { it.isNotEmpty() }`, wire, p.type, true);
    if (p.location === "path") return convert(source, wire, p.type, false);
    return p.optional
      ? convert(source, wire, p.type, true)
      : convert(`${source}.required(${wire})`, wire, p.type, false);
  },

  /** Route-handler statements reading the request body: `call.receive…` for JSON, the upload plan's lines otherwise. */
  bodyLines(op: KtOperation): string[] {
    const upload = (op as Partial<ServerOperation>).upload;
    if (upload) return upload.lines;
    return op.body ? [`val ${op.body.name} = ${ktorServerHelpers.bodyExpr(op.body)}`] : [];
  },

  bodyExpr(body: KtBody): string {
    if (body.type.xml) {
      const type = body.type.text.replace(/\?$/, "");
      const serializer = serializerExpr({ ...body.type, text: type, nullable: false });
      return `call.receiveXml${body.optional ? "OrNull" : ""}${serializer ? `(${body.type.xml.expr}, ${serializer})` : `<${type}>(${body.type.xml.expr})`}`;
    }
    if (body.rawStream)
      return `call.${body.rawStream === "bytes" ? "receiveRawBytes" : "receiveRawText"}(${str(body.contentType)})`;
    if (body.jsonLines) return `call.receiveJsonLines(${jsonSerializer(body.jsonLines)})`;
    if (jsonBody(body)) return `call.receiveJson(${serializerExpr(body.type)})`;
    return body.optional
      ? `call.receiveNullable<${body.type.text.replace(/\?$/, "")}>()`
      : `call.receive<${body.type.text}>()`;
  },

  requestFields,
  requestName,

  /**
   * The statement responding with `value` of `type`: through its explicit serializer (`respondJson`) when its JSON
   * form needs one (see `serializerExpr`), else Ktor's content negotiation.
   */
  respond(status: string, type: KtTypeUse, value: string, contentType?: string): string {
    if (type.xml) {
      const explicit = serializerExpr(type);
      return `call.respondXml(${status}, ${str(type.xml.contentType)}, ${type.xml.expr}, ${explicit ? `${explicit}, ` : ""}${value})`;
    }
    const bytes = rawBytesType(type, contentType);
    if (bytes) return `call.respondBytes(${value}, ContentType.parse(${str(bytes)}), ${status})`;
    if (type.multipart) return multipartResponse(status, type, value);
    if (type.file) return `call.respondFile(${status}, ${value})`;
    const serializer = serializerExpr(type);
    return serializer ? `call.respondJson(${status}, ${serializer}, ${value})` : `call.respond(${status}, ${value})`;
  },

  /** The route statement streaming a server-sent event operation's flow (`variant`: a result variant's body). */
  streamLine(op: ServerOperation, call: string, variant = false): string {
    return streamLine(op.sse ?? "text-writer", call, !variant && op.sseEvents === true);
  },

  handlerParams(op: KtOperation, options: KtorServerOptions): string {
    const params = options.features["call-access"] ? ["call: ApplicationCall"] : [];
    const fields = requestFields(op);
    if (options["handler-shape"] === "request-object") {
      if (fields.length > 0) params.push(`request: ${requestName(op)}`);
    } else {
      params.push(...fields.map((f) => `${f.name}: ${f.type.text}`));
    }
    return params.join(", ");
  },

  callExpr(op: KtOperation, unit: ServerUnit, options: KtorServerOptions): string {
    const args = options.features["call-access"] ? ["call"] : [];
    const fields = requestFields(op);
    if (options["handler-shape"] === "request-object") {
      if (fields.length > 0) {
        args.push(`${unit.serviceName}.${requestName(op)}(${fields.map((f) => `${f.name} = ${f.name}`).join(", ")})`);
      }
    } else {
      args.push(...fields.map((f) => f.name));
    }
    const call = `service.${op.name}(${args.join(", ")})`;
    const wrap = (op as Partial<ServerOperation>).upload?.wrapCall;
    return wrap ? wrap(call) : call;
  },

  headerWrite(h: KtParam): string {
    const wire = str(h.wireName);
    return h.optional
      ? `result.${h.name}?.let { call.response.header(${wire}, ${encode("it", h.type)}) }`
      : `call.response.header(${wire}, ${encode(`result.${h.name}`, h.type)})`;
  },

  resourceName(op: KtOperation): string {
    return `${typeName(plain(op.name))}Resource`;
  },

  resourceParams(op: KtOperation): ResourceParam[] {
    return op.params
      .filter((p) => p.location === "path" || p.location === "query")
      .map((p) => ({
        name: p.name,
        ...(plain(p.name) !== p.wireName ? { serialName: p.wireName } : {}),
        type: p.type.text,
        optional: p.optional,
      }));
  },

  paramName(unit: ServerUnit): string {
    return camel(unit.serviceName);
  },
};
