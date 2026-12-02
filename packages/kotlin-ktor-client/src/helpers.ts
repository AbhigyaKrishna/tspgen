import { declaresApiVersionParam, isDefaultStatus, isFixedStatus, pathTemplateSegments, statusRank, type PathPiece, type StatusCodes } from "@abhigyakrishna/tspgen-core";
import {
  camel,
  codecImports,
  isJsonContentType,
  kotlinString as str,
  listElement,
  paramDecode,
  paramEncode,
  serializerExpr,
  serializerImports,
  jsonSerializer,
  type KtBody,
  type KtGroup,
  type KtOperation,
  type KtParam,
  type KtPart,
  type KtResultVariant,
  type KtTypeUse,
} from "@abhigyakrishna/tspgen-kotlin";
import { emitLines, isSse, preludeLines, rawReader, responseFlow, scopedStream, streamConsumer, streamOf } from "./sse.js";

const BRACKET_QUERY_NAME = /^[^\[\]]+(?:\[[^\[\]]*\])+$/;

/** Brackets denote nested query fields for decoders such as serde_qs. */
export function hasBracketQuery(op: KtOperation): boolean {
  return op.params.some((param) => param.location === "query" && BRACKET_QUERY_NAME.test(param.wireName));
}

function appendQuery(name: string, value: string): string {
  if (!BRACKET_QUERY_NAME.test(name)) return `parameters.append(${str(name)}, ${value})`;
  const key = encodeURIComponent(name).replaceAll("%5B", "[").replaceAll("%5D", "]");
  return `encodedParameters.append(${str(key)}, ${value}.encodeURLParameter())`;
}

/** The API version a client sends: where, and the Kotlin expression of its (nullable) value. */
export interface ApiVersionSend {
  in: "header" | "query";
  name: string;
  expr: string;
}

/** Whether a request of `op` carries the API version: not when the operation declares that parameter itself. */
export function sendsApiVersion(op: KtOperation, version: ApiVersionSend | undefined): version is ApiVersionSend {
  return version !== undefined && !declaresApiVersionParam(op.params, version);
}

const METHODS = { get: "Get", put: "Put", post: "Post", patch: "Patch", delete: "Delete", head: "Head" } as const;

/** Kotlin expression turning a value into its wire string. */
function encode(expr: string, type: KtTypeUse): string {
  return paramEncode(expr, type);
}

/** Kotlin expression parsing a wire string. */
export function decode(expr: string, type: KtTypeUse): string {
  return paramDecode(expr, type);
}

function isProblemContentType(contentType?: string): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "application/problem+json";
}

function httpExpr(op?: KtOperation, group?: KtGroup): string {
  if (op && group && (op.params.some((p) => p.name.replaceAll("`", "") === "http") || op.body?.name.replaceAll("`", "") === "http")) {
    return `this@${group.name}Client.http`;
  }
  return "http";
}

/**
 * Kotlin expression reading the response body as `type`: through its explicit serializer and the API client's Json when
 * its JSON form needs one (see `serializerExpr`), else `response.body()` (content negotiation).
 */
function bodyRead(type: KtTypeUse, bounded = false, httpRef = "http"): string {
  if (type.multipart) return multipartRead(type, httpRef);
  if (type.file) {
    const filename = "response.headers[io.ktor.http.HttpHeaders.ContentDisposition]?.let { io.ktor.http.ContentDisposition.parse(it).parameter(io.ktor.http.ContentDisposition.Parameters.FileName) }";
    const contentType = "response.headers[io.ktor.http.HttpHeaders.ContentType]";
    const bytes = bounded ? "response.apiBodyBytes()" : "response.body<ByteArray>()";
    return `${type.text.replace(/\?$/, "")}(filename = ${filename}, contentType = ${contentType}, bytes = ${bytes})`;
  }
  const serializer = serializerExpr(type);
  return serializer ? `${httpRef}.apiJson.decodeFromString(${serializer}, ${bounded ? "response.apiBodyText()" : "response.bodyAsText()"})` : bounded ? `${httpRef}.readApiBody<${type.text}>(response)` : "response.body()";
}

