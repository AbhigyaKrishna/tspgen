import type { ApiIR, TypeIR, TypeRef } from "@abhigyakrishna/tspgen-core";
import type { Program } from "@typespec/compiler";
import { goName } from "../naming.js";
import { resolveGoOptions, type GoOptions } from "../options.js";
import { unsupported } from "./diagnostics.js";
import type { GoIR, GoStringScalar, GoType } from "./model.js";

const SCALAR_TYPES: Record<string, string> = {
  string: "string",
  url: "string",
  bytes: "[]byte",
  boolean: "bool",
  int8: "int8",
  int16: "int16",
  int32: "int32",
  int64: "int64",
  uint8: "uint8",
  uint16: "uint16",
  uint32: "uint32",
  uint64: "uint64",
  safeint: "int64",
  float32: "float32",
  float64: "float64",
  float: "float64",
  numeric: "json.Number",
  plainDate: "string",
  plainTime: "string",
  duration: "string",
};

interface TypeContext {
  types: Map<string, TypeIR>;
  qualifier: string;
  program?: Program;
  where: string;
  options: GoOptions;
}

const typeIndexes = new WeakMap<ApiIR, Map<string, TypeIR>>();

/** Declared types by id, built once per API. */
export function typeIndex(api: ApiIR): Map<string, TypeIR> {
  let index = typeIndexes.get(api);
  if (!index) {
    index = new Map(api.types.map((type) => [type.id, type]));
    typeIndexes.set(api, index);
  }
  return index;
}

/**
 * Unions of literals of one primitive type generate Go enums, as do string literals widened by `string`
 * (open enums). Other unions generate variant structs.
 */
export function isEnumUnion(type: TypeIR): boolean {
  if (type.kind !== "union" || type.discriminator || !type.variants.length) return false;
  const values = type.variants.flatMap((variant) => variant.type.kind === "literal" ? [variant.type.value] : []);
  if (!values.length || values.some((value) => typeof value === "boolean" || typeof value !== typeof values[0])) {
    return false;
  }
  return type.variants.every((variant) => variant.type.kind === "literal" || (
    typeof values[0] === "string" && variant.type.kind === "scalar" && variant.type.name === "string"
    && !variant.type.custom && !stringEncoded(variant.type)
  ));
}

/** `@encode(string)` on a numeric or boolean scalar: a JSON string holding the value's JSON text. */
export function stringEncoded(ref: TypeRef): boolean {
  return ref.kind === "scalar" && (ref.encoding === "string" || ref.wireEncoding?.name === "string");
}

const STRING_SCALAR_NAMES: Record<string, string> = {
  int8: "StringInt8", int16: "StringInt16", int32: "StringInt32", int64: "StringInt64",
  uint8: "StringUint8", uint16: "StringUint16", uint32: "StringUint32", uint64: "StringUint64",
  float32: "StringFloat32", float64: "StringFloat64", bool: "StringBool", "json.Number": "StringNumber",
};

/**
 * The runtime type holding a string-encoded scalar whose Go type is `base`; undefined when `base` is already a
 * Go string (decimals mapped to `string`). Unbounded `integer` as `json.Number` gets `StringInteger`.
 */
export function stringScalar(base: string, root: string): GoStringScalar | undefined {
  if (base === "json.Number" && root === "integer") return { name: "StringInteger", base, integer: true };
  if (base === "decimal.Decimal") return { name: "StringDecimal", base, integer: false, library: true };
  const name = STRING_SCALAR_NAMES[base];
  return name ? { name, base, integer: false } : undefined;
}

/** Runtime wire types (`WIRE_TYPES`) the API's types, parameters and bodies use. */
export function wireTypes(api: ApiIR, options: GoOptions): string[] {
  const found = new Set<string>();
  const seen = new Set<object>();
  const ctx: TypeContext = { types: typeIndex(api), qualifier: "", where: "type", options };
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    const ref = value as TypeRef;
    if (ref.kind === "scalar") {
      const text = wireType(ref, ctx)?.text;
      if (text && (WIRE_TYPES as readonly string[]).includes(text)) found.add(text);
    } else if (ref.kind === "array") {
      const delimited = delimitedType(ref.delimiter);
      if (delimited) found.add(delimited);
    }
    for (const item of Object.values(value)) visit(item);
  };
  visit(api.services);
  visit(api.types);
  visit(api.customScalars.map((scalar) => ({ kind: "scalar", name: scalar.root, ...(scalar.wireEncoding ? { wireEncoding: scalar.wireEncoding } : {}) })));
  return [...found].sort();
}

