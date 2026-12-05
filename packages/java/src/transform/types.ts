import { NoTarget, type Program } from "@typespec/compiler";
import {
  ExactNumericDefault,
  decoratorArg,
  type ConstraintsIR,
  type TypeIR,
  type TypeRef,
  type WireEncodingIR,
} from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic, type JavaUuidMode } from "../lib.js";
import { javaString } from "../naming.js";

const KNOWN_WIRE_ENCODINGS = new Set([
  "string",
  "rfc3339",
  "rfc7231",
  "unixTimestamp",
  "ISO8601",
  "seconds",
  "milliseconds",
  "base64",
  "base64url",
  "int32",
  "int64",
  "float32",
  "float64",
  "commaDelimited",
  "pipeDelimited",
  "spaceDelimited",
  "newlineDelimited",
]);

const INTEGER_SCALARS = new Set([
  "int8",
  "int16",
  "int32",
  "int64",
  "uint8",
  "uint16",
  "uint32",
  "uint64",
  "safeint",
  "integer",
]);

const FLOAT_SCALARS = new Set(["float32", "float64", "float"]);
const DECIMAL_SCALARS = new Set(["decimal", "decimal128", "numeric"]);

const JAVA_LONG_MIN = -9223372036854775808n;
const JAVA_LONG_MAX = 9223372036854775807n;

export function isExactIntText(text: string): boolean {
  return /^-?\d+$/.test(text);
}

export function fitsInJavaLong(text: string): boolean {
  if (!isExactIntText(text)) return false;
  const v = BigInt(text);
  return v >= JAVA_LONG_MIN && v <= JAVA_LONG_MAX;
}

export interface NamedTypeInfo {
  id: string;
  fqn: string;
  kind: "enum" | "open-enum" | "interface" | "class" | "union" | "tuple";
  typeParameters: string[];
  codecRef: string;
  /** True when the type can be encoded/decoded as a single wire text string (scalars, enums, open enums, scalar unions). */
  textual: boolean;
  /** Expected JSON kind for untagged union disambiguation. */
  jsonKind: "object" | "array" | "string" | "number" | "boolean" | "null" | "any";
  /** For enum/open-enum/union: whether a member is a string/literal/enum. */
  isLiteralOrEnum?: boolean;
  /** Optional custom `@Java.type` override. */
  customType?: string;
}

export class TypeMapper {
  private readonly reportedEncodings = new Set<string>();

  constructor(
    private readonly program: Program,
    readonly runtimePkg: string,
    private readonly uuid: JavaUuidMode,
    private readonly typesById: Map<string, TypeIR>,
    private readonly named: Map<string, NamedTypeInfo>,
  ) {}

  private rt(name: string): string {
    return `${this.runtimePkg}.${name}`;
  }

  /** Strips an outer `nullable` wrapper. */
  unwrap(ref: TypeRef): { ref: TypeRef; nullable: boolean } {
    return ref.kind === "nullable" ? { ref: ref.of, nullable: true } : { ref, nullable: false };
  }

  /** Checks for a `@Java.type("...")` override on a custom scalar or named type. */
  customJavaType(ref: TypeRef): string | undefined {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    if (inner.kind === "scalar" && inner.custom) {
      const arg = decoratorArg(inner.custom.decorators, "Java.type");
      if (typeof arg === "string" && arg.trim()) return arg.trim();
    }
    if (inner.kind === "named") {
      return this.named.get(inner.id)?.customType;
    }
    return undefined;
  }

