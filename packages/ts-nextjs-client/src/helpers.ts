import { isDefaultStatus, isFixedStatus, statusRank, type StatusCodes } from "@abhigyakrishna/tspgen-core";
import {
  propertyKey,
  type TsGroup,
  type TsHeader,
  type TsOperation,
  type TsParam,
  type TsPart,
  type TsRead,
  type TsResultVariant,
  type TsStream,
  type TsTypeUse,
} from "@abhigyakrishna/tspgen-typescript";
import { memberType } from "./auth.js";
import { names } from "./names.js";
import { conditionsFor, isSse, patchOf, type ClientParam } from "./prepare.js";

export interface Field {
  key: string;
  type: TsTypeUse;
  optional: boolean;
  docs?: string;
  deprecated?: string;
}

const str = (value: string) => JSON.stringify(value);

function key(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : str(name);
}

function fields(op: TsOperation): Field[] {
  return [
    ...op.params.map((p) => ({
      key: p.name,
      type: p.type,
      optional: p.optional,
      ...(p.docs ? { docs: p.docs } : {}),
      ...(p.deprecated ? { deprecated: p.deprecated } : {}),
    })),
    ...(op.body
      ? [
          {
            key: op.body.name,
            type: op.body.type,
            optional: op.body.optional,
            ...(op.body.docs ? { docs: op.body.docs } : {}),
            ...(op.body.deprecated ? { deprecated: op.body.deprecated } : {}),
          },
        ]
      : []),
  ];
}

function isQuery(op: TsOperation): boolean {
  return op.verb === "get" || op.verb === "head";
}

/** No body or a JSON one; uploads (even a file body declared `application/json`), raw binary and JSON Lines bodies are not. */
function isJson(op: TsOperation): boolean {
  return (
    !op.body ||
    (!isUpload(op) &&
      !op.body.binary &&
      !op.body.jsonLines &&
      !op.body.rawStream &&
      (op.body.xml !== undefined || op.body.contentType.toLowerCase().includes("json")))
  );
}

/** The chunks of a raw custom stream (bytes, or text in the response/declared charset). */
function rawStreamExpr(stream: TsStream, res = "res"): string {
  return stream.protocol === "bytes"
    ? `streamBytes(${res}.body)`
    : `streamText(${res}, ${str(stream.contentType ?? "text/plain")})`;
}

/** A JSON Lines response stream. */
function isJsonLines(op: TsOperation): boolean {
  return op.result.kind === "single" && op.result.stream?.protocol === "jsonl";
}

/** A success body read as bytes, a file or multipart parts (not serializable across a Server Action). */
function readsRaw(op: TsOperation): boolean {
  return op.result.kind === "single"
    ? op.result.read !== undefined
    : op.result.decl.variants.some((v) => v.read !== undefined);
}

/** A server-sent event stream: the method is an async generator of its events. */
function isStream(op: TsOperation): boolean {
  return op.result.kind === "single" && op.result.stream !== undefined;
}

/** Operations React Query hooks and Server Actions cover: JSON, not uploads nor streams (also inside result variants). */
function isHookable(op: TsOperation): boolean {
  return (
    !op.webSocket &&
    isJson(op) &&
    !isStream(op) &&
    !(op.result.kind === "union" && op.result.decl.variants.some((v) => v.stream))
  );
}

/** A lazily read stream of a result variant (not awaited: the caller iterates it). */
function streamExpr(stream: TsStream, zod: boolean): string {
  if (stream.protocol === "bytes" || stream.protocol === "text") return rawStreamExpr(stream);
  const codec = stream.type.codec ? ", true" : "";
  if (stream.protocol === "jsonl")
    return `streamJsonLines<${stream.type.text}>(this.config, res${zod ? `, ${stream.type.schema}${codec}` : ""})`;
  const events = stream.events
    ? `[${stream.events
        .map((e) => {
          const parts = [`event: ${str(e.event)}`, `data: ${str(e.data)}`];
          if (e.literal !== undefined) parts.push(`literal: ${str(e.literal)}`, `value: ${JSON.stringify(e.value)}`);
          if (e.terminal) parts.push("terminal: true");
          return `{ ${parts.join(", ")} }`;
        })
        .join(", ")}]`
    : "undefined";
  return `streamEvents<${stream.type.text}>(this.config, res, ${events}${zod && stream.events ? `, ${stream.type.schema}${codec}` : ""})`;
}

