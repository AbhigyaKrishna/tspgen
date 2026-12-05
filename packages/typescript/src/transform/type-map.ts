import { posix } from "node:path";
import type { TsImport } from "../imports.js";
import type { TsTypeUse } from "./model.js";

const INT = "z.number().int()";
/** A base-10 integer sent as a JSON string (`@encode(string)`). */
export const INTEGER_STRING = "z.string().regex(/^-?\\d+$/)";
/** An unsigned base-10 integer sent as a JSON string (`@encode(string)` on `uint*`): no leading `-`. */
export const UNSIGNED_INTEGER_STRING = "z.string().regex(/^\\d+$/)";
/** A decimal sent as a JSON string: what Kotlin's `BigDecimal.toPlainString()` (and exponent forms) write. */
export const DECIMAL_STRING = "z.string().regex(/^-?\\d+(\\.\\d+)?([eE][+-]?\\d+)?$/)";

/** TypeSpec std scalar → [TS type, zod schema]. */
const SCALARS: Record<string, [string, string]> = {
  string: ["string", "z.string()"],
  url: ["string", "z.string()"],
  bytes: ["string", "z.string()"],
  decimal: ["string", DECIMAL_STRING],
  decimal128: ["string", DECIMAL_STRING],
  boolean: ["boolean", "z.boolean()"],
  int8: ["number", INT],
  int16: ["number", INT],
  int32: ["number", INT],
  int64: ["number", INT],
  uint8: ["number", INT],
  uint16: ["number", INT],
  uint32: ["number", INT],
  uint64: ["number", INT],
  integer: ["number", INT],
  safeint: ["number", INT],
  float32: ["number", "z.number()"],
  float64: ["number", "z.number()"],
  float: ["number", "z.number()"],
  numeric: ["number", "z.number()"],
  utcDateTime: ["string", "z.iso.datetime({ offset: true })"],
  offsetDateTime: ["string", "z.iso.datetime({ offset: true })"],
  plainDate: ["string", "z.iso.date()"],
  plainTime: ["string", "z.iso.time()"],
  duration: ["string", "z.iso.duration()"],
};

export function simple(text: string, schema: string, effectSchema?: string): TsTypeUse {
  return { text, imports: [], schema, schemaImports: [], ...(effectSchema ? { effectSchema, effectImports: [] } : {}) };
}

function stringPattern(pattern: string): string {
  return `Schema.String.check(Schema.isPattern(${pattern}))`;
}

function scalarEffectSchema(name: string, text: string): string {
  if (name.startsWith("decimal")) return stringPattern("/^-?\\d+(\\.\\d+)?([eE][+-]?\\d+)?$/");
  if (text === "boolean") return "Schema.Boolean";
  if (text === "number") return SCALARS[name]?.[1] === INT ? "Schema.Int" : "Schema.Finite";
  return "Schema.String";
}

export const UNKNOWN = simple("unknown", "z.unknown()", "Schema.Unknown");
/** Raw binary content (`bytes` with a non-JSON content type). */
export const BYTES = simple("Uint8Array", "z.instanceof(Uint8Array)", "Schema.instanceOf(Uint8Array)");
/** A raw binary request body: any binary `fetch` sends as is. */
export const BINARY_BODY = simple(
  "Uint8Array | ArrayBuffer | globalThis.Blob",
  "z.custom<Uint8Array | ArrayBuffer | globalThis.Blob>((value) => value instanceof Uint8Array || value instanceof ArrayBuffer || value instanceof globalThis.Blob)",
  "Schema.Unknown",
);
export const VOID = simple("void", "z.void()", "Schema.Void");
/** `Http.File`: a DOM Blob (a `File` is one), checked with `instanceof`; via globalThis so a generated type named Blob cannot shadow it. */
export const FILE = simple("globalThis.Blob", "z.instanceof(globalThis.Blob)", "Schema.instanceOf(globalThis.Blob)");