/** Import paths of the optional libraries (uuid, decimal, plain-date options) the API's scalars map to. */
export function libraryImports(api: ApiIR, options: GoOptions): string[] {
  const found = new Set<string>();
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    const ref = value as TypeRef;
    if (ref.kind === "scalar") {
      for (const path of libraryType(ref, options)?.imports ?? []) found.add(path);
      if (stringEncoded(ref) && options.decimal === "shopspring" && (ref.name === "decimal" || ref.name === "decimal128")) {
        found.add("github.com/shopspring/decimal");
      }
    }
    for (const item of Object.values(value)) visit(item);
  };
  visit(api.services);
  visit(api.types);
  return [...found].sort();
}

/** Every runtime string-scalar type the API's types, parameters and bodies use, by name. */
export function stringScalars(api: ApiIR, options: GoOptions): GoStringScalar[] {
  const found = new Map<string, GoStringScalar>();
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    // A custom scalar declaration (`CustomScalarIR`) generates an alias of its root when `scalar-style` is alias.
    const scalar = value as { root?: unknown; encoding?: "string"; wireEncoding?: Extract<TypeRef, { kind: "scalar" }>["wireEncoding"] };
    const ref: TypeRef = typeof scalar.root === "string"
      ? { kind: "scalar", name: scalar.root, encoding: scalar.encoding, wireEncoding: scalar.wireEncoding }
      : value as TypeRef;
    if (stringEncoded(ref) && ref.kind === "scalar") {
      const base = scalarType({ ...ref, custom: undefined, encoding: undefined, wireEncoding: undefined }, {
        types: typeIndex(api), qualifier: "", where: "type", options,
      });
      const runtime = stringScalar(base.text, ref.name);
      if (runtime) found.set(runtime.name, runtime);
    }
    for (const item of Object.values(value)) visit(item);
  };
  visit(api);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function pointer(type: GoType): GoType {
  if (type.pointer || type.text === "any") return type;
  return { ...type, text: `*${type.text}`, pointer: true };
}

export function goTypeName(type: { id: string; name: string }, options: GoOptions): string {
  if (Object.hasOwn(options.typeNames, type.id)) return options.typeNames[type.id];
  if (Object.hasOwn(options.typeNames, type.name)) return options.typeNames[type.name];
  return goName(type.name, options.naming);
}

export function typeUse(ref: TypeRef, ir: GoIR, qualifier = "models."): GoType {
  return goType(ref, ir.api, qualifier, undefined, "type", ir.options);
}

/** Resolve types once per traversal, carrying package qualification into nested types. */
export function goType(
  ref: TypeRef,
  api: ApiIR,
  qualifier = "",
  program?: Program,
  where = "type",
  options: GoOptions = resolveGoOptions({}),
): GoType {
  return resolveType(ref, { types: typeIndex(api), qualifier, program, where, options });
}

function resolveType(ref: TypeRef, ctx: TypeContext): GoType {
  switch (ref.kind) {
    case "named": return namedType(ref, ctx);
    case "scalar": return scalarType(ref, ctx);
    case "typeParam": return { text: goName(ref.name, ctx.options.naming), pointer: false };
    case "array": {
      const item = resolveType(ref.of, ctx);
      const delimited = delimitedType(ref.delimiter);
      if (delimited) return { ...item, text: `${ctx.qualifier}${delimited}[${item.text}]`, pointer: false };
      return { ...item, text: `[]${item.text}`, pointer: false };
    }
    case "map": {
      const item = resolveType(ref.of, ctx);
      return { ...item, text: `map[string]${item.text}`, pointer: false };
    }
    case "nullable": return pointer(resolveType(ref.of, ctx));
    case "literal": {
      if (ref.value === null) return { text: "any", pointer: false };
      const text = typeof ref.value === "string" ? "string" : typeof ref.value === "boolean" ? "bool" : "float64";
      return { text, pointer: false };
    }
    case "file": return unsupported(ctx.program, ctx.where, "Http.File is not supported yet");
    case "unknown": return { text: "any", pointer: false };
  }
}

function namedType(ref: Extract<TypeRef, { kind: "named" }>, ctx: TypeContext): GoType {
  const decl = ctx.types.get(ref.id);
  if (!decl) return unsupported(ctx.program, ctx.where, `unknown named type ${ref.id}`);
  if (decl.kind === "union" && decl.events) {
    return unsupported(ctx.program, ctx.where, "event stream unions are only supported as SSE responses");
  }
  const args = ref.args?.map((arg) => resolveType(arg, ctx)) ?? [];
  const parameters = args.length ? `[${args.map((arg) => arg.text).join(", ")}]` : "";
  const name = `${ctx.qualifier}${goTypeName(decl, ctx.options)}${parameters}`;
  const reference = decl.kind === "model" || (decl.kind === "union" && !isEnumUnion(decl));
  return {
    text: reference ? `*${name}` : name,
    pointer: reference,
    imports: [...new Set(args.flatMap((arg) => arg.imports ?? []))],
  };
}