/**
 * Static event descriptors of a typed stream: `[{ event, data, literal?, value?, terminal? }, …]` (the runtime picks
 * the event by name, literal data first); undefined for an untyped stream.
 */
function eventsExpr(op: TsOperation): string {
  const events = op.result.kind === "single" ? op.result.stream?.events : undefined;
  if (!events) return "undefined";
  const items = events.map((e) => {
    const parts = [`event: ${str(e.event)}`, `data: ${str(e.data)}`];
    if (e.literal !== undefined) parts.push(`literal: ${str(e.literal)}`, `value: ${JSON.stringify(e.value)}`);
    if (e.terminal) parts.push("terminal: true");
    return `{ ${parts.join(", ")} }`;
  });
  return `[${items.join(", ")}]`;
}

/** Multipart and file bodies: sent by the request runtime as FormData / a Blob. */
function isUpload(op: TsOperation): boolean {
  return op.body?.kind === "multipart" || op.body?.kind === "file";
}

/**
 * Static multipart descriptor: `[{ name, key?, kind, multi, contentType? }, …]`; key only when it differs from the
 * part name; contentType for file parts that declare one (the first, bar `*\/*`) and for JSON parts declaring a JSON
 * media type other than application/json (the first).
 */
function partsExpr(parts: readonly TsPart[], convert?: "encode" | "decode"): string {
  const items = parts.map((p) => {
    const contentType = partContentType(p);
    const keyField = p.key !== p.name ? `key: ${str(p.key)}, ` : "";
    return `{ name: ${str(p.name)}, ${keyField}kind: ${str(p.kind)}, multi: ${p.multi}${contentType ? `, contentType: ${str(contentType)}` : ""}${convertPart(p, convert)} }`;
  });
  return `[${items.join(", ")}]`;
}

/** Whether the schema of a part converts its value: JSON parts with codecs, text parts with dates. */
export function partConverts(p: TsPart, convert: "encode" | "decode"): boolean {
  if (p.kind === "json") return p.type.codec === true;
  return p.kind === "text" && (convert === "encode" ? p.type.dateWire !== undefined : p.type.date === true);
}

function convertPart(p: TsPart, convert: "encode" | "decode" | undefined): string {
  if (!convert || !partConverts(p, convert)) return "";
  if (convert === "encode") return `, encode: (value) => z.encode(${p.type.schema}, value as ${p.type.text})`;
  return `, decode: (value) => ${p.type.schema}.parse(${p.kind === "text" && p.type.dateWire === "unixTimestamp" ? "Number(value)" : "value"})`;
}

function partContentType(part: TsPart): string | undefined {
  if (part.kind === "file") return part.contentTypes.find((t) => t !== "*/*");
  if (part.kind !== "json") return undefined;
  const json = part.contentTypes.find((t) => /[/+]json(;|$)/.test(t));
  return json === "application/json" ? undefined : json;
}