const INTEGER_ROOT = /^(u?int(8|16|32|64)|integer|safeint)$/;
/** A JavaScript-number text sent as a JSON string (`@encode(string)` on floats). */
const NUMBER_STRING_PATTERN = "/^-?(\\d+(\\.\\d*)?|\\.\\d+)([eE][+-]?\\d+)?$/";
/** RFC 4648 §5 base64url, padding optional. */
const BASE64URL_PATTERN = "/^[A-Za-z0-9_-]*={0,2}$/";
const EFFECT_TRANSFORMATION: TsImport = {
  name: "SchemaTransformation",
  from: "effect",
  typeOnly: false,
  external: true,
};

/** A wire encoding other than a scalar's default JSON form (`@encode(...)`), as core collects it. */
export interface WireEncoding {
  name: string;
  type: string;
}

function numberUse(type: string): TsTypeUse {
  return INTEGER_ROOT.test(type)
    ? simple("number", INT, "Schema.Int")
    : simple("number", "z.number()", "Schema.Finite");
}

/**
 * The wire form of a scalar with a non-default `@encode`: string-encoded numbers/booleans, unix timestamps and
 * numeric durations as numbers, RFC 7231 dates and base64url bytes as strings. Undefined for unknown encodings.
 */
export function wireScalarUse(name: string, wire: WireEncoding): TsTypeUse | undefined {
  if (wire.name === "string") {
    if (name === "boolean") return simple("string", 'z.enum(["true", "false"])', 'Schema.Literals(["true", "false"])');
    if (INTEGER_ROOT.test(name)) {
      const unsigned = name.startsWith("uint");
      return simple(
        "string",
        unsigned ? UNSIGNED_INTEGER_STRING : INTEGER_STRING,
        stringPattern(unsigned ? "/^\\d+$/" : "/^-?\\d+$/"),
      );
    }
    return simple("string", `z.string().regex(${NUMBER_STRING_PATTERN})`, stringPattern(NUMBER_STRING_PATTERN));
  }
  if (wire.name === "unixTimestamp" || wire.name === "seconds" || wire.name === "milliseconds")
    return numberUse(wire.type);
  if (wire.name === "rfc7231") return simple("string", "z.string()", "Schema.String");
  if (wire.name === "base64url")
    return simple("string", `z.string().regex(${BASE64URL_PATTERN})`, stringPattern(BASE64URL_PATTERN));
  return undefined;
}

/** `big-numbers` option. */
export type BigNumbers = "number" | "bigint" | "string";

/** zod codecs (and `<Name>Effect` Effect schemas) `big-numbers` declares in the codecs file. */
export const BIG_CODECS = ["bigIntNumber", "bigIntString", "integerText", "decimalText"] as const;
export type BigCodec = (typeof BIG_CODECS)[number];

const BIG_INTEGER = /^(u?int64|integer)$/;

/**
 * The scalar's `big-numbers` codec, or undefined when it keeps its default mapping: `int64`/`uint64`/`integer` as
 * `bigint` (mode "bigint") or integer text (mode "string"), `numeric` and `decimal`/`decimal128` as exact decimal
 * text. `stringEncoded` (`@encode(string)`): only a "bigint" integer changes (its JSON string decodes to a `bigint`).
 */
export function bigCodecOf(name: string, mode: BigNumbers | undefined, stringEncoded: boolean): BigCodec | undefined {
  if (!mode || mode === "number") return undefined;
  if (BIG_INTEGER.test(name)) {
    if (stringEncoded) return mode === "bigint" ? "bigIntString" : undefined;
    return mode === "bigint" ? "bigIntNumber" : "integerText";
  }
  if (name === "numeric" && !stringEncoded) return "decimalText";
  if (name.startsWith("decimal") && !stringEncoded) return "decimalText";
  return undefined;
}