function multipartRead(type: KtTypeUse, httpRef = "http"): string {
  const body = type.multipart!;
  const fields = body.parts.map((part) => {
    const decode = (item: string) => {
      if (part.kind === "file") return `${part.type.text}(filename = ${item}.filename, contentType = ${item}.contentType, bytes = ${item}.bytes)`;
      const text = `${item}.bytes.decodeToString()`;
      return part.kind === "json" ? `${httpRef}.apiJson.decodeFromString(${jsonSerializer(part.type)}, ${text})` : paramDecode(text, part.type);
    };
    const values = `parts[${str(part.wireName)}].orEmpty()`;
    const expression = part.multi ? `${values}${part.optional ? ".takeIf { it.isNotEmpty() }?" : ""}.map { ${decode("it")} }`
      : part.optional ? `${values}.singleOrNull()?.let { ${decode("it")} }`
      : `${values}.single().let { ${decode("it")} }`;
    return `${part.name} = ${expression}`;
  });
  const singleNames = body.parts.filter((part) => !part.multi).map((part) => str(part.wireName)).join(", ");
  return `${httpRef}.readMultipart(response, listOf(${body.parts.map((part) => str(part.wireName)).join(", ")}), setOf(${singleNames})) { parts -> ${type.text}(${fields.join(", ")}) }`;
}

/** A single JSON request body whose JSON form needs an explicit serializer (see `serializerExpr`). */
function jsonBody(body: KtBody): boolean {
  return (
    body.kind !== "multipart" && body.kind !== "file" && isJsonContentType(body.contentType) && serializerExpr(body.type) !== undefined
  );
}

/** Bodies of an operation written or read with an explicit serializer: request, success and typed error bodies, JSON parts. */
function serializedTypes(op: KtOperation): KtTypeUse[] {
  const r = op.result;
  const success = r.kind === "sealed" ? r.decl.variants.flatMap((v) => (v.body ? [v.body] : [])) : r.stream || r.type.text === "Unit" ? [] : [r.type];
  const request =
    op.body?.kind === "multipart"
      ? (op.body.parts ?? []).filter((p) => p.kind === "json").map((p) => p.type)
      : op.body?.kind === "file" || !op.body || !isJsonContentType(op.body.contentType)
        ? []
        : [op.body.type];
  const errors = op.errors.flatMap((e) => (e.body ? [e.body] : []));
  return [...request, ...success, ...errors].flatMap((type) => type.multipart ? type.multipart.parts.map((part) => part.type) : [type])
    .filter((t) => serializerExpr(t) !== undefined);
}

/** Whether an operation writes or reads a body through an explicit serializer (it then needs the API client's Json). */
export function usesSerializers(op: KtOperation): boolean {
  return serializedTypes(op).length > 0;
}

/** Imports of the explicit serializers an operation's client method uses, and of the calls around them. */
export function serializerCallImports(op: KtOperation): string[] {
  const types = serializedTypes(op);
  if (types.length === 0) return [];
  const read = [
    ...(op.result.kind === "sealed" ? op.result.decl.variants.flatMap((v) => (v.body ? [v.body] : [])) : [op.result.type]),
    ...op.errors.flatMap((e) => (e.body ? [e.body] : [])),
  ];
  return [
    ...types.flatMap(serializerImports),
    ...(read.some((t) => serializerExpr(t)) ? ["io.ktor.client.statement.bodyAsText"] : []),
    ...(op.body && jsonBody(op.body) ? ["io.ktor.http.content.TextContent"] : []),
  ];
}

export function multipartResponseImports(op: KtOperation): string[] {
  const parts = op.responses.flatMap((response) => response.body?.multipart?.parts ?? []);
  if (!parts.length) return [];
  return ["kotlinx.serialization.builtins.serializer", "kotlinx.serialization.builtins.nullable",
    "kotlinx.serialization.builtins.ListSerializer", "kotlinx.serialization.builtins.MapSerializer",
    ...parts.flatMap((part) => [...codecImports(part.type), ...serializerImports(part.type)]),
  ];
}

