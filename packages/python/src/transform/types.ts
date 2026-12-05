import type { ConstraintsIR, TypeRef } from "@abhigyakrishna/tspgen-core";
import type { PyLibraries } from "../lib.js";
import { pyLiteral, pyString } from "../naming.js";

const SIZED_INTS: Record<string, string> = {
  int8: "_rt.Int8",
  int16: "_rt.Int16",
  int32: "_rt.Int32",
  int64: "_rt.Int64",
  uint8: "_rt.UInt8",
  uint16: "_rt.UInt16",
  uint32: "_rt.UInt32",
  uint64: "_rt.UInt64",
  safeint: "_rt.SafeInt",
  integer: "int",
};

const SCALARS: Record<string, string> = {
  string: "str",
  url: "str",
  bytes: "_rt.Base64Bytes",
  boolean: "bool",
  float: "float",
  float32: "float",
  float64: "float",
  numeric: "_rt.JsonDecimal",
  decimal: "_rt.JsonDecimal",
  decimal128: "_rt.JsonDecimal",
  utcDateTime:
    '_t.Annotated[_p.AwareDatetime, _p.WrapSerializer(lambda value, handler: handler(_rt._utc(value)), when_used="json")]',
  offsetDateTime: "_p.AwareDatetime",
  plainDate: "_dt.date",
  plainTime: "_dt.time",
  duration: "_dt.timedelta",
  ...SIZED_INTS,
};

const INTEGER = /^(u?int(8|16|32|64)|integer|safeint)$/;

const INT_RANGES: Record<string, [string, string]> = {
  int8: ["-(2**7)", "2**7 - 1"],
  int16: ["-(2**15)", "2**15 - 1"],
  int32: ["-(2**31)", "2**31 - 1"],
  int64: ["-(2**63)", "2**63 - 1"],
  uint8: ["0", "2**8 - 1"],
  uint16: ["0", "2**16 - 1"],
  uint32: ["0", "2**32 - 1"],
  uint64: ["0", "2**64 - 1"],
  safeint: ["-(2**53 - 1)", "2**53 - 1"],
};

function intString(name: string): string {
  const range = INT_RANGES[name];
  return range ? `_t.Annotated[_rt.IntString, _at.Ge(${range[0]}), _at.Le(${range[1]})]` : "_rt.IntString";
}

/** The Python annotation of a TypeSpec std scalar use, honouring `@encode`. */
export function scalarText(ref: Extract<TypeRef, { kind: "scalar" }>, libraries?: Partial<PyLibraries>): string {
  const name = ref.name;
  const encoding = ref.encoding ?? ref.custom?.encoding;
  const wire = ref.wireEncoding ?? ref.custom?.wireEncoding;
  if (encoding === "string") {
    if (INTEGER.test(name)) return intString(name);
    if (name.startsWith("decimal")) return "_decimal.Decimal";
  }
  if (wire) {
    switch (wire.name) {
      case "rfc7231":
        return "_rt.HttpDate";
      case "unixTimestamp":
        return "_rt.UnixTimestamp";
      case "seconds":
        return INTEGER.test(wire.type) ? "_rt.DurationSecondsInt" : "_rt.DurationSeconds";
      case "milliseconds":
        return INTEGER.test(wire.type) ? "_rt.DurationMillisecondsInt" : "_rt.DurationMilliseconds";
      case "base64url":
        return "_rt.Base64UrlBytes";
      case "string":
        if (name === "boolean") return "_rt.BoolString";
        if (INTEGER.test(name)) return intString(name);
        if (name.startsWith("float") || name === "numeric") return "_rt.FloatString";
        if (name.startsWith("decimal")) return "_decimal.Decimal";
        break;
    }
  }
  if (name === "string") {
    const format = ref.custom?.format;
    if (format === "uuid") return libraries?.uuid === "uuid" ? "_uuid.UUID" : "str";
    if (format === "email" && libraries?.email === "email-validator") return "_p.EmailStr";
  }
  return SCALARS[name] ?? "str";
}

function bound(value: number | undefined, text: string | undefined): string | undefined {
  if (text !== undefined) return text;
  if (value === undefined) return undefined;
  return pyLiteral(value);
}