  /** Maps a `TypeRef` to its boxed Java type name (fully qualified for JDK/runtime types). */
  javaType(ref: TypeRef): string {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    const custom = this.customJavaType(inner);
    if (custom) return custom;

    switch (inner.kind) {
      case "typeParam":
        return inner.name;
      case "unknown":
        return "java.lang.Object";
      case "file":
        return this.rt("ApiFile");
      case "array":
        return `java.util.List<${this.javaType(inner.of)}>`;
      case "map":
        return `java.util.Map<java.lang.String, ${this.javaType(inner.of)}>`;
      case "literal":
        if (typeof inner.value === "string") return "java.lang.String";
        if (typeof inner.value === "boolean") return "java.lang.Boolean";
        if (typeof inner.value === "number") {
          const text = inner.numericText ?? String(inner.value);
          if (text.includes(".") || /[eE]/.test(text) || !Number.isInteger(inner.value)) return "java.lang.Double";
          return fitsInJavaLong(text) ? "java.lang.Long" : "java.math.BigInteger";
        }
        return "java.lang.Object";
      case "scalar":
        return this.scalarType(inner);
      case "named": {
        const info = this.named.get(inner.id);
        if (!info) return "java.lang.Object";
        if (inner.args?.length && info.typeParameters.length) {
          return `${info.fqn}<${inner.args.map((a) => this.javaType(a)).join(", ")}>`;
        }
        return info.fqn;
      }
      case "nullable":
        return this.javaType(inner.of);
    }
  }

  private scalarType(ref: Extract<TypeRef, { kind: "scalar" }>): string {
    if (ref.name === "string" && this.uuid === "java" && ref.custom?.format === "uuid") {
      return "java.util.UUID";
    }
    switch (ref.name) {
      case "string":
      case "url":
        return "java.lang.String";
      case "boolean":
        return "java.lang.Boolean";
      case "int8":
        return "java.lang.Byte";
      case "int16":
        return "java.lang.Short";
      case "int32":
      case "uint8":
      case "uint16":
        return "java.lang.Integer";
      case "int64":
      case "uint32":
      case "safeint":
        return "java.lang.Long";
      case "uint64":
      case "integer":
        return "java.math.BigInteger";
      case "float32":
        return "java.lang.Float";
      case "float64":
      case "float":
        return "java.lang.Double";
      case "decimal":
      case "decimal128":
      case "numeric":
        return "java.math.BigDecimal";
      case "bytes":
        return "byte[]";
      case "utcDateTime":
        return "java.time.Instant";
      case "offsetDateTime":
        return "java.time.OffsetDateTime";
      case "plainDate":
        return "java.time.LocalDate";
      case "plainTime":
        return "java.time.LocalTime";
      case "duration":
        return "java.time.Duration";
      default:
        return "java.lang.String";
    }
  }

  /** Whether a `TypeRef` maps to `byte[]`. */
  isByteArray(ref: TypeRef): boolean {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    return inner.kind === "scalar" && inner.name === "bytes" && !this.customJavaType(inner);
  }

  /** Whether a `TypeRef` can be represented as plain text in HTTP path/query/header/cookie parameters. */
  isTextual(ref: TypeRef): boolean {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    switch (inner.kind) {
      case "scalar":
      case "literal":
        return true;
      case "named":
        return this.named.get(inner.id)?.textual ?? false;
      case "array":
      case "file":
      case "map":
      case "nullable":
      case "typeParam":
      case "unknown":
        return false;
    }
  }

  /** Expected JSON kind of `ref` for untagged union disambiguation. */
  jsonKind(ref: TypeRef): "object" | "array" | "string" | "number" | "boolean" | "null" | "any" {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    switch (inner.kind) {
      case "unknown":
      case "typeParam":
        return "any";
      case "array":
        return inner.delimiter ? "string" : "array";
      case "map":
        return "object";
      case "file":
        return "string";
      case "literal":
        if (inner.value === null) return "null";
        if (typeof inner.value === "string") return "string";
        if (typeof inner.value === "boolean") return "boolean";
        return "number";
      case "scalar": {
        const wire = inner.wireEncoding ?? inner.custom?.wireEncoding;
        const asString = (inner.encoding ?? inner.custom?.encoding) === "string" || wire?.name === "string";
        if (asString) return "string";
        if (inner.name === "boolean") return "boolean";
        if (INTEGER_SCALARS.has(inner.name) || FLOAT_SCALARS.has(inner.name) || DECIMAL_SCALARS.has(inner.name))
          return "number";
        if ((inner.name === "utcDateTime" || inner.name === "offsetDateTime") && wire?.name === "unixTimestamp")
          return "number";
        if (inner.name === "duration" && (wire?.name === "seconds" || wire?.name === "milliseconds")) return "number";
        return "string";
      }
      case "named":
        return this.named.get(inner.id)?.jsonKind ?? "any";
      case "nullable":
        return this.jsonKind(inner.of);
    }
  }