/** A big-number scalar use: a codec from the codecs file `file`; `exact` unless its wire form is a JSON string. */
export function bigUse(codec: BigCodec, file: string, unsigned: boolean): TsTypeUse {
  const bigint = codec === "bigIntNumber" || codec === "bigIntString";
  const effect = effectName(codec);
  const nonNegative = unsigned
    ? bigint
      ? [
          '.refine((v) => v >= 0n, "Expected a non-negative integer")',
          ".check(Schema.makeFilter((v: bigint) => v >= 0n))",
        ]
      : [
          '.refine((v) => !v.startsWith("-"), "Expected a non-negative integer")',
          '.check(Schema.makeFilter((v: string) => !v.startsWith("-")))',
        ]
    : ["", ""];
  return {
    text: bigint ? "bigint" : "string",
    imports: [],
    schema: codec + nonNegative[0],
    schemaImports: [{ name: codec, from: file, typeOnly: false, root: "models" }],
    effectSchema: effect + nonNegative[1],
    effectImports: [{ name: effect, from: file, typeOnly: false, root: "models" }],
    codec: true,
    big: bigint ? "bigint" : "text",
    ...(codec === "bigIntString" ? {} : { exact: true as const }),
  };
}

/** Names the codecs file exports for big numbers. */
const CODECS_FILE_NAMES = new Set<string>([
  ...BIG_CODECS,
  ...BIG_CODECS.map(effectName),
  "exactKeys",
  "exactKeysEffect",
  "compareDecimal",
]);

function effectName(codec: string): string {
  return `${codec[0].toUpperCase()}${codec.slice(1)}Effect`;
}

/** An import of `name` from the codecs file some big-number use in `uses` already imports from. */
export function codecsHelperImports(uses: readonly TsTypeUse[], name: string): TsImport[] {
  const from = uses
    .flatMap((u) => [...u.schemaImports, ...(u.effectImports ?? [])])
    .find((i) => CODECS_FILE_NAMES.has(i.name));
  return from ? [{ ...from, name }] : [];
}

/** `exactKeys(schema, keys)` / `exactKeysEffect(...)` around a container whose `keys` ("*": every key) may hold exact numbers. */
function exactContainer(use: TsTypeUse, members: readonly TsTypeUse[], keys: readonly string[] | "*"): TsTypeUse {
  const list = keys === "*" ? '"*"' : JSON.stringify(keys);
  return {
    ...use,
    schema: `exactKeys(${use.schema}, ${list})`,
    schemaImports: [...use.schemaImports, ...codecsHelperImports(members, "exactKeys")],
    ...(use.effectSchema
      ? {
          effectSchema: `exactKeysEffect(${use.effectSchema}, ${list})`,
          effectImports: [...(use.effectImports ?? []), ...codecsHelperImports(members, "exactKeysEffect")],
        }
      : {}),
  };
}

/** Strips the leaf-only markers a container does not inherit. */
function dropBig<T extends TsTypeUse>(use: T): Omit<T, "exact" | "big"> {
  const { exact: _exact, big: _big, ...rest } = use;
  return rest;
}

/** Codecs `date-type: date` declares in the codecs file, by `utcDateTime` wire encoding. */
export const DATE_CODECS = {
  rfc3339: "dateTimeCodec",
  rfc7231: "httpDateCodec",
  unixTimestamp: "unixTimestampCodec",
} as const;
export type DateWire = keyof typeof DATE_CODECS;

/** zod's own email pattern (`z.regexes.email`), which Effect has no check for. */
const EMAIL_PATTERN =
  "/^(?:[A-Za-z0-9_'+\\-]+\\.)*[A-Za-z0-9_'+\\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$/";

/**
 * `features.format-checks`: a string checked for its format — `@format("uuid")` (RFC 9562, as z.uuid() and
 * Schema.isUUID()), `@format("email")` (zod's email pattern in both) or the `url` scalar (z.url(); Effect: what the
 * WHATWG URL parser accepts). The zod schema starts with `z.string()` so constraint refinements still apply.
 * Undefined for other formats.
 */