function statusMatch(codes: StatusCodes): string {
  if (isDefaultStatus(codes)) return "else";
  return isFixedStatus(codes) ? String(codes) : `in ${codes.start}..${codes.end}`;
}

function statusCondition(match: string): string {
  if (match === "else") return "true";
  return match.startsWith("in ") ? `response.status.value ${match}` : `response.status.value == ${match}`;
}

function headerExpr(h: KtParam): string {
  const wire = str(h.wireName);
  const raw = `response.headers[${wire}]`;
  if (h.optional) {
    const parsed = decode("it", h.type);
    return parsed === "it" ? raw : `${raw}?.let { ${parsed} }`;
  }
  const required = `(${raw} ?: throw ApiException(response.status.value, ${str(`missing header ${h.wireName}`)}))`;
  return decode(required, h.type);
}

function valueExpr(name: string, type: KtTypeUse): string {
  if (type.encodedParam) return encode(name, type);
  const item = listElement(type);
  return item ? `${name}.joinToString(",") { ${encode("it", item)} }` : encode(name, type);
}

const OCTET_STREAM = "application/octet-stream";

const JSON = "application/json";

/** The declared JSON content type of JSON part `p` as a Kotlin argument; none for `application/json`. */
function jsonContentType(p: KtPart): string {
  const declared = p.contentTypes.find((t) => /[/+]json(;|$)/.test(t)) ?? JSON;
  return declared === JSON ? "" : str(declared);
}

/** `formData { … }` statement appending one part (every item of a multi part) from `body.<name>`. */
function partLine(body: string, p: KtPart, httpRef = "http"): string {
  const wire = str(p.wireName);
  const append = (value: string): string => {
    switch (p.kind) {
      case "file":
        return `append(${wire}, ${value}.bytes, fileHeaders(${value}, ${wire}, ${str(p.contentTypes[0] ?? OCTET_STREAM)}))`;
      case "json":
      {
        const serializer = serializerExpr(p.type);
        return `append(${wire}, ${httpRef}.encodeJson(${serializer ? `${serializer}, ` : ""}${value}), jsonPartHeaders(${jsonContentType(p)}))`;
      }
      case "text":
        return `append(${wire}, ${encode(value, p.type)})`;
    }
  };
  const value = `${body}.${p.name}`;
  if (p.multi) return `${value}${p.optional ? "?" : ""}.forEach { ${append("it")} }`;
  return p.optional ? `${value}?.let { ${append("it")} }` : append(value);
}

/** Statements setting the request body. */
function bodyLines(body: KtBody, httpRef = "http"): string[] {
  if (body.rawStream) return [`setBody(${body.rawStream === "bytes" ? "RawBytesContent" : "RawTextContent"}(${body.name}, ${str(body.contentType)}))`];
  if (body.jsonLines) return [`setBody(JsonLinesContent(${body.name}, ${jsonSerializer(body.jsonLines)}, ${httpRef}.apiJson, ${str(body.contentType)}))`];
  switch (body.kind) {
    case "multipart":
      return [
        "setBody(",
        `    ${body.contentType.startsWith("multipart/form-data") ? "MultiPartFormDataContent" : "multipartContent"}(`,
        "        formData {",
        ...(body.parts ?? []).map((p) => `            ${partLine(body.name, p, httpRef)}`),
        "        },",
        ...(body.contentType.startsWith("multipart/form-data") ? [] : [`        ${str(body.contentType)},`]),
        "    ),",
        ")",
      ];
    case "file":
      return [
        `contentType(ContentType.parse(${body.name}.contentType ?: ${str(body.file?.contentTypes[0] ?? OCTET_STREAM)}))`,
        `${body.name}.filename?.let { header(HttpHeaders.ContentDisposition, ContentDisposition.Attachment.withParameter(ContentDisposition.Parameters.FileName, it).toString()) }`,
        `setBody(${body.name}.bytes)`,
      ];
    default: {
      const serializer = jsonBody(body) ? serializerExpr(body.type) : undefined;
      if (serializer) {
        // The serializer's JSON as the body: content negotiation would write the value with its type's own serializer.
        return [
          `setBody(TextContent(${httpRef}.apiJson.encodeToString(${serializer}, ${body.name}), ContentType.parse(${str(body.contentType)})))`,
        ];
      }
      return [`contentType(ContentType.parse(${str(body.contentType)}))`, `setBody(${body.name})`];
    }
  }
}