  /** Builds a `ModelCodec<T>` Java expression for `ref` (with optional enclosing type-parameter codec lookup). */
  codecExpr(ref: TypeRef, contextLabel = "value"): string {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    const base = this.innerCodecExpr(inner, contextLabel);
    return ref.kind === "nullable" ? `${this.rt("ModelJson")}.nullable(${base})` : base;
  }

  private innerCodecExpr(ref: TypeRef, contextLabel: string): string {
    const mj = this.rt("ModelJson");
    const custom = this.customJavaType(ref);
    if (custom) {
      return `${mj}.opaque(${custom}.class)`;
    }
    switch (ref.kind) {
      case "nullable":
        return `${mj}.nullable(${this.innerCodecExpr(ref.of, contextLabel)})`;
      case "typeParam":
        return `_${ref.name}Codec`;
      case "unknown":
        return `${mj}.ANY`;
      case "file":
        return `${mj}.API_FILE`;
      case "array": {
        const item = this.codecExpr(ref.of, contextLabel);
        if (ref.delimiter) {
          return `${mj}.delimitedList(${item}, ${javaString(ref.delimiter)})`;
        }
        return `${mj}.listOf(${item})`;
      }
      case "map":
        return `${mj}.mapOf(${this.codecExpr(ref.of, contextLabel)})`;
      case "literal": {
        if (ref.value === null) return `${mj}.NULL_LITERAL`;
        if (typeof ref.value === "string") return `${mj}.stringLiteral(${javaString(ref.value)})`;
        if (typeof ref.value === "boolean") return `${mj}.booleanLiteral(${ref.value})`;
        const text = ref.numericText ?? String(ref.value);
        if (text.includes(".") || /[eE]/.test(text) || !Number.isInteger(ref.value)) {
          return `${mj}.doubleLiteral(${text}d)`;
        }
        if (fitsInJavaLong(text)) {
          return `${mj}.longLiteral(${text}L)`;
        }
        return `${mj}.bigIntLiteral(${javaString(text)})`;
      }
      case "scalar":
        return this.scalarCodec(ref, contextLabel);
      case "named": {
        const info = this.named.get(ref.id);
        if (!info) return `${mj}.ANY`;
        if (ref.args?.length && info.typeParameters.length) {
          const argCodecs = ref.args.map((a) => this.codecExpr(a, contextLabel)).join(", ");
          return `${info.fqn}.codec(${argCodecs})`;
        }
        return `${info.fqn}.CODEC`;
      }
    }
  }