/** The reader of a raw (bytes, file, multipart) body; undefined for JSON/text bodies. */
function readExpr(
  read: TsRead | undefined,
  parts: readonly TsPart[] | undefined,
  type?: TsTypeUse,
  zod = false,
): string | undefined {
  switch (read) {
    case "text": {
      const kind = type?.date
        ? type.dateWire === "unixTimestamp"
          ? "unixDate"
          : "date"
        : type?.text === "number" || /^-?\d/.test(type?.text ?? "")
          ? "number"
          : type?.text === "boolean" || type?.text === "true" || type?.text === "false"
            ? "boolean"
            : "string";
      if (type?.big === "bigint") return `readText(res, "string").then(BigInt)`;
      return `readText(res, ${str(kind)})`;
    }
    case "bytes":
      return "readBytes(res)";
    case "file":
      return "readFile(res)";
    case "multipart":
      return `readMultipart(res, ${partsExpr(parts ?? [], zod ? "decode" : undefined)})`;
    case undefined:
    default:
      return undefined;
  }
}

/** A parameter value as sent: delimited arrays joined, dates in their declared wire form. */
function paramValue(p: TsParam, ref: string): string {
  const { fill, ...filled } = p as ClientParam;
  if (fill) {
    const now = "new globalThis.Date()";
    const time = p.type.date
      ? now
      : p.type.text === "number"
        ? `Math.floor(${now}.getTime() / 1000)`
        : p.type.schema.includes("iso.datetime")
          ? `${now}.toISOString()`
          : `${now}.toUTCString()`;
    return paramValue(
      { ...filled, optional: false },
      `(${ref} ?? ${fill === "id" ? "repeatabilityRequestId()" : time})`,
    );
  }
  const date = (v: string) =>
    p.type.dateWire === "rfc7231"
      ? `${v}.toUTCString()`
      : p.type.dateWire === "unixTimestamp"
        ? `Math.floor(${v}.getTime() / 1000)`
        : v;
  if (p.json)
    return p.optional || p.type.text.endsWith(" | null")
      ? `${ref} == null ? ${ref} : JSON.stringify(${ref})`
      : `JSON.stringify(${ref})`;
  if (p.delimiter !== undefined) {
    const item =
      p.type.date || p.type.text.startsWith("globalThis.Date")
        ? "(item) => (item instanceof Date ? item.toISOString() : String(item))"
        : "String";
    const joined = `${ref}.map(${item}).join(${str(p.delimiter)})`;
    return p.optional || p.type.text.endsWith(" | null") ? `${ref} == null ? ${ref} : ${joined}` : joined;
  }
  if (p.type.dateWire) return p.optional ? `${ref} === undefined ? undefined : ${date(ref)}` : date(ref);
  return ref;
}

function parseExpr(type: TsTypeUse, zod: boolean, xml?: string): string {
  if (xml !== undefined)
    return `parseXml<${type.text}>(this.config, res, ${str(xml)}${zod ? `, ${type.schema}${type.codec ? ", true" : ""}` : ""})`;
  return zod
    ? `parse(this.config, res, ${type.schema}${type.codec ? ", true" : ""})`
    : `parse<${type.text}>(this.config, res)`;
}

function headerExpr(h: TsHeader): string {
  const wire = str(h.wireName);
  if (h.type.big) {
    const convert = h.type.big === "bigint" ? "BigInt" : "";
    if (h.optional) return `optionalHeader(res, ${wire}${convert ? `, ${convert}` : ""})`;
    return convert ? `${convert}(requireHeader(res, ${wire}))` : `requireHeader(res, ${wire})`;
  }
  const map =
    h.type.text === "number"
      ? "Number"
      : h.type.text === "boolean"
        ? `(value) => value === "true"`
        : h.type.date
          ? h.type.dateWire === "unixTimestamp"
            ? "(value) => new Date(Number(value) * 1000)"
            : "(value) => new Date(value)"
          : "";
  if (h.optional) return `optionalHeader(res, ${wire}${map ? `, ${map}` : ""})`;
  const raw = `requireHeader(res, ${wire})`;
  if (h.type.text === "number") return `Number(${raw})`;
  if (h.type.text === "boolean") return `${raw} === "true"`;
  if (h.type.date) return h.type.dateWire === "unixTimestamp" ? `new Date(Number(${raw}) * 1000)` : `new Date(${raw})`;
  return raw;
}