/** Library types chosen by the uuid, decimal and plain-date options. */
function libraryType(ref: Extract<TypeRef, { kind: "scalar" }>, options: GoOptions): GoType | undefined {
  if (options.uuid === "google" && ref.name === "string" && ref.custom?.format === "uuid" && !ref.encoding) {
    return { text: "uuid.UUID", pointer: false, imports: ["github.com/google/uuid"] };
  }
  if (options.decimal === "shopspring" && (ref.name === "decimal" || ref.name === "decimal128") && !ref.encoding) {
    return { text: "decimal.Decimal", pointer: false, imports: ["github.com/shopspring/decimal"] };
  }
  if (options.plainDate === "civil" && (ref.name === "plainDate" || ref.name === "plainTime")) {
    return { text: ref.name === "plainDate" ? "civil.Date" : "civil.Time", pointer: false, imports: ["github.com/golang-sql/civil"] };
  }
  return undefined;
}

/** Runtime types (models package) holding `@encode` wire forms, with the Go type each wraps. */
export const WIRE_TYPES = [
  "HTTPDate", "UnixTime", "ISODuration", "DurationSeconds", "DurationMilliseconds", "Base64URL",
  "CommaDelimited", "PipeDelimited", "SpaceDelimited", "NewlineDelimited",
] as const;

const DELIMITED: Record<string, string> = { ",": "CommaDelimited", "|": "PipeDelimited", " ": "SpaceDelimited", "\n": "NewlineDelimited" };

/** The Go type of a scalar with a non-default `@encode` (rfc7231, unixTimestamp, seconds, milliseconds, base64url). */
function wireType(ref: Extract<TypeRef, { kind: "scalar" }>, ctx: TypeContext): GoType | undefined {
  const wire = ref.wireEncoding;
  const runtime = (name: string, imports: string[] = []): GoType => ({ text: `${ctx.qualifier}${name}`, pointer: false, imports });
  const number = (): GoType => ({ text: SCALAR_TYPES[wire?.type ?? "int64"] ?? "int64", pointer: false });
  if (ref.name === "duration") {
    const typed = ctx.options.duration === "time.Duration";
    if (!wire || wire.name === "ISO8601") return typed ? runtime("ISODuration") : undefined;
    if (wire.name === "seconds") return typed ? runtime("DurationSeconds") : number();
    if (wire.name === "milliseconds") return typed ? runtime("DurationMilliseconds") : number();
    return undefined;
  }
  if (!wire || wire.name === "string") return undefined;
  if (ref.name === "utcDateTime" || ref.name === "offsetDateTime") {
    const typed = ctx.options.dateTime === "time.Time";
    if (wire.name === "rfc7231") return typed ? runtime("HTTPDate") : { text: "string", pointer: false };
    if (wire.name === "unixTimestamp") return typed ? runtime("UnixTime") : number();
    return undefined;
  }
  if (ref.name === "bytes" && wire.name === "base64url") return runtime("Base64URL");
  return undefined;
}

/** The runtime type of a delimited array (`@encode(ArrayEncoding.pipeDelimited)`), or undefined. */
export function delimitedType(delimiter: string | undefined): string | undefined {
  return delimiter ? DELIMITED[delimiter] : undefined;
}

function scalarType(ref: Extract<TypeRef, { kind: "scalar" }>, ctx: TypeContext): GoType {
  const library = libraryType(ref, ctx.options);
  if (library) return library;
  const wire = wireType(ref, ctx);
  if (wire) return wire;
  if (ref.custom && ctx.options.scalarStyle === "alias") {
    const underlying = scalarType({ ...ref, custom: undefined }, ctx);
    return { text: `${ctx.qualifier}${goTypeName(ref.custom, ctx.options)}`, pointer: underlying.pointer };
  }
  // String-encoded numbers and booleans use runtime types whose JSON codecs quote the value's JSON text.
  if (stringEncoded(ref)) {
    const base = scalarType({ ...ref, custom: undefined, encoding: undefined, wireEncoding: undefined }, ctx);
    const scalar = stringScalar(base.text, ref.name);
    if (!scalar) return base;
    return { text: `${ctx.qualifier}${scalar.name}`, pointer: false };
  }
  let text: string | undefined;
  switch (ref.name) {
    case "utcDateTime":
    case "offsetDateTime": text = ctx.options.dateTime; break;
    case "decimal":
    case "decimal128": text = ctx.options.decimal; break;
    case "integer": text = ctx.options.integer; break;
    default: text = SCALAR_TYPES[ref.name];
  }
  if (!text) return unsupported(ctx.program, ctx.where, `scalar ${ref.name} is not supported`);
  const imports = text === "json.Number" ? ["encoding/json"] : text === "time.Time" ? ["time"] : [];
  return { text, pointer: false, imports };
}