  private scalarCodec(ref: Extract<TypeRef, { kind: "scalar" }>, contextLabel: string): string {
    const mj = this.rt("ModelJson");
    const wire: WireEncodingIR | undefined = ref.wireEncoding ?? ref.custom?.wireEncoding;
    const strEnc = (ref.encoding ?? ref.custom?.encoding) === "string" || wire?.name === "string";

    if (wire && !KNOWN_WIRE_ENCODINGS.has(wire.name)) {
      const key = `${contextLabel}:${wire.name}`;
      if (!this.reportedEncodings.has(key)) {
        this.reportedEncodings.add(key);
        reportDiagnostic(this.program, {
          code: "unsupported-encoding",
          format: { encoding: wire.name, target: contextLabel },
          target: NoTarget,
        });
      }
    }

    if (ref.name === "string" && this.uuid === "java" && ref.custom?.format === "uuid") {
      return `${mj}.UUID_CODEC`;
    }

    switch (ref.name) {
      case "string":
      case "url":
        return `${mj}.STRING`;
      case "boolean":
        return strEnc ? `${mj}.BOOL_STRING` : `${mj}.BOOLEAN`;
      case "int8":
        return strEnc ? `${mj}.BYTE_STRING` : `${mj}.INT8`;
      case "int16":
        return strEnc ? `${mj}.SHORT_STRING` : `${mj}.INT16`;
      case "int32":
        return strEnc ? `${mj}.INT_STRING` : `${mj}.INT32`;
      case "uint8":
        return strEnc ? `${mj}.UINT8_STRING` : `${mj}.UINT8`;
      case "uint16":
        return strEnc ? `${mj}.UINT16_STRING` : `${mj}.UINT16`;
      case "int64":
        return strEnc ? `${mj}.LONG_STRING` : `${mj}.INT64`;
      case "uint32":
        return strEnc ? `${mj}.UINT32_STRING` : `${mj}.UINT32`;
      case "safeint":
        return strEnc ? `${mj}.SAFEINT_STRING` : `${mj}.SAFEINT`;
      case "uint64":
        return strEnc ? `${mj}.UINT64_STRING` : `${mj}.UINT64`;
      case "integer":
        return strEnc ? `${mj}.BIG_INT_STRING` : `${mj}.BIG_INTEGER`;
      case "float32":
        return strEnc ? `${mj}.FLOAT_STRING` : `${mj}.FLOAT32`;
      case "float64":
      case "float":
        return strEnc ? `${mj}.DOUBLE_STRING` : `${mj}.FLOAT64`;
      case "decimal":
      case "decimal128":
      case "numeric":
        return strEnc ? `${mj}.BIG_DEC_STRING` : `${mj}.BIG_DECIMAL`;
      case "bytes":
        return wire?.name === "base64url" ? `${mj}.BYTES_BASE64URL` : `${mj}.BYTES_BASE64`;
      case "utcDateTime":
        if (wire?.name === "rfc7231") return `${mj}.HTTP_DATE_INSTANT`;
        if (wire?.name === "unixTimestamp") return `${mj}.UNIX_INSTANT`;
        return `${mj}.INSTANT`;
      case "offsetDateTime":
        if (wire?.name === "rfc7231") return `${mj}.HTTP_DATE_OFFSET`;
        if (wire?.name === "unixTimestamp") return `${mj}.UNIX_OFFSET`;
        return `${mj}.OFFSET_DATE_TIME`;
      case "plainDate":
        return `${mj}.LOCAL_DATE`;
      case "plainTime":
        return `${mj}.LOCAL_TIME`;
      case "duration":
        if (wire?.name === "seconds") return `${mj}.DURATION_SECONDS`;
        if (wire?.name === "milliseconds") return `${mj}.DURATION_MILLIS`;
        return `${mj}.DURATION`;
      default:
        return `${mj}.STRING`;
    }
  }