/** Whether an operation's params schema decodes (a `Date` field): Server Actions then check by encoding. */
function paramsCodec(op: TsOperation): boolean {
  return fields(op).some((f) => f.type.codec === true);
}

function statusCondition(codes: StatusCodes): string {
  if (isDefaultStatus(codes)) return "res.ok";
  if (isFixedStatus(codes)) return `res.status === ${codes}`;
  return `res.status >= ${codes.start} && res.status <= ${codes.end}`;
}

function variantExpr(v: TsResultVariant, zod: boolean): string {
  const parts = [`status: ${v.status ?? "res.status"}`];
  if (v.stream) parts.push(`body: ${streamExpr(v.stream, zod)}`);
  else if (v.body) parts.push(`body: await ${readExpr(v.read, v.parts, v.body, zod) ?? parseExpr(v.body, zod, v.xml)}`);
  // Optional headers are spread only when present so the object fits `name?: T` under exactOptionalPropertyTypes.
  const header = (h: TsHeader) =>
    h.optional ? `...optionalEntry(${str(h.name)}, ${headerExpr(h)})` : `${key(h.name)}: ${headerExpr(h)}`;
  if (v.headers.length > 0) parts.push(`headers: { ${v.headers.map(header).join(", ")} }`);
  return `{ ${parts.join(", ")} }`;
}

function errorKey(codes: StatusCodes): string {
  if (isDefaultStatus(codes)) return "default";
  return isFixedStatus(codes) ? String(codes) : str(`${Math.floor(codes.start / 100)}XX`);
}

/** Flat style: `{ kind?: Kind; limit?: number }`, the type of a method's query object (and of `<Op>Vars.query`). */
export function queryObjectType(query: readonly TsParam[]): string {
  return `{ ${query.map((p) => `${propertyKey(p.wireName)}${p.optional ? "?" : ""}: ${p.type.text}`).join("; ")} }`;
}

