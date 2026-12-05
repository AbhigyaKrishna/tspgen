import type { TsImport, TsIR, TsParam, TsTypeUse } from "@abhigyakrishna/tspgen-typescript";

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

export const ZOD: SchemaDialect = {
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

export const EFFECT: SchemaDialect = {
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

/** Declarations a parameter's type text may name (aliases, enums), for `paramKind`. */
let declarations: TsIR["declarations"] = [];

export function setSchemaDeclarations(decls: TsIR["declarations"]): void {
  declarations = decls;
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

/** `big-numbers` parameter kind of a schema naming a big-number codec: "bigint", "integer" (exact text) or "decimal". */
export function bigKind(schema: string): string | undefined {
  if (/\bbigInt(Number|String)(Effect)?\b|\bBigInt(Number|String)Effect\b/.test(schema)) return "bigint";
  if (/\b(integerText|IntegerTextEffect)\b/.test(schema)) return "integer";
  if (/\b(decimalText|DecimalTextEffect)\b/.test(schema)) return "decimal";
  return undefined;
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

/** The item type text of an array parameter, or undefined for a single value. */
export function itemText(p: TsParam): string | undefined {
  if (p.json) return undefined;
  const text = p.type.text.replace(/ \| null$/, "");
  const match = /^(?:\((.*)\)|(.*))\[\]$/.exec(text) ?? /^(?:readonly )?Array<(.*)>$/.exec(text);
  return match ? (match[1] ?? match[2])! : undefined;
}

export function isDateParam(p: TsParam): boolean {
  if (p.json) return false;
  const item = itemText(p);
  if (item !== undefined) return item === "globalThis.Date";
  return p.type.date === true || p.type.text === "globalThis.Date | null";
}

export function isBigIntStringParam(p: TsParam): boolean {
  if (p.json) return false;
  return /\bbigIntString\b|\bBigIntStringEffect\b/.test(p.type.schema + " " + (p.type.effectSchema ?? ""));
}

export function dateParamSchema(p: TsParam, d: SchemaDialect): string {
  const raw = d.schema(p.type);
  if (d.lib === "zod") {
    return raw.replace(/\b(dateTimeCodec|httpDateCodec|unixTimestampCodec)\b/g, "z.instanceof(globalThis.Date)");
  }
  return raw
    .replace(/Schema\.DateFromString/g, "Schema.Date")
    .replace(/Schema\.(?:String|Number)\.pipe\(Schema\.decodeTo\(Schema\.Date, SchemaTransformation\.transform\(\{[^}]*\}\)\)\)/g, "Schema.Date");
}