  /** Generates a Java expression for a TypeSpec property default, or undefined if none/unrepresentable. */
  defaultExpr(value: unknown, ref: TypeRef): string | undefined {
    if (value === undefined) return undefined;
    if (value === null) return "null";
    const inner = ref.kind === "nullable" ? ref.of : ref;
    if (this.customJavaType(inner)) return undefined;

    if (value instanceof ExactNumericDefault) {
      return this.numericDefault(value.text, inner);
    }

    if (inner.kind === "named") {
      const t = this.typesById.get(inner.id);
      const info = this.named.get(inner.id);
      if (!t || !info) return undefined;
      if (t.kind === "enum") {
        const match = t.members.find(
          (m) =>
            m.value === value ||
            (m.numericText !== undefined &&
              (typeof value === "number" || typeof value === "string" || typeof value === "bigint") &&
              m.numericText === String(value)),
        );
        if (match) {
          // Member constant lookup via fromValue or direct constant — use fromValue to stay independent of constant name tweaks
          if (typeof match.value === "string") return `${info.fqn}.fromValue(${javaString(match.value)})`;
          if (info.kind === "enum") {
            const raw = match.numericText ?? String(match.value);
            if (raw.includes(".") || /[eE]/.test(raw)) return `${info.fqn}.fromValue(${raw}d)`;
            return `${info.fqn}.fromValue(${raw}L)`;
          }
        }
        return undefined;
      }
      if (info.kind === "open-enum" && typeof value === "string") {
        return `${info.fqn}.of(${javaString(value)})`;
      }
      // For complex nested model/tuple/union defaults, decode via JSON codec so defaults are always deep copies!
      if (t.kind === "model" || t.kind === "union") {
        try {
          const json = serializeDefaultJson(value);
          return `${this.rt("ModelJson")}.fromJson(${javaString(json)}, ${this.codecExpr(inner)})`;
        } catch {
          return undefined;
        }
      }
      return undefined;
    }

    if (inner.kind === "array" && Array.isArray(value)) {
      const items = value.map((el) => this.defaultExpr(el, inner.of));
      if (items.some((x) => x === undefined)) return undefined;
      if (items.length === 0) return `new java.util.ArrayList<${this.javaType(inner.of)}>()`;
      return `new java.util.ArrayList<${this.javaType(inner.of)}>(java.util.Arrays.asList(${items.join(", ")}))`;
    }

    if (inner.kind === "map" && typeof value === "object" && !Array.isArray(value)) {
      const entries = Object.entries(value as Record<string, unknown>);
      if (entries.length === 0) return `new java.util.LinkedHashMap<java.lang.String, ${this.javaType(inner.of)}>()`;
      try {
        const json = serializeDefaultJson(value);
        return `${this.rt("ModelJson")}.fromJson(${javaString(json)}, ${this.codecExpr(inner)})`;
      } catch {
        return undefined;
      }
    }

    if (inner.kind === "literal") {
      if (typeof inner.value === "string") return javaString(inner.value);
      if (typeof inner.value === "boolean") return String(inner.value);
      if (typeof inner.value === "number") {
        const text = inner.numericText ?? String(inner.value);
        if (!Number.isInteger(inner.value) || text.includes(".") || /[eE]/.test(text)) return `${text}d`;
        return fitsInJavaLong(text) ? `${text}L` : `new java.math.BigInteger(${javaString(text)})`;
      }
      return "null";
    }

    if (inner.kind === "scalar") {
      if (typeof value === "string") {
        if (inner.name === "string" && this.uuid === "java" && inner.custom?.format === "uuid") {
          return `${this.rt("ModelJson")}.parseUuid(${javaString(value)})`;
        }
        if (inner.name === "utcDateTime") return `java.time.Instant.parse(${javaString(value)})`;
        if (inner.name === "offsetDateTime") return `java.time.OffsetDateTime.parse(${javaString(value)})`;
        if (inner.name === "plainDate") return `java.time.LocalDate.parse(${javaString(value)})`;
        if (inner.name === "plainTime") return `java.time.LocalTime.parse(${javaString(value)})`;
        if (inner.name === "duration") return `java.time.Duration.parse(${javaString(value)})`;
        if (inner.name === "bytes") return `java.util.Base64.getDecoder().decode(${javaString(value)})`;
        if (INTEGER_SCALARS.has(inner.name) || FLOAT_SCALARS.has(inner.name) || DECIMAL_SCALARS.has(inner.name)) {
          return this.numericDefault(value, inner);
        }
        return javaString(value);
      }
      if (typeof value === "boolean") return String(value);
      if (typeof value === "number") return this.numericDefault(String(value), inner);
    }

    return undefined;
  }

  private numericDefault(text: string, ref: TypeRef): string | undefined {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    if (inner.kind === "literal") {
      if (text.includes(".") || /[eE]/.test(text)) return `${text}d`;
      return fitsInJavaLong(text) ? `${text}L` : `new java.math.BigInteger(${javaString(text)})`;
    }
    if (inner.kind !== "scalar") return undefined;
    switch (inner.name) {
      case "int8":
        return `(byte) ${text}`;
      case "int16":
        return `(short) ${text}`;
      case "int32":
      case "uint8":
      case "uint16":
        return text;
      case "int64":
      case "uint32":
      case "safeint":
        return `${text}L`;
      case "uint64":
      case "integer":
        return `new java.math.BigInteger(${javaString(text)})`;
      case "float32":
        return `${text}f`;
      case "float64":
      case "float":
        return `${text}d`;
      case "decimal":
      case "decimal128":
      case "numeric":
        return `new java.math.BigDecimal(${javaString(text)})`;
      default:
        return undefined;
    }
  }