/** Exposed to templates as `it.h.nextjs`. */
export const nextjsHelpers = {
  names,
  fields,
  isQuery,
  isJson,
  isUpload,
  isStream,
  isSse,
  isJsonLines,
  readsRaw,
  readExpr,
  rawStreamExpr,
  headerExpr,
  statusCondition,
  streamExpr,
  paramValue,
  isHookable,
  eventsExpr,
  partsExpr,
  key,
  memberType,
  paramsCodec,

  hasParams(op: TsOperation): boolean {
    return fields(op).length > 0;
  },

  /** Params are optional when every field is optional. */
  paramsDecl(g: TsGroup, op: TsOperation): string {
    const f = fields(op);
    if (f.length === 0) return "";
    return f.every((x) => x.optional) ? `params: ${names.params(g, op)} = {}` : `params: ${names.params(g, op)}`;
  },

  /** A WebSocket method's parameters: its params object, then `WebSocketOptions`. */
  wsSignature(g: TsGroup, op: TsOperation): string {
    const params = nextjsHelpers.paramsDecl(g, op);
    return params ? `${params}, options?: WebSocketOptions` : "options?: WebSocketOptions";
  },

  signature(g: TsGroup, op: TsOperation): string {
    const params = nextjsHelpers.paramsDecl(g, op);
    return params ? `${params}, options?: RequestOptions` : "options?: RequestOptions";
  },

  /**
   * The request path as a template literal (or string literal), expanding the URI template's path expressions
   * (RFC 6570 simple, `+` reserved, `/` segments, `.` labels, `;` parameters): an absent optional parameter expands to
   * nothing, query expressions (`{?…}`, `{&…}`) are left to the query. `ref(p)` is the expression reading parameter p.
   */
  pathTemplate(op: TsOperation, ref: (p: TsParam) => string): string {
    const { text, dynamic } = nextjsHelpers.pathParts(op, ref);
    return dynamic ? `\`${text}\`` : str(op.path);
  },

  /** The inside of `pathTemplate`'s template literal, and whether it reads any parameter. */
  pathParts(op: TsOperation, ref: (p: TsParam) => string): { text: string; dynamic: boolean } {
    const template = (op.uriTemplate ?? op.path).replaceAll(/\{[?&][^}]*\}/g, "");
    let dynamic = false;
    const escape = (text: string, followedByBrace = false) => {
      const escaped = text.replaceAll(/[`\\]|\$\{/g, (m) => `\\${m}`);
      return followedByBrace && escaped.endsWith("$") ? `${escaped.slice(0, -1)}\\$` : escaped;
    };
    const out = template.replaceAll(
      /\{([+#./;]?)([^}]+)\}|([^{]+)/g,
      (match, operator: string | undefined, vars: string | undefined, literal: string | undefined, offset: number) => {
        if (literal !== undefined) return escape(literal, template[offset + match.length] === "{");
        const pieces = vars!.split(",").map((v) => v.replace(/[*]$|:\d+$/, ""));
        return pieces
          .map((wire, i) => {
            const p = op.params.find((x) => x.location === "path" && x.wireName === wire);
            if (!p) return escape(match, template[offset + match.length] === "{");
            dynamic = true;
            const value = paramValue(p, ref(p));
            const text = p.type.date && !p.type.dateWire ? `${ref(p)}.toISOString()` : `String(${value})`;
            const encoded = operator === "+" || operator === "#" ? `encodeURI(${text})` : `encodeURIComponent(${text})`;
            const first = i === 0;
            const prefix =
              operator === "/"
                ? "/"
                : operator === "."
                  ? "."
                  : operator === ";"
                    ? `;${wire}=`
                    : operator === "#"
                      ? first
                        ? "#"
                        : ","
                      : first
                        ? ""
                        : ",";
            const piece = prefix ? `${JSON.stringify(prefix)} + ${encoded}` : encoded;
            return p.optional ? `\${${ref(p)} === undefined ? "" : ${piece}}` : `\${${piece}}`;
          })
          .join("");
      },
    );
    return { text: out, dynamic };
  },

  pathExpr(op: TsOperation): string {
    if (op.uriTemplate || op.params.some((p) => p.location === "path" && p.optional))
      return nextjsHelpers.pathTemplate(op, (p) => `params.${p.name}`);
    let dynamic = false;
    const escape = (text: string, followedByBrace = false) => {
      const escaped = text.replaceAll(/[`\\]|\$\{/g, (m) => `\\${m}`);
      return followedByBrace && escaped.endsWith("$") ? `${escaped.slice(0, -1)}\\$` : escaped;
    };
    const path = op.path.replaceAll(
      /\{([^}]+)\}|([^{]+)/g,
      (match, wire: string | undefined, literal: string | undefined, offset: number) => {
        if (literal !== undefined) return escape(literal, op.path[offset + match.length] === "{");
        const param = op.params.find((p) => p.location === "path" && p.wireName === wire);
        if (!param) return escape(match, op.path[offset + match.length] === "{");
        dynamic = true;
        const value =
          param.type.date && !param.type.dateWire
            ? `params.${param.name}.toISOString()`
            : `String(${paramValue(param, `params.${param.name}`)})`;
        return `\${encodeURIComponent(${value})}`;
      },
    );
    return dynamic ? `\`${path}\`` : str(op.path);
  },

  /** Extra `RequestSpec` properties (query, headers, cookies, body, auth descriptor) as `key: value,` lines. */
  specLines(op: TsOperation, auth?: string, apiVersion?: string, encode = false, zod = encode): string[] {
    const lines: string[] = [];
    const query = op.params.filter((p) => p.location === "query");
    if (query.length > 0) {
      lines.push(
        `query: [${query.map((p) => `[${str(p.wireName)}, ${paramValue(p, `params.${p.name}`)}, ${p.explode && p.delimiter === undefined}]`).join(", ")}],`,
      );
    }
    for (const [location, prop] of [
      ["header", "headers"],
      ["cookie", "cookies"],
    ] as const) {
      const list = op.params.filter((p) => p.location === location);
      if (list.length > 0)
        lines.push(
          `${prop}: { ${list.map((p) => `${key(p.wireName)}: ${paramValue(p, `params.${p.name}`)}`).join(", ")} },`,
        );
    }
    const body = op.body;
    if (body?.kind === "multipart") {
      lines.push(
        `body: params.${body.name},`,
        `multipart: ${partsExpr(body.parts ?? [], encode ? "encode" : undefined)},`,
      );
    } else if (body?.kind === "file") {
      const [declared] = body.file?.contentTypes ?? [];
      lines.push(`body: params.${body.name},`, "file: true,", ...(declared ? [`contentType: ${str(declared)},`] : []));
    } else if (body?.binary) {
      lines.push(`body: params.${body.name},`, "binary: true,", `contentType: ${str(body.contentType)},`);
    } else if (body?.rawStream) {
      lines.push(
        `body: params.${body.name},`,
        `rawStream: ${str(body.rawStream)},`,
        `contentType: ${str(body.contentType)},`,
      );
    } else if (body?.jsonLines) {
      lines.push(
        `body: params.${body.name},`,
        "jsonLines: true,",
        ...(encode && body.jsonLines.codec
          ? [`encodeItem: (item) => z.encode(${body.jsonLines.schema}, item as ${body.jsonLines.text}),`]
          : []),
        `contentType: ${str(body.contentType)},`,
      );
    } else if (body?.xml !== undefined) {
      const ref = `params.${body.name}`;
      const xml = `encodeXml(${str(body.xml)}, ${zod && body.type.codec ? `z.encode(${body.type.schema}, ${ref})` : ref})`;
      lines.push(
        `body: ${body.optional ? `${ref} === undefined ? undefined : ${xml}` : xml},`,
        `contentType: ${str(body.contentType)},`,
      );
    } else if (body) {
      // A codec body is encoded first, so exact numbers and dates go out in their declared form.
      const ref = `params.${body.name}`;
      const encoded = `z.encode(${body.type.schema}, ${ref})`;
      const patch = patchOf(op);
      const patched = `patchBody(${patch?.schema}, ${ref})`;
      const value =
        encode && patch?.codec
          ? body.optional
            ? `${ref} === undefined ? undefined : ${patched}`
            : patched
          : encode && body.type.codec
            ? body.optional
              ? `${ref} === undefined ? undefined : ${encoded}`
              : encoded
            : ref;
      lines.push(`body: ${value},`, `contentType: ${str(body.contentType)},`);
    }
    const conditions = conditionsFor(op);
    if (conditions.length > 0) lines.push(`conditions: ${JSON.stringify(conditions)},`);
    if (auth) lines.push(`auth: ${auth},`);
    if (apiVersion !== undefined) lines.push(`apiVersion: ${str(apiVersion)},`);
    const raw =
      op.result.kind === "single" && (op.result.stream?.protocol === "bytes" || op.result.stream?.protocol === "text");
    if (raw)
      lines.push(
        `accept: ${str(op.result.kind === "single" && op.result.contentType ? op.result.contentType : "*/*")},`,
      );
    else if (isJsonLines(op))
      lines.push(
        `accept: ${str(op.result.kind === "single" && op.result.contentType ? op.result.contentType : "application/jsonl")},`,
      );
    else if (isStream(op)) lines.push(`accept: "text/event-stream",`);
    else if (op.result.kind === "union" && op.result.decl.variants.some((v) => v.stream)) {
      // Every media type a variant returns, streams first.
      const types = [
        ...new Set(
          op.result.decl.variants
            .flatMap((v) => (v.contentType ? [v.contentType] : []))
            .toSorted(
              (a, b) => Number(!/event-stream|jsonl|ndjson/.test(a)) - Number(!/event-stream|jsonl|ndjson/.test(b)),
            ),
        ),
      ];
      lines.push(`accept: ${str(types.join(", "))},`);
    } else if (op.accept !== undefined) lines.push(`accept: ${str(op.accept)},`);
    return lines;
  },

  successLines(op: TsOperation, zod: boolean): string[] {
    const r = op.result;
    if (r.kind === "single" && r.headBoolean)
      return ["if (res.ok) return true;", "if (res.status === 404) return false;"];
    if (r.kind === "single" && (r.stream?.protocol === "bytes" || r.stream?.protocol === "text")) {
      return [`if (res.ok) return yield* ${rawStreamExpr(r.stream)};`];
    }
    if (r.kind === "single" && r.stream?.protocol === "jsonl") {
      const schema = zod ? `, ${r.stream.type.schema}${r.stream.type.codec ? ", true" : ""}` : "";
      return [`if (res.ok) return yield* streamJsonLines(this.config, res${schema});`];
    }
    if (r.kind === "single" && r.stream) {
      const schema = zod && r.stream.events ? `, ${r.stream.type.schema}${r.stream.type.codec ? ", true" : ""}` : "";
      return [`if (res.ok) return yield* streamEvents(this.config, res, ${eventsExpr(op)}${schema});`];
    }
    if (r.kind === "single") {
      const read = readExpr(r.read, r.parts, r.type, zod);
      return [
        r.type.text === "void" ? "if (res.ok) return;" : `if (res.ok) return ${read ?? parseExpr(r.type, zod, r.xml)};`,
      ];
    }
    // Variants sharing a status are told apart by their media type (the last one is the fallback).
    return r.decl.variants.map((v, i, all) => {
      const status = statusCondition(v.statusCodes);
      const later = all.slice(i + 1).some((w) => statusCondition(w.statusCodes) === status);
      const media =
        later && v.contentType
          ? ` && (res.headers.get("content-type") ?? "").toLowerCase().startsWith(${str(v.contentType.toLowerCase())})`
          : "";
      return `if (${status}${media}) return ${variantExpr(v, zod)};`;
    });
  },

  /** Arguments after the request spec of `sseStream(this.config, spec, …)`: options, event specs, error factory, schema. */
  sseArgs(op: TsOperation, zod: boolean, options: string): string[] {
    const r = op.result;
    if (r.kind !== "single" || !r.stream) return [];
    const factories = nextjsHelpers.errorFactories(op);
    const fail =
      factories.length === 0 ? "(res) => toError(res, {})" : `(res) => toError(res, { ${factories.join(", ")} })`;
    const args = [options, eventsExpr(op), fail];
    if (zod && r.stream.events) args.push(r.stream.type.schema, ...(r.stream.type.codec ? ["true"] : []));
    return args;
  },

  /** Third argument of request(): per-call options over @meta defaults. */
  optionsExpr(extras: { next?: Record<string, unknown> } | undefined): string {
    return extras?.next ? `{ next: ${JSON.stringify(extras.next)}, ...options }` : "options";
  },

  errorFactories(op: TsOperation): string[] {
    return op.errors
      .toSorted((a, b) => statusRank(a.statusCodes) - statusRank(b.statusCodes))
      .map((e) => {
        const errKey = errorKey(e.statusCodes);
        if (!e.body) return `${errKey}: (status, body) => new HttpError(status, body)`;
        const body = e.xml === undefined ? "body" : `xmlErrorBody(${str(e.xml)}, body)`;
        if (!e.body.codec)
          return `${errKey}: (status, body) => new ${e.errorClass.text}(status, ${body} as ${e.body.text})`;
        // An unexpected (non-matching) error body must not throw; fall back to the typed error with the raw body.
        return `${errKey}: (status, body) => { const r = ${e.body.schema}.safeParse(${body}); return new ${e.errorClass.text}(status, r.success ? r.data : (body as ${e.body.text})); }`;
      });
  },
};