export function formatUse(format: string | undefined): TsTypeUse | undefined {
  if (format === undefined) return undefined;
  switch (format) {
    case "uuid":
      return {
        ...simple("string", "z.string().check(z.uuid())", "Schema.String.check(Schema.isUUID())"),
        checked: true,
      };
    case "email":
      return {
        ...simple(
          "string",
          "z.string().check(z.email())",
          `Schema.String.check(Schema.isPattern(${EMAIL_PATTERN}, { expected: "an email address" }))`,
        ),
        checked: true,
      };
    case "url":
      return {
        ...simple(
          "string",
          "z.string().check(z.url())",
          'Schema.String.check(Schema.makeFilter((value: string) => { try { new URL(value); return true; } catch { return false; } }, { expected: "a URL" }))',
        ),
        checked: true,
      };
    default:
      return undefined;
  }
}

/** `encoding: "string"` (only set by core on integers and decimals): a JSON string holding the number. */
export function scalarUse(name: string, encoding?: "string"): TsTypeUse {
  if (encoding === "string") {
    if (name.startsWith("decimal")) return simple("string", DECIMAL_STRING, scalarEffectSchema(name, "string"));
    return simple(
      "string",
      name.startsWith("uint") ? UNSIGNED_INTEGER_STRING : INTEGER_STRING,
      stringPattern(name.startsWith("uint") ? "/^\\d+$/" : "/^-?\\d+$/"),
    );
  }
  const [text, schema] = SCALARS[name] ?? SCALARS.string;
  return simple(text, schema, scalarEffectSchema(name, text));
}

/**
 * `utcDateTime` with `date-type: date`: a `Date`, validated and converted by `dateTimeCodec` declared in `file`.
 * `text` is `globalThis.Date` (like `FILE`'s `globalThis.Blob`) so a generated type named `Date` cannot shadow it;
 * `date: true` is a structural marker clients use instead of comparing `text` (which would otherwise still be
 * ambiguous with a `@TS.type("Date")` override).
 */
export function dateUse(file: string, wire: DateWire = "rfc3339"): TsTypeUse {
  const codec = DATE_CODECS[wire];
  const effectSchema =
    wire === "rfc3339"
      ? "Schema.DateFromString"
      : wire === "rfc7231"
        ? "Schema.String.pipe(Schema.decodeTo(Schema.Date, SchemaTransformation.transform({ decode: (value: string) => new globalThis.Date(value), encode: (value: globalThis.Date) => value.toUTCString() })))"
        : "Schema.Number.pipe(Schema.decodeTo(Schema.Date, SchemaTransformation.transform({ decode: (value: number) => new globalThis.Date(value * 1000), encode: (value: globalThis.Date) => Math.floor(value.getTime() / 1000) })))";
  return {
    text: "globalThis.Date",
    imports: [],
    schema: codec,
    effectSchema,
    effectImports: wire === "rfc3339" ? [] : [EFFECT_TRANSFORMATION],
    schemaImports: [{ name: codec, from: file, typeOnly: false, root: "models" }],
    codec: true,
    date: true,
    ...(wire !== "rfc3339" ? { dateWire: wire } : {}),
  };
}

/** A fixed-position tuple: `[A, B]`, `z.tuple([...])`, `Schema.Tuple([...])`. */
export function tupleOf(items: readonly TsTypeUse[]): TsTypeUse {
  const use: TsTypeUse = {
    text: `[${items.map((t) => t.text).join(", ")}]`,
    imports: items.flatMap((t) => t.imports),
    schema: `z.tuple([${items.map((t) => t.schema).join(", ")}])`,
    schemaImports: items.flatMap((t) => t.schemaImports),
    effectSchema: `Schema.mutable(Schema.Tuple([${items.map((t) => t.effectSchema).join(", ")}]))`,
    effectImports: items.flatMap((t) => t.effectImports ?? []),
    ...codecOf(items),
  };
  const exact = items.flatMap((t, i) => (t.exact ? [String(i)] : []));
  return exact.length ? exactContainer(use, items, exact) : use;
}