  /**
   * Generates Java validation statements operating on a non-null local variable `varName` of type `ref`.
   * Throws `ModelCheckException` on any violation.
   */
  validationChecks(ref: TypeRef, ownConstraints: ConstraintsIR | undefined, label: string, varName = "v"): string[] {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    if (this.customJavaType(inner)) return [];
    const chk = this.rt("ModelJson");
    const checks: string[] = [];

    if (inner.kind === "literal") {
      if (typeof inner.value === "string") {
        checks.push(
          `if (!${javaString(inner.value)}.equals(${varName})) throw new ${this.rt("ModelCheckException")}(${javaString(`${label} must be ${JSON.stringify(inner.value)}`)});`,
        );
      } else if (typeof inner.value === "boolean") {
        checks.push(
          `if (!java.lang.Boolean.valueOf(${inner.value}).equals(${varName})) throw new ${this.rt("ModelCheckException")}(${javaString(`${label} must be ${inner.value}`)});`,
        );
      } else if (typeof inner.value === "number") {
        const expected = inner.numericText ?? String(inner.value);
        const isFloat = !Number.isInteger(inner.value) || expected.includes(".") || /[eE]/.test(expected);
        const lit = isFloat
          ? `java.lang.Double.valueOf(${expected}d)`
          : fitsInJavaLong(expected)
            ? `java.lang.Long.valueOf(${expected}L)`
            : `new java.math.BigInteger(${javaString(expected)})`;
        checks.push(
          `if (!${lit}.equals(${varName})) throw new ${this.rt("ModelCheckException")}(${javaString(`${label} must be ${expected}`)});`,
        );
      }
      return checks;
    }

    if (inner.kind === "array") {
      if (ownConstraints?.minItems !== undefined) {
        checks.push(`${chk}.checkMinItems(${varName}, ${ownConstraints.minItems}, ${javaString(label)});`);
      }
      if (ownConstraints?.maxItems !== undefined) {
        checks.push(`${chk}.checkMaxItems(${varName}, ${ownConstraints.maxItems}, ${javaString(label)});`);
      }
      const itemVar = `${varName}_item`;
      const itemChecks = this.validationChecks(inner.of, undefined, `${label}[]`, itemVar);
      if (itemChecks.length) {
        const itemType = this.javaType(inner.of);
        const isNullable = inner.of.kind === "nullable";
        const body = isNullable
          ? `if (${itemVar} != null) { ${itemChecks.join(" ")} }`
          : `if (${itemVar} == null) throw new ${this.rt("ModelCheckException")}(${javaString(`${label}[] must not be null`)}); ${itemChecks.join(" ")}`;
        checks.push(`for (${itemType} ${itemVar} : ${varName}) { ${body} }`);
      }
      return checks;
    }

    if (inner.kind === "map") {
      const valVar = `${varName}_val`;
      const valChecks = this.validationChecks(inner.of, undefined, `${label}[*]`, valVar);
      if (valChecks.length) {
        const valType = this.javaType(inner.of);
        const isNullable = inner.of.kind === "nullable";
        const body = isNullable
          ? `if (${valVar} != null) { ${valChecks.join(" ")} }`
          : `if (${valVar} == null) throw new ${this.rt("ModelCheckException")}(${javaString(`${label}[*] must not be null`)}); ${valChecks.join(" ")}`;
        checks.push(`for (${valType} ${valVar} : ${varName}.values()) { ${body} }`);
      }
      return checks;
    }

    if (inner.kind === "named") {
      const info = this.named.get(inner.id);
      if (info && (info.kind === "class" || info.kind === "tuple" || info.kind === "interface")) {
        checks.push(`${chk}.validateNested(${varName});`);
      }
      return checks;
    }

    if (inner.kind !== "scalar") return checks;

    const c: ConstraintsIR = { ...inner.custom?.constraints, ...ownConstraints };
    // Unsigned / safeint fixed-width range checks
    if (inner.name === "uint8") checks.push(`${chk}.checkLongRange(${varName}, 0L, 255L, ${javaString(label)});`);
    else if (inner.name === "uint16")
      checks.push(`${chk}.checkLongRange(${varName}, 0L, 65535L, ${javaString(label)});`);
    else if (inner.name === "uint32")
      checks.push(`${chk}.checkLongRange(${varName}, 0L, 4294967295L, ${javaString(label)});`);
    else if (inner.name === "safeint")
      checks.push(`${chk}.checkLongRange(${varName}, -9007199254740991L, 9007199254740991L, ${javaString(label)});`);
    else if (inner.name === "uint64")
      checks.push(`${chk}.checkBigIntRange(${varName}, "0", "18446744073709551615", ${javaString(label)});`);

    // String / bytes length & pattern
    if (inner.name === "bytes") {
      if (c.minLength !== undefined)
        checks.push(`${chk}.checkMinBytes(${varName}, ${c.minLength}, ${javaString(label)});`);
      if (c.maxLength !== undefined)
        checks.push(`${chk}.checkMaxBytes(${varName}, ${c.maxLength}, ${javaString(label)});`);
    } else if (inner.name === "string" || inner.name === "url") {
      const isUuid = inner.name === "string" && this.uuid === "java" && inner.custom?.format === "uuid";
      const strExpr = isUuid ? `${varName}.toString()` : varName;
      if (c.minLength !== undefined)
        checks.push(`${chk}.checkMinLength(${strExpr}, ${c.minLength}, ${javaString(label)});`);
      if (c.maxLength !== undefined)
        checks.push(`${chk}.checkMaxLength(${strExpr}, ${c.maxLength}, ${javaString(label)});`);
      if (c.pattern !== undefined)
        checks.push(`${chk}.checkPattern(${strExpr}, ${javaString(c.pattern)}, ${javaString(label)});`);
    }

    // Numeric bounds (exact BigDecimal comparison handles all numeric types losslessly!)
    if (INTEGER_SCALARS.has(inner.name) || FLOAT_SCALARS.has(inner.name) || DECIMAL_SCALARS.has(inner.name)) {
      const nb = c.numericBounds ?? {};
      const minV = nb.minValue ?? (c.minValue !== undefined ? String(c.minValue) : undefined);
      const maxV = nb.maxValue ?? (c.maxValue !== undefined ? String(c.maxValue) : undefined);
      const minEx =
        nb.minValueExclusive ?? (c.minValueExclusive !== undefined ? String(c.minValueExclusive) : undefined);
      const maxEx =
        nb.maxValueExclusive ?? (c.maxValueExclusive !== undefined ? String(c.maxValueExclusive) : undefined);
      if (minV !== undefined)
        checks.push(`${chk}.checkMinValue(${varName}, ${javaString(minV)}, false, ${javaString(label)});`);
      if (maxV !== undefined)
        checks.push(`${chk}.checkMaxValue(${varName}, ${javaString(maxV)}, false, ${javaString(label)});`);
      if (minEx !== undefined)
        checks.push(`${chk}.checkMinValue(${varName}, ${javaString(minEx)}, true, ${javaString(label)});`);
      if (maxEx !== undefined)
        checks.push(`${chk}.checkMaxValue(${varName}, ${javaString(maxEx)}, true, ${javaString(label)});`);
    }

    // Logical date/time/duration bounds
    if (c.scalarBounds) {
      const sb = c.scalarBounds;
      if (inner.name === "utcDateTime" || inner.name === "offsetDateTime") {
        const asInst = inner.name === "offsetDateTime" ? `${varName}.toInstant()` : varName;
        if (sb.minValue)
          checks.push(
            `${chk}.checkInstantBound(${asInst}, ${javaString(sb.minValue)}, true, false, ${javaString(label)});`,
          );
        if (sb.maxValue)
          checks.push(
            `${chk}.checkInstantBound(${asInst}, ${javaString(sb.maxValue)}, false, false, ${javaString(label)});`,
          );
        if (sb.minValueExclusive)
          checks.push(
            `${chk}.checkInstantBound(${asInst}, ${javaString(sb.minValueExclusive)}, true, true, ${javaString(label)});`,
          );
        if (sb.maxValueExclusive)
          checks.push(
            `${chk}.checkInstantBound(${asInst}, ${javaString(sb.maxValueExclusive)}, false, true, ${javaString(label)});`,
          );
      } else if (inner.name === "plainDate") {
        if (sb.minValue)
          checks.push(
            `${chk}.checkComparableBound(${varName}, java.time.LocalDate.parse(${javaString(sb.minValue)}), true, false, ${javaString(label)});`,
          );
        if (sb.maxValue)
          checks.push(
            `${chk}.checkComparableBound(${varName}, java.time.LocalDate.parse(${javaString(sb.maxValue)}), false, false, ${javaString(label)});`,
          );
        if (sb.minValueExclusive)
          checks.push(
            `${chk}.checkComparableBound(${varName}, java.time.LocalDate.parse(${javaString(sb.minValueExclusive)}), true, true, ${javaString(label)});`,
          );
        if (sb.maxValueExclusive)
          checks.push(
            `${chk}.checkComparableBound(${varName}, java.time.LocalDate.parse(${javaString(sb.maxValueExclusive)}), false, true, ${javaString(label)});`,
          );
      } else if (inner.name === "plainTime") {
        if (sb.minValue)
          checks.push(
            `${chk}.checkComparableBound(${varName}, java.time.LocalTime.parse(${javaString(sb.minValue)}), true, false, ${javaString(label)});`,
          );
        if (sb.maxValue)
          checks.push(
            `${chk}.checkComparableBound(${varName}, java.time.LocalTime.parse(${javaString(sb.maxValue)}), false, false, ${javaString(label)});`,
          );
        if (sb.minValueExclusive)
          checks.push(
            `${chk}.checkComparableBound(${varName}, java.time.LocalTime.parse(${javaString(sb.minValueExclusive)}), true, true, ${javaString(label)});`,
          );
        if (sb.maxValueExclusive)
          checks.push(
            `${chk}.checkComparableBound(${varName}, java.time.LocalTime.parse(${javaString(sb.maxValueExclusive)}), false, true, ${javaString(label)});`,
          );
      } else if (inner.name === "duration") {
        if (sb.minValue)
          checks.push(
            `${chk}.checkComparableBound(${varName}, java.time.Duration.parse(${javaString(sb.minValue)}), true, false, ${javaString(label)});`,
          );
        if (sb.maxValue)
          checks.push(
            `${chk}.checkComparableBound(${varName}, java.time.Duration.parse(${javaString(sb.maxValue)}), false, false, ${javaString(label)});`,
          );
        if (sb.minValueExclusive)
          checks.push(
            `${chk}.checkComparableBound(${varName}, java.time.Duration.parse(${javaString(sb.minValueExclusive)}), true, true, ${javaString(label)});`,
          );
        if (sb.maxValueExclusive)
          checks.push(
            `${chk}.checkComparableBound(${varName}, java.time.Duration.parse(${javaString(sb.maxValueExclusive)}), false, true, ${javaString(label)});`,
          );
      }
    }

    return checks;
  }
}

function serializeDefaultJson(value: unknown): string {
  if (value === null) return "null";
  if (value instanceof ExactNumericDefault) return value.text;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(serializeDefaultJson).join(",")}]`;
  if (typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${JSON.stringify(k)}:${serializeDefaultJson(v)}`)
      .join(",")}}`;
  }
  throw new Error("unserializable default");
}