/** Exposed to templates as `it.h.ktorClient`. */
export const ktorClientHelpers = {
  method(verb: keyof typeof METHODS): string {
    return METHODS[verb];
  },

  signature(op: KtOperation): string {
    return [
      ...op.params.map((p) => `${p.name}: ${p.type.text}${p.optional ? " = null" : ""}`),
      ...(op.body ? [`${op.body.name}: ${op.body.type.text}${op.body.optional ? " = null" : ""}`] : []),
    ].join(", ");
  },

  /**
   * The request's path segments as `listOf(…)` arguments: plain segments as before; with optional parameters or
   * URI-template operators (`{/id}`, `{+path}`, `{.ext}`, `{;name}`), a spread `buildList` expanding them per RFC 6570.
   */
  pathSegments(op: KtOperation): string {
    const segments = pathTemplateSegments(op.uriTemplate ?? op.path);
    const param = (name: string) => op.params.find((p) => p.location === "path" && p.wireName === name);
    const simple = (piece: PathPiece) => piece.kind === "literal" || (piece.operator === "" && param(piece.name) !== undefined && !param(piece.name)!.optional);
    if (!segments.every((s) => s.length === 1 && simple(s[0]!))) {
      const lines = segments.map((pieces) => {
        const only = pieces[0]!;
        if (pieces.length === 1 && only.kind === "param") {
          const p = param(only.name);
          if (p && only.operator === "/") return p.optional ? `if (${p.name} != null) add(${encode(p.name, p.type)})` : `add(${encode(p.name, p.type)})`;
          if (p && only.operator === "+") return p.optional ? `${p.name}?.let { addAll(${encode("it", p.type)}.split("/")) }` : `addAll(${encode(p.name, p.type)}.split("/"))`;
          if (p && only.operator === "" && p.optional) {
            const value = encode("it", p.type);
            return value === "it" ? `add(${p.name} ?: "")` : `add(${p.name}?.let { ${value} } ?: "")`;
          }
        }
        const parts = pieces.map((piece) => {
          if (piece.kind === "literal") return str(piece.text);
          const p = param(piece.name);
          if (!p) return str(`{${piece.name}}`);
          const prefix = piece.continued ? "," : piece.operator === "." ? "." : piece.operator === ";" ? `;${piece.name}=` : piece.operator === "#" ? "#" : "";
          const value = (expr: string) => (prefix ? `${str(prefix)} + ${encode(expr, p.type)}` : encode(expr, p.type));
          return p.optional ? `(${p.name}?.let { ${value("it")} } ?: "")` : value(p.name);
        });
        return `add(${parts.join(" + ")})`;
      });
      return `*buildList<String> { ${lines.join("; ")} }.toTypedArray()`;
    }
    return op.path
      .split("/")
      .filter(Boolean)
      .map((segment) => {
        const name = /^\{(.+)\}$/.exec(segment)?.[1];
        const param = name ? op.params.find((p) => p.location === "path" && p.wireName === name) : undefined;
        return param ? encode(param.name, param.type) : str(segment);
      })
      .join(", ");
  },

  queryLines(op: KtOperation, version?: ApiVersionSend): string[] {
    const lines = op.params
      .filter((p) => p.location === "query")
      .map((p) => {
        const item = listElement(p.type);
        if (item && p.explode && !p.type.encodedParam) {
          return `${p.name}${p.optional ? "?" : ""}.forEach { ${appendQuery(p.wireName, encode("it", item))} }`;
        }
        if (item) {
          return p.optional
            ? `${p.name}?.let { values -> ${appendQuery(p.wireName, valueExpr("values", p.type))} }`
            : appendQuery(p.wireName, valueExpr(p.name, p.type));
        }
        return p.optional
          ? `${p.name}?.let { ${appendQuery(p.wireName, encode("it", p.type))} }`
          : appendQuery(p.wireName, encode(p.name, p.type));
      });
    if (version?.in === "query" && sendsApiVersion(op, version)) lines.push(`${version.expr}?.let { ${appendQuery(version.name, "it")} }`);
    return lines;
  },

  requestLines(op: KtOperation, version?: ApiVersionSend, group?: KtGroup): string[] {
    const httpRef = httpExpr(op, group);
    const lines = op.params
      .filter((p) => p.location === "header" || p.location === "cookie")
      .map((p) => {
        const fn = p.location === "header" ? "header" : "cookie";
        const wire = str(p.wireName);
        if (!p.optional) return `${fn}(${wire}, ${valueExpr(p.name, p.type)})`;
        return listElement(p.type)
          ? `${p.name}?.let { values -> ${fn}(${wire}, ${valueExpr("values", p.type)}) }`
          : `${p.name}?.let { ${fn}(${wire}, ${encode("it", p.type)}) }`;
      });
    if (version?.in === "header" && sendsApiVersion(op, version)) lines.unshift(`${version.expr}?.let { header(${str(version.name)}, it) }`);
    const body = op.body;
    if (body) {
      const inner = bodyLines(body, httpRef);
      lines.push(...(body.optional ? [`if (${body.name} != null) {`, ...inner.map((l) => `    ${l}`), "}"] : inner));
    }
    return lines;
  },

  httpExpr,
  statusMatch,
  bodyRead,

  variantArgs(v: KtResultVariant, bounded = false, active = "responseActive", httpRef = "http"): string {
    const args = [
      ...(v.status === undefined ? ["response.status.value"] : []),
      ...(v.body ? [v.stream ? responseFlow(v.stream, active, httpRef) : bodyRead(v.body, bounded, httpRef)] : []),
      ...v.headers.map(headerExpr),
    ];
    return args.length > 0 ? `(${args.join(", ")})` : "";
  },

  sortedVariants(variants: readonly KtResultVariant[]): KtResultVariant[] {
    return [...variants].sort((a, b) => statusRank(a.statusCodes) - statusRank(b.statusCodes));
  },

  hasSharedStatus(variants: readonly KtResultVariant[]): boolean {
    const seen = new Set<string>();
    for (const v of variants) {
      const key = statusMatch(v.statusCodes);
      if (seen.has(key)) return true;
      seen.add(key);
    }
    return false;
  },

  successBranches(op: KtOperation, bounded = false, httpRef = "http"): { condition: string; expression: string }[] {
    if (op.result.kind !== "sealed") return [];
    const variants = ktorClientHelpers.sortedVariants(op.result.decl.variants);
    const name = op.result.decl.name;
    // Within a shared status group, variants declaring a contentType come before untyped ones.
    const ordered = [...variants].sort((a, b) => {
      const rankDiff = statusRank(a.statusCodes) - statusRank(b.statusCodes);
      if (rankDiff !== 0) return rankDiff;
      if (statusMatch(a.statusCodes) !== statusMatch(b.statusCodes)) return 0;
      return Number(b.contentType !== undefined) - Number(a.contentType !== undefined);
    });
    return ordered.map((variant) => {
      const match = statusMatch(variant.statusCodes);
      let condition = match === "else" ? "else" : statusCondition(match);
      const sharedStatus = ordered.filter((other) => statusMatch(other.statusCodes) === match).length > 1;
      if (sharedStatus && variant.contentType) {
        condition = (condition === "else" ? "" : `${condition} && `) +
          `response.headers["Content-Type"]?.substringBefore(';')?.trim()?.equals(${str(variant.contentType.split(";")[0])}, ignoreCase = true) == true`;
      }
      return { condition, expression: `${name}.${variant.name}${ktorClientHelpers.variantArgs(variant, bounded, "responseActive", httpRef)}` };
    });
  },

  problemErrorBranches(op: KtOperation, bounded = false, httpRef = "http"): { match: string; expr: string }[] {
    const fallback = "ApiException(response.status.value, response.errorMessage())";
    const problemErrors = op.errors.filter((e) => e.body && isProblemContentType(e.contentType));
    if (problemErrors.length === 0) return [];
    const branches = [...problemErrors]
      .sort((a, b) => statusRank(a.statusCodes) - statusRank(b.statusCodes))
      .map((e) => ({
        match: statusMatch(e.statusCodes),
        expr: `${e.exception.text}(${bodyRead(e.body!, bounded, httpRef)}, response.status.value)`,
      }));
    if (!branches.some((b) => b.match === "else")) branches.push({ match: "else", expr: fallback });
    return branches;
  },

  errorBranches(op: KtOperation, bounded = false, httpRef = "http"): { match: string; expr: string }[] {
    const fallback = "ApiException(response.status.value, response.errorMessage())";
    const hasProblemErrors = op.errors.some((e) => e.body && isProblemContentType(e.contentType));
    const filtered = hasProblemErrors ? op.errors.filter((e) => !(e.body && isProblemContentType(e.contentType))) : op.errors;
    const branches = [...filtered]
      .sort((a, b) => statusRank(a.statusCodes) - statusRank(b.statusCodes))
      .map((e) => ({
        match: statusMatch(e.statusCodes),
        expr: e.body ? `${e.exception.text}(${bodyRead(e.body, bounded, httpRef)}, response.status.value)` : fallback,
      }));
    if (!branches.some((b) => b.match === "else")) branches.push({ match: "else", expr: fallback });
    return branches;
  },

  /**
   * Whether the error dispatch needs the problem-details guard: some error branch decodes a typed body, which an
   * `application/problem+json` response (the generated server's own 4xx/5xx) is not.
   */
  typedErrors(op: KtOperation): boolean {
    return op.errors.some((e) => e.body && !isProblemContentType(e.contentType));
  },

  hasProblemErrors(op: KtOperation): boolean {
    return op.errors.some((e) => e.body && isProblemContentType(e.contentType));
  },

  stream: streamOf,
  isSse,
  rawReader,
  scopedStream,
  streamConsumer,
  scopedBranches(op: KtOperation, bounded = false, group?: KtGroup): { condition: string; expression: string }[] {
    if (op.result.kind !== "sealed") return [];
    const httpRef = httpExpr(op, group);
    const variants = ktorClientHelpers.sortedVariants(op.result.decl.variants);
    const name = op.result.decl.name;
    const active = `${streamConsumer(op)}Active`;
    const success = variants.map((variant) => {
      const match = statusMatch(variant.statusCodes);
      let condition = statusCondition(match);
      const sharedStatus = variants.filter((other) => statusMatch(other.statusCodes) === match).length > 1;
      if (sharedStatus && variant.contentType) {
        condition += ` && response.headers["Content-Type"]?.substringBefore(';')?.trim()?.equals(${str(variant.contentType.split(";")[0])}, ignoreCase = true) == true`;
      }
      return { condition, expression: `${name}.${variant.name}${ktorClientHelpers.variantArgs(variant, bounded, active, httpRef)}` };
    });
    const problemBranches = ktorClientHelpers.problemErrorBranches(op, bounded, httpRef).map((branch) => ({
      condition: branch.match === "else" ? "response.isProblem()" : `response.isProblem() && ${statusCondition(branch.match)}`,
      expression: `throw ${branch.expr}`,
    }));
    const problemGuard = problemBranches.length > 0
      ? problemBranches
      : ktorClientHelpers.typedErrors(op)
        ? [{ condition: "response.isProblem()", expression: "throw ApiException(response.status.value, response.errorMessage())" }]
        : [];
    const errors = ktorClientHelpers.errorBranches(op, bounded, httpRef).map((branch) => ({
      condition: branch.match === "else" ? "else" : statusCondition(branch.match), expression: `throw ${branch.expr}`,
    }));
    const defaultSuccess = success.find((branch) => branch.condition === "true");
    const fallback = defaultSuccess ? { ...defaultSuccess, condition: "else" } : errors.find((branch) => branch.condition === "else")!;
    return [
      ...success.filter((branch) => branch.condition !== "true"),
      ...problemGuard,
      ...errors.filter((branch) => branch.condition !== "else"),
      fallback,
    ];
  },
  emitLines,
  preludeLines,

  propertyName(group: KtGroup): string {
    return camel(group.name);
  },
};