/** `codec: true` when any of `uses` is one, else nothing (keeps non-codec uses free of the key). */
function codecOf(uses: readonly TsTypeUse[]): { codec?: true } {
  return uses.some((u) => u.codec) ? { codec: true } : {};
}

export function literalUse(value: string | number | boolean | null): TsTypeUse {
  if (value === null) return simple("null", "z.null()", "Schema.Null");
  const literal = typeof value === "string" ? JSON.stringify(value) : String(value);
  return simple(literal, `z.literal(${literal})`, `Schema.Literal(${literal})`);
}

/**
 * `fromRoot`: a module starting with "." is relative to the output root (rebased per generated file), not
 * copied verbatim — used for `@TS.type`'s module argument. Other callers (e.g. `@meta` `supertypes.from`) keep
 * the module as an opaque, unrebased specifier.
 */
export function externalUse(name: string, module?: string, fromRoot = false): TsTypeUse {
  const relative = fromRoot && (module?.startsWith(".") ?? false);
  const imports: TsImport[] = module
    ? [
        relative
          ? { name, from: posix.normalize(module), typeOnly: true, root: "models" }
          : { name, from: module, typeOnly: true, external: true },
      ]
    : [];
  return {
    text: name,
    imports,
    schema: `z.custom<${name}>()`,
    effectSchema: `Schema.declare((_: unknown): _ is ${name} => true)`,
    effectImports: imports,
    schemaImports: [],
  };
}

/** `codec`: the declaration's schema contains a codec (see `DeclarationBuilder.computeCodecs`). */
export function declUse(name: string, file: string, codec = false): TsTypeUse {
  return {
    text: name,
    imports: [{ name, from: file, typeOnly: true, root: "models" }],
    schema: `z.lazy(() => ${name}Schema)`,
    effectSchema: `Schema.suspend(() => ${name}EffectSchema)`,
    effectImports: [{ name: `${name}EffectSchema`, from: file, typeOnly: false, root: "models" }],
    schemaImports: [{ name: `${name}Schema`, from: file, typeOnly: false, root: "models" }],
    ...(codec ? { codec: true as const } : {}),
  };
}

/** A generated generic interface applied to `args`: `Page<Pet>`, validated by `PageSchema(PetSchema)`. */
export function genericDeclUse(name: string, file: string, args: readonly TsTypeUse[], codec = false): TsTypeUse {
  const base = declUse(name, file);
  return {
    text: `${name}<${args.map((a) => a.text).join(", ")}>`,
    imports: [...base.imports, ...args.flatMap((a) => a.imports)],
    schema: `z.lazy(() => ${name}Schema(${args.map((a) => a.schema).join(", ")}))`,
    schemaImports: [...base.schemaImports, ...args.flatMap((a) => a.schemaImports)],
    effectSchema: `Schema.suspend(() => ${name}EffectSchema(${args.map((a) => a.effectSchema).join(", ")}))`,
    effectImports: [...(base.effectImports ?? []), ...args.flatMap((a) => a.effectImports ?? [])],
    ...(codec ? { codec: true as const } : codecOf(args)),
  };
}

/** A type parameter inside a generic interface; its schema is the schema function's parameter. */
export function typeParamUse(name: string): TsTypeUse {
  return simple(name, `${name}Schema`, `${name}EffectSchema`);
}

function wrap(text: string): string {
  return / \| | & /.test(text) ? `(${text})` : text;
}

/** Strips `date` (see `dateUse`): true only when `text` renders exactly as the global `Date`, which wrapping breaks. */
function dropDate<T extends TsTypeUse>(use: T): Omit<T, "date" | "dateWire"> {
  const { date: _date, dateWire: _wire, ...rest } = use;
  return rest;
}