/**
 * Annotated metadata for constraints: `annotated_types` bounds (not `Field`, which FastAPI parameter markers would
 * replace) and a Python `re` pattern check
 * (pydantic's default regex engine rejects look-arounds and back-references TypeSpec patterns may use).
 */
export function constraintMetadata(c: ConstraintsIR | undefined, isArray: boolean): string[] {
  if (!c) return [];
  const meta: string[] = [];
  const nb = c.numericBounds ?? {};
  const ge = bound(c.minValue, nb.minValue);
  const le = bound(c.maxValue, nb.maxValue);
  const gt = bound(c.minValueExclusive, nb.minValueExclusive);
  const lt = bound(c.maxValueExclusive, nb.maxValueExclusive);
  if (ge !== undefined) meta.push(`_at.Ge(${ge})`);
  if (gt !== undefined) meta.push(`_at.Gt(${gt})`);
  if (le !== undefined) meta.push(`_at.Le(${le})`);
  if (lt !== undefined) meta.push(`_at.Lt(${lt})`);
  const minLength = isArray ? c.minItems : c.minLength;
  const maxLength = isArray ? c.maxItems : c.maxLength;
  if (minLength !== undefined) meta.push(`_at.MinLen(${minLength})`);
  if (maxLength !== undefined) meta.push(`_at.MaxLen(${maxLength})`);
  if (c.pattern !== undefined && !isArray) meta.push(`_rt.pattern(${pyString(c.pattern)})`);
  return meta;
}

function hasConstraints(c: ConstraintsIR | undefined): boolean {
  return (
    c !== undefined &&
    Object.keys(c).some((k) => k !== "scalarBounds" && (c as Record<string, unknown>)[k] !== undefined)
  );
}

export interface TypeNames {
  /** Python name of a declared type id (polymorphic bases resolve to their union alias). */
  reference(id: string): string | undefined;
  typeVar(name: string): string;
  unsupported(what: string, reason: string): void;
  /** Opt-in scalar libraries (read when mapping, after construction). */
  readonly libraries?: PyLibraries;
}

/** Renders TypeRefs as Python annotations; `q` qualifies user declarations (`_m.` outside the models module). */
export class TypeMapper {
  constructor(private readonly names: TypeNames) {}

  text(ref: TypeRef, q = "", constraints?: ConstraintsIR): string {
    if (ref.kind === "nullable") {
      const inner = this.text(ref.of, q, constraints);
      return inner === "None" ? "None" : `${inner} | None`;
    }
    const base = this.plain(ref, q);
    if (!hasConstraints(constraints)) return base;
    const meta = constraintMetadata(constraints, ref.kind === "array");
    return meta.length ? `_t.Annotated[${base}, ${meta.join(", ")}]` : base;
  }

  /** Whether the annotation admits None. */
  nullable(ref: TypeRef): boolean {
    return ref.kind === "nullable" || (ref.kind === "literal" && ref.value === null);
  }

  private plain(ref: TypeRef, q: string): string {
    switch (ref.kind) {
      case "named": {
        const name = this.names.reference(ref.id);
        if (!name) {
          this.names.unsupported(ref.id, "the type is not generated for Python");
          return "_t.Any";
        }
        const args = ref.args?.length ? `[${ref.args.map((a) => this.text(a, q)).join(", ")}]` : "";
        return `${q}${name}${args}`;
      }
      case "typeParam":
        return this.names.typeVar(ref.name);
      case "array":
        return `list[${this.text(ref.of, q)}]`;
      case "map":
        return `dict[str, ${this.text(ref.of, q)}]`;
      case "scalar": {
        const text = scalarText(ref, this.names.libraries);
        const meta = constraintMetadata(ref.custom?.constraints, false);
        return meta.length ? `_t.Annotated[${text}, ${meta.join(", ")}]` : text;
      }
      case "literal":
        if (ref.value === null) return "None";
        return `_t.Literal[${typeof ref.value === "number" && ref.numericText ? ref.numericText : pyLiteral(ref.value)}]`;
      case "nullable":
        return this.text(ref, q);
      case "file":
        return "bytes";
      case "unknown":
        return "_t.Any";
    }
  }
}