export function arrayOf(item: TsTypeUse): TsTypeUse {
  const use: TsTypeUse = {
    ...dropBig(dropDate(item)),
    text: `${wrap(item.text)}[]`,
    schema: `z.array(${item.schema})`,
    effectSchema: `Schema.mutable(Schema.Array(${item.effectSchema}))`,
  };
  return item.exact ? exactContainer(use, [item], "*") : use;
}

export function recordOf(value: TsTypeUse): TsTypeUse {
  const use: TsTypeUse = {
    ...dropBig(dropDate(value)),
    text: `Record<string, ${value.text}>`,
    schema: `z.record(z.string(), ${value.schema})`,
    effectSchema: `Schema.Record(Schema.String, Schema.mutableKey(${value.effectSchema}))`,
  };
  return value.exact ? exactContainer(use, [value], "*") : use;
}

export function nullable(type: TsTypeUse): TsTypeUse {
  if (type.text.endsWith(" | null")) return type;
  return {
    ...dropDate(type),
    text: `${type.text} | null`,
    schema: `${type.schema}.nullable()`,
    effectSchema: `Schema.NullOr(${type.effectSchema})`,
  };
}

export function unionOf(types: TsTypeUse[]): TsTypeUse {
  return {
    text: types.map((t) => t.text).join(" | "),
    imports: types.flatMap((t) => t.imports),
    schema: `z.union([${types.map((t) => t.schema).join(", ")}])`,
    schemaImports: types.flatMap((t) => t.schemaImports),
    effectSchema: `Schema.Union([${types.map((t) => t.effectSchema).join(", ")}])`,
    effectImports: types.flatMap((t) => t.effectImports ?? []),
    ...codecOf(types),
    ...(types.some((t) => t.exact) ? { exact: true as const } : {}),
  };
}

export interface ObjectField {
  key: string;
  type: TsTypeUse;
  optional: boolean;
}

/** `Page` + [`Pet`] → `Page<Pet>` with the imports of both; validated as an opaque custom type. */
export function genericOf(base: TsTypeUse, args: readonly TsTypeUse[]): TsTypeUse {
  const text = `${base.text}<${args.map((a) => a.text).join(", ")}>`;
  const imports = [...base.imports, ...args.flatMap((a) => a.imports)];
  return {
    text,
    imports,
    schema: `z.custom<${text}>()`,
    effectSchema: `Schema.declare((_: unknown): _ is ${text} => true)`,
    effectImports: imports,
    schemaImports: [],
  };
}

/** `exact`: wrap in `exactKeys` when a field may hold an exact number (false for objects not read from JSON, e.g. events). */
export function objectUse(fields: ObjectField[], exact = true): TsTypeUse {
  const use: TsTypeUse = {
    text: `{ ${fields.map((f) => `${f.key}${f.optional ? "?" : ""}: ${f.type.text}`).join("; ")} }`,
    imports: fields.flatMap((f) => f.type.imports),
    schema: `z.object({ ${fields.map((f) => `${f.key}: ${f.type.schema}${f.optional ? ".exactOptional()" : ""}`).join(", ")} })`,
    schemaImports: fields.flatMap((f) => f.type.schemaImports),
    effectSchema: `Schema.Struct({ ${fields.map((f) => `${f.key}: ${f.optional ? `Schema.optionalKey(${f.type.effectSchema})` : f.type.effectSchema}`).join(", ")} })`,
    effectImports: fields.flatMap((f) => f.type.effectImports ?? []),
    ...codecOf(fields.map((f) => f.type)),
  };
  const keys = fields
    .filter((f) => f.type.exact)
    .map((f) => (f.key.startsWith('"') ? (JSON.parse(f.key) as string) : f.key));
  return exact && keys.length
    ? exactContainer(
        use,
        fields.map((f) => f.type),
        keys,
      )
    : use;
}
