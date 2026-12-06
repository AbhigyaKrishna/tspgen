import { NoTarget, type Program } from "@typespec/compiler";
import {
  ExactNumericDefault,
  decoratorArg,
  type ConstraintsIR,
  type CustomScalarIR,
  type DecoratorData,
  type TypeIR,
  type TypeRef,
  type WireEncodingIR,
} from "@tspgen/core";
import { reportDiagnostic, type RustDateTimeMode, type RustUuidMode } from "../lib.js";
import { rustString } from "../naming.js";
import type { RustWireEncoding } from "./model.js";
import { Unsupported } from "./unsupported.js";

export interface NamedInfo {
  id: string;
  name: string;
  kind: "enum" | "open-enum" | "discriminated-base" | "struct" | "union" | "tuple";
  subModule?: string;
  enumKind?: "string" | "int" | "bigint" | "float" | "mixed";
  typeParameters?: string[];
  hasValidation?: boolean;
  /** External Rust type path from `@Rust.type(...)`. */
  externalType?: string;
}

export interface MappedType {
  /** Rust type expression (non-optional inner type; nullable is handled by caller). */
  rustType: string;
  nullable: boolean;
  isBytes: boolean;
  hasFloat: boolean;
  wireEncoding?: RustWireEncoding;
  jsonKind: "object" | "array" | "string" | "number" | "boolean" | "null" | "any";
  /** True when the type implements `.validate_at(path)` (generated struct, union, discriminated base, tuple). */
  hasValidateMethod: boolean;
}

export class TypeMapper {
  usesRegex = false;
  usesUuid = false;
  usesChrono = false;
  usesBigInt = false;
  usesDecimal = false;

  constructor(
    private readonly program: Program,
    private readonly typesById: Map<string, TypeIR>,
    readonly named: Map<string, NamedInfo>,
    private readonly uuidMode: RustUuidMode,
    private readonly dateTimeMode: RustDateTimeMode,
  ) {}

  /** Reads `@Rust.type(...)` on a declaration or property. */
  externalType(decorators?: DecoratorData): string | undefined {
    const raw = decoratorArg(decorators, "Rust.type");
    return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
  }

  /** Classifies the JSON wire kind of a `TypeRef` for untagged union disambiguation and XML. */
  jsonKind(ref: TypeRef): "object" | "array" | "string" | "number" | "boolean" | "null" | "any" {
    if (ref.kind === "nullable") return this.jsonKind(ref.of);
    if (ref.kind === "array") return ref.delimiter ? "string" : "array";
    if (ref.kind === "map") return "object";
    if (ref.kind === "unknown") return "any";
    if (ref.kind === "file") return "object";
    if (ref.kind === "typeParam") return "any";
    if (ref.kind === "literal") {
      if (ref.value === null) return "null";
      if (typeof ref.value === "boolean") return "boolean";
      if (typeof ref.value === "number") return "number";
      return "string";
    }
    if (ref.kind === "named") {
      const info = this.named.get(ref.id);
      if (!info) return "object";
      if (info.kind === "enum") {
        if (info.enumKind === "string") return "string";
        if (info.enumKind === "mixed") return "any";
        return "number";
      }
      if (info.kind === "open-enum") return "string";
      if (info.kind === "tuple") return "array";
      if (info.kind === "union") return "any";
      return "object";
    }
    // scalar
    if (ref.encoding === "string" || ref.custom?.encoding === "string") return "string";
    const we = ref.wireEncoding ?? ref.custom?.wireEncoding;
    if (we) {
      if (we.name === "unixTimestamp" || we.name === "seconds" || we.name === "milliseconds") {
        return we.type === "string" ? "string" : "number";
      }
      if (we.name === "rfc3339" || we.name === "rfc7231" || we.name === "iso8601" || we.name === "base64url") {
        return "string";
      }
    }
    switch (ref.name) {
      case "boolean":
        return "boolean";
      case "int8":
      case "int16":
      case "int32":
      case "int64":
      case "safeint":
      case "uint8":
      case "uint16":
      case "uint32":
      case "uint64":
      case "integer":
      case "float32":
      case "float64":
      case "float":
      case "decimal":
      case "decimal128":
      case "numeric":
        return "number";
      default:
        return "string";
    }
  }

  /** Maps a `TypeRef` into its Rust representation and wire encoding metadata. */
  map(ref: TypeRef, contextName: string, overrideExternal?: string): MappedType {
    if (ref.kind === "nullable") {
      const inner = this.map(ref.of, contextName, overrideExternal);
      return { ...inner, nullable: true };
    }
    if (overrideExternal) {
      return {
        rustType: overrideExternal,
        nullable: false,
        isBytes: false,
        hasFloat: false,
        jsonKind: this.jsonKind(ref),
        hasValidateMethod: false,
      };
    }
    switch (ref.kind) {
      case "unknown":
        return {
          rustType: "::serde_json::Value",
          nullable: false,
          isBytes: false,
          hasFloat: false,
          jsonKind: "any",
          hasValidateMethod: false,
        };
      case "file":
        return {
          rustType: "self::runtime::ApiFile",
          nullable: false,
          isBytes: false,
          hasFloat: false,
          jsonKind: "object",
          hasValidateMethod: false,
        };
      case "typeParam":
        return {
          rustType: ref.name,
          nullable: false,
          isBytes: false,
          hasFloat: false,
          jsonKind: "any",
          hasValidateMethod: false,
        };
      case "literal": {
        if (ref.value === null) {
          return {
            rustType: "::serde_json::Value",
            nullable: true,
            isBytes: false,
            hasFloat: false,
            jsonKind: "null",
            hasValidateMethod: false,
          };
        }
        if (typeof ref.value === "boolean") {
          return {
            rustType: "bool",
            nullable: false,
            isBytes: false,
            hasFloat: false,
            jsonKind: "boolean",
            hasValidateMethod: false,
          };
        }
        if (typeof ref.value === "number") {
          const text = ref.numericText ?? String(ref.value);
          if (/^-?\d+$/.test(text)) {
            const n = BigInt(text);
            if (n >= -9223372036854775808n && n <= 9223372036854775807n) {
              return {
                rustType: "i64",
                nullable: false,
                isBytes: false,
                hasFloat: false,
                jsonKind: "number",
                hasValidateMethod: false,
              };
            }
            this.usesBigInt = true;
            return {
              rustType: "self::runtime::BigInt",
              nullable: false,
              isBytes: false,
              hasFloat: false,
              jsonKind: "number",
              hasValidateMethod: false,
            };
          }
          return {
            rustType: "f64",
            nullable: false,
            isBytes: false,
            hasFloat: true,
            jsonKind: "number",
            hasValidateMethod: false,
          };
        }
        return {
          rustType: "::std::string::String",
          nullable: false,
          isBytes: false,
          hasFloat: false,
          jsonKind: "string",
          hasValidateMethod: false,
        };
      }
      case "array": {
        const elem = this.map(ref.of, `${contextName}[]`);
        const elemRust = elem.nullable ? `::std::option::Option<${elem.rustType}>` : elem.rustType;
        if (ref.delimiter) {
          const itemParse = this.textParseExpr(ref.of, "s");
          const itemFormat = this.textFormatExpr(ref.of, "v");
          return {
            rustType: `::std::vec::Vec<${elemRust}>`,
            nullable: false,
            isBytes: false,
            hasFloat: elem.hasFloat,
            wireEncoding: {
              kind: "delimited-array",
              delimiter: ref.delimiter,
              itemType: elemRust,
              itemParse,
              itemFormat,
            },
            jsonKind: "string",
            hasValidateMethod: false,
          };
        }
        const elemKind = collectionWireKind(elem.wireEncoding);
        return {
          rustType: `::std::vec::Vec<${elemRust}>`,
          nullable: false,
          isBytes: false,
          hasFloat: elem.hasFloat,
          ...(elemKind
            ? {
                wireEncoding: {
                  kind: "vec" as const,
                  elem: elemKind,
                  elemType: elem.rustType,
                  elemNullable: elem.nullable,
                },
              }
            : {}),
          jsonKind: "array",
          hasValidateMethod: false,
        };
      }
      case "map": {
        const val = this.map(ref.of, `${contextName}{}`);
        const valRust = val.nullable ? `::std::option::Option<${val.rustType}>` : val.rustType;
        const valKind = collectionWireKind(val.wireEncoding);
        return {
          rustType: `::std::collections::BTreeMap<::std::string::String, ${valRust}>`,
          nullable: false,
          isBytes: false,
          hasFloat: val.hasFloat,
          ...(valKind
            ? {
                wireEncoding: {
                  kind: "map" as const,
                  val: valKind,
                  valType: val.rustType,
                  valNullable: val.nullable,
                },
              }
            : {}),
          jsonKind: "object",
          hasValidateMethod: false,
        };
      }
      case "named": {
        const info = this.named.get(ref.id);
        if (!info) {
          throw new Unsupported(`unresolved type '${ref.id}'`);
        }
        if (info.externalType) {
          return {
            rustType: info.externalType,
            nullable: false,
            isBytes: false,
            hasFloat: false,
            jsonKind: this.jsonKind(ref),
            hasValidateMethod: false,
          };
        }
        let rustType = info.subModule ? `self::${info.subModule}::${info.name}` : `self::${info.name}`;
        let hasFloat = info.kind === "enum" && (info.enumKind === "float" || info.enumKind === "mixed");
        if (ref.args?.length) {
          const mappedArgs = ref.args.map((a, idx) => {
            const m = this.map(a, `${contextName}<${idx}>`);
            if (m.hasFloat) hasFloat = true;
            return m.nullable ? `::std::option::Option<${m.rustType}>` : m.rustType;
          });
          rustType = `${rustType}<${mappedArgs.join(", ")}>`;
        }
        return {
          rustType,
          nullable: false,
          isBytes: false,
          hasFloat,
          jsonKind: this.jsonKind(ref),
          hasValidateMethod:
            info.kind === "struct" ||
            info.kind === "discriminated-base" ||
            info.kind === "union" ||
            info.kind === "tuple",
        };
      }
      case "scalar":
        return this.mapScalar(ref.name, contextName, ref.custom, ref.encoding, ref.wireEncoding);
    }
  }

  private mapScalar(
    name: string,
    contextName: string,
    custom?: CustomScalarIR,
    encoding?: "string",
    wireEncoding?: WireEncodingIR,
  ): MappedType {
    const ext = this.externalType(custom?.decorators);
    if (ext) {
      return {
        rustType: ext,
        nullable: false,
        isBytes: false,
        hasFloat: false,
        jsonKind: "string",
        hasValidateMethod: false,
      };
    }

    const strEnc = encoding === "string" || custom?.encoding === "string";
    const we = wireEncoding ?? custom?.wireEncoding;

    // Handle wire encodings
    if (we) {
      const weName = we.name.toLowerCase();
      if (weName === "string") {
        // Handled by strEnc below
      } else if (weName === "base64url") {
        return {
          rustType: "::std::vec::Vec<u8>",
          nullable: false,
          isBytes: true,
          hasFloat: false,
          wireEncoding: { kind: "base64url" },
          jsonKind: "string",
          hasValidateMethod: false,
        };
      } else if (weName === "base64") {
        return {
          rustType: "::std::vec::Vec<u8>",
          nullable: false,
          isBytes: true,
          hasFloat: false,
          wireEncoding: { kind: "base64" },
          jsonKind: "string",
          hasValidateMethod: false,
        };
      } else if (weName === "rfc7231") {
        if (this.dateTimeMode === "chrono") {
          this.usesChrono = true;
          return {
            rustType: "::chrono::DateTime<::chrono::Utc>",
            nullable: false,
            isBytes: false,
            hasFloat: false,
            wireEncoding: { kind: "http-date", chrono: true },
            jsonKind: "string",
            hasValidateMethod: false,
          };
        }
        return {
          rustType: "::std::string::String",
          nullable: false,
          isBytes: false,
          hasFloat: false,
          wireEncoding: { kind: "http-date", chrono: false },
          jsonKind: "string",
          hasValidateMethod: false,
        };
      } else if (weName === "rfc3339") {
        return this.mapDateTime(name);
      } else if (weName === "unixtimestamp") {
        const rustInt = this.unixRustInt(we.type);
        if (this.dateTimeMode === "chrono") {
          this.usesChrono = true;
          return {
            rustType: "::chrono::DateTime<::chrono::Utc>",
            nullable: false,
            isBytes: false,
            hasFloat: false,
            wireEncoding: { kind: "unix-int", rustType: rustInt, chrono: true },
            jsonKind: "number",
            hasValidateMethod: false,
          };
        }
        return {
          rustType: rustInt,
          nullable: false,
          isBytes: false,
          hasFloat: false,
          jsonKind: "number",
          hasValidateMethod: false,
        };
      } else if (weName === "seconds" || weName === "milliseconds") {
        const numType = this.durationNumType(we.type);
        const isFloat = numType === "f32" || numType === "f64";
        return {
          rustType: numType,
          nullable: false,
          isBytes: false,
          hasFloat: isFloat,
          wireEncoding:
            weName === "seconds"
              ? { kind: "duration-seconds", rustType: numType }
              : { kind: "duration-milliseconds", rustType: numType },
          jsonKind: "number",
          hasValidateMethod: false,
        };
      } else if (weName === "iso8601") {
        return {
          rustType: "::std::string::String",
          nullable: false,
          isBytes: false,
          hasFloat: false,
          jsonKind: "string",
          hasValidateMethod: false,
        };
      } else {
        // Unrecognized encoding: warn and fall back to default representation
        reportDiagnostic(this.program, {
          code: "unsupported-encoding",
          format: { encoding: we.name, target: contextName },
          target: NoTarget,
        });
      }
    }

    switch (name) {
      case "boolean":
        return {
          rustType: "bool",
          nullable: false,
          isBytes: false,
          hasFloat: false,
          ...(strEnc ? { wireEncoding: { kind: "string-bool" as const } } : {}),
          jsonKind: strEnc ? "string" : "boolean",
          hasValidateMethod: false,
        };
      case "bytes":
        return {
          rustType: "::std::vec::Vec<u8>",
          nullable: false,
          isBytes: true,
          hasFloat: false,
          wireEncoding: { kind: "base64" },
          jsonKind: "string",
          hasValidateMethod: false,
        };
      case "int8":
        return this.intType("i8", strEnc);
      case "int16":
        return this.intType("i16", strEnc);
      case "int32":
        return this.intType("i32", strEnc);
      case "int64":
      case "safeint":
        return this.intType("i64", strEnc);
      case "uint8":
        return this.intType("u8", strEnc);
      case "uint16":
        return this.intType("u16", strEnc);
      case "uint32":
        return this.intType("u32", strEnc);
      case "uint64":
        return this.intType("u64", strEnc);
      case "integer":
        this.usesBigInt = true;
        return {
          rustType: "self::runtime::BigInt",
          nullable: false,
          isBytes: false,
          hasFloat: false,
          ...(strEnc ? { wireEncoding: { kind: "string-bigint" as const } } : {}),
          jsonKind: strEnc ? "string" : "number",
          hasValidateMethod: false,
        };
      case "float32":
        return this.floatType("f32", strEnc);
      case "float64":
      case "float":
        return this.floatType("f64", strEnc);
      case "decimal":
      case "decimal128":
      case "numeric":
        this.usesDecimal = true;
        return {
          rustType: "self::runtime::Decimal",
          nullable: false,
          isBytes: false,
          hasFloat: false,
          ...(strEnc ? { wireEncoding: { kind: "string-decimal" as const } } : {}),
          jsonKind: strEnc ? "string" : "number",
          hasValidateMethod: false,
        };
      case "utcDateTime":
      case "offsetDateTime":
      case "plainDate":
      case "plainTime":
        return this.mapDateTime(name);
      case "duration":
        return {
          rustType: "::std::string::String",
          nullable: false,
          isBytes: false,
          hasFloat: false,
          jsonKind: "string",
          hasValidateMethod: false,
        };
      case "string":
      case "url":
      default: {
        if (this.uuidMode === "uuid" && custom?.format === "uuid") {
          this.usesUuid = true;
          return {
            rustType: "::uuid::Uuid",
            nullable: false,
            isBytes: false,
            hasFloat: false,
            jsonKind: "string",
            hasValidateMethod: false,
          };
        }
        return {
          rustType: "::std::string::String",
          nullable: false,
          isBytes: false,
          hasFloat: false,
          jsonKind: "string",
          hasValidateMethod: false,
        };
      }
    }
  }

  private mapDateTime(name: string): MappedType {
    if (this.dateTimeMode === "chrono") {
      this.usesChrono = true;
      const rustType =
        name === "utcDateTime"
          ? "::chrono::DateTime<::chrono::Utc>"
          : name === "offsetDateTime"
            ? "::chrono::DateTime<::chrono::FixedOffset>"
            : name === "plainDate"
              ? "::chrono::NaiveDate"
              : "::chrono::NaiveTime";
      return {
        rustType,
        nullable: false,
        isBytes: false,
        hasFloat: false,
        jsonKind: "string",
        hasValidateMethod: false,
      };
    }
    return {
      rustType: "::std::string::String",
      nullable: false,
      isBytes: false,
      hasFloat: false,
      jsonKind: "string",
      hasValidateMethod: false,
    };
  }

  private intType(rustType: string, strEnc: boolean): MappedType {
    return {
      rustType,
      nullable: false,
      isBytes: false,
      hasFloat: false,
      ...(strEnc ? { wireEncoding: { kind: "string-int" as const, rustType } } : {}),
      jsonKind: strEnc ? "string" : "number",
      hasValidateMethod: false,
    };
  }

  private floatType(rustType: string, strEnc: boolean): MappedType {
    return {
      rustType,
      nullable: false,
      isBytes: false,
      hasFloat: true,
      ...(strEnc ? { wireEncoding: { kind: "string-float" as const, rustType } } : {}),
      jsonKind: strEnc ? "string" : "number",
      hasValidateMethod: false,
    };
  }

  private unixRustInt(encodedType: string): string {
    switch (encodedType) {
      case "int32":
        return "i32";
      case "uint32":
        return "u32";
      case "uint64":
        return "u64";
      default:
        return "i64";
    }
  }

  private durationNumType(encodedType: string): string {
    switch (encodedType) {
      case "int32":
        return "i32";
      case "int64":
        return "i64";
      case "uint32":
        return "u32";
      case "uint64":
        return "u64";
      case "float32":
        return "f32";
      case "float64":
      case "float":
        return "f64";
      default:
        return "i64";
    }
  }

  /** Generates Rust validation statements operating on `v: &InnerType` and `path: &str`. */
  checksFor(ref: TypeRef, constraints?: ConstraintsIR, mapped?: MappedType): string[] {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    const m = mapped ?? this.map(inner, "value");
    const checks: string[] = [];

    // Literal exact check
    if (inner.kind === "literal" && inner.value !== null) {
      if (typeof inner.value === "string") {
        checks.push(
          `if v.as_str() != ${rustString(inner.value)} { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, ${rustString(`must equal ${JSON.stringify(inner.value)}`)})); }`,
        );
      } else if (typeof inner.value === "boolean") {
        checks.push(
          `if *v != ${inner.value} { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, ${rustString(`must equal ${inner.value}`)})); }`,
        );
      } else if (typeof inner.value === "number") {
        const text = inner.numericText ?? String(inner.value);
        if (m.rustType === "self::runtime::BigInt") {
          checks.push(
            `if v.as_str() != ${rustString(text)} { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, ${rustString(`must equal ${text}`)})); }`,
          );
        } else if (m.rustType === "f64") {
          checks.push(
            `if (*v - ${formatFloat(inner.value)}).abs() > f64::EPSILON { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, ${rustString(`must equal ${text}`)})); }`,
          );
        } else {
          checks.push(
            `if *v != ${text}_${m.rustType} { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, ${rustString(`must equal ${text}`)})); }`,
          );
        }
      }
    }

    const effective = this.mergeConstraints(inner, constraints);
    if (!effective) return checks;

    // String length & pattern
    if (m.rustType === "::std::string::String") {
      if (effective.minLength !== undefined) {
        checks.push(
          `if v.chars().count() < ${effective.minLength} { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, "length must be >= ${effective.minLength}")); }`,
        );
      }
      if (effective.maxLength !== undefined) {
        checks.push(
          `if v.chars().count() > ${effective.maxLength} { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, "length must be <= ${effective.maxLength}")); }`,
        );
      }
      if (effective.pattern !== undefined) {
        this.usesRegex = true;
        checks.push(
          `if !self::runtime::matches_pattern(${rustString(effective.pattern)}, v.as_str()) { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, ${rustString(`must match pattern ${effective.pattern}`)})); }`,
        );
      }
    }

    // Array / Vec item count
    if (inner.kind === "array") {
      if (effective.minItems !== undefined) {
        checks.push(
          `if v.len() < ${effective.minItems} { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, "must have at least ${effective.minItems} items")); }`,
        );
      }
      if (effective.maxItems !== undefined) {
        checks.push(
          `if v.len() > ${effective.maxItems} { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, "must have at most ${effective.maxItems} items")); }`,
        );
      }
    }

    // Numeric bounds
    const bounds: {
      key: "minValue" | "maxValue" | "minValueExclusive" | "maxValueExclusive";
      op: string;
      label: string;
    }[] = [
      { key: "minValue", op: "<", label: ">=" },
      { key: "maxValue", op: ">", label: "<=" },
      { key: "minValueExclusive", op: "<=", label: ">" },
      { key: "maxValueExclusive", op: ">=", label: "<" },
    ];
    for (const b of bounds) {
      const exactText = effective.numericBounds?.[b.key];
      const numVal = effective[b.key];
      const rawText = exactText ?? (numVal !== undefined ? String(numVal) : undefined);
      if (rawText === undefined) continue;

      if (m.rustType === "self::runtime::BigInt") {
        checks.push(
          `if self::runtime::cmp_bigint_str(v.as_str(), ${rustString(rawText)}) ${b.op} ::std::cmp::Ordering::Equal { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, ${rustString(`must be ${b.label} ${rawText}`)})); }`,
        );
      } else if (m.rustType === "self::runtime::Decimal") {
        checks.push(
          `if self::runtime::cmp_decimal_str(v.as_str(), ${rustString(rawText)}) ${b.op} ::std::cmp::Ordering::Equal { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, ${rustString(`must be ${b.label} ${rawText}`)})); }`,
        );
      } else if (
        m.rustType === "i8" ||
        m.rustType === "i16" ||
        m.rustType === "i32" ||
        m.rustType === "i64" ||
        m.rustType === "u8" ||
        m.rustType === "u16" ||
        m.rustType === "u32" ||
        m.rustType === "u64"
      ) {
        if (/^-?\d+$/.test(rawText)) {
          checks.push(
            `if (*v as i128) ${b.op} (${rawText}_i128) { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, ${rustString(`must be ${b.label} ${rawText}`)})); }`,
          );
        } else {
          checks.push(
            `if (*v as f64) ${b.op} ${formatFloat(Number(rawText))} { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, ${rustString(`must be ${b.label} ${rawText}`)})); }`,
          );
        }
      } else if (m.rustType === "f32" || m.rustType === "f64") {
        const lit = formatFloat(Number(rawText));
        checks.push(
          `if (*v as f64) ${b.op} ${lit} { return ::std::result::Result::Err(self::runtime::ValidationError::new(path, ${rustString(`must be ${b.label} ${rawText}`)})); }`,
        );
      }
    }

    return checks;
  }

  /** Generates a Rust statement validating nested values inside `v` (models, arrays, maps). */
  nestedValidateExpr(ref: TypeRef, vExpr = "v", pathExpr = "path"): string | undefined {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    if (inner.kind === "named") {
      const info = this.named.get(inner.id);
      if (
        info &&
        !info.externalType &&
        (info.kind === "struct" || info.kind === "discriminated-base" || info.kind === "union" || info.kind === "tuple")
      ) {
        return `${vExpr}.validate_at(${pathExpr})?;`;
      }
      return undefined;
    }
    if (inner.kind === "array") {
      const elemInner = inner.of.kind === "nullable" ? inner.of.of : inner.of;
      const elemNullable = inner.of.kind === "nullable";
      const elemChecks = this.checksFor(elemInner);
      const elemNested = this.nestedValidateExpr(elemInner, "item", "&item_path");
      if (elemChecks.length === 0 && !elemNested) return undefined;
      const bodyLines = [
        ...elemChecks.map((c) => c.replaceAll(/\bv\b/g, "item").replaceAll(/\bpath\b/g, "&item_path")),
        ...(elemNested ? [elemNested] : []),
      ];
      if (elemNullable) {
        return `for (idx, opt_item) in (${vExpr}).iter().enumerate() { if let ::std::option::Option::Some(item) = opt_item { let item_path = format!("{}[{}]", ${pathExpr}, idx); ${bodyLines.join(" ")} } }`;
      }
      return `for (idx, item) in (${vExpr}).iter().enumerate() { let item_path = format!("{}[{}]", ${pathExpr}, idx); ${bodyLines.join(" ")} }`;
    }
    if (inner.kind === "map") {
      const valInner = inner.of.kind === "nullable" ? inner.of.of : inner.of;
      const valNullable = inner.of.kind === "nullable";
      const valChecks = this.checksFor(valInner);
      const valNested = this.nestedValidateExpr(valInner, "val", "&entry_path");
      if (valChecks.length === 0 && !valNested) return undefined;
      const bodyLines = [
        ...valChecks.map((c) => c.replaceAll(/\bv\b/g, "val").replaceAll(/\bpath\b/g, "&entry_path")),
        ...(valNested ? [valNested] : []),
      ];
      if (valNullable) {
        return `for (k, opt_val) in (${vExpr}).iter() { if let ::std::option::Option::Some(val) = opt_val { let entry_path = format!("{}.{}", ${pathExpr}, k); ${bodyLines.join(" ")} } }`;
      }
      return `for (k, val) in (${vExpr}).iter() { let entry_path = format!("{}.{}", ${pathExpr}, k); ${bodyLines.join(" ")} }`;
    }
    return undefined;
  }

  private mergeConstraints(ref: TypeRef, prop?: ConstraintsIR): ConstraintsIR | undefined {
    const scalar = ref.kind === "scalar" ? ref.custom?.constraints : undefined;
    if (!scalar && !prop) return undefined;
    return {
      ...scalar,
      ...prop,
      ...(scalar?.numericBounds || prop?.numericBounds
        ? { numericBounds: { ...scalar?.numericBounds, ...prop?.numericBounds } }
        : {}),
      ...(scalar?.scalarBounds || prop?.scalarBounds
        ? { scalarBounds: { ...scalar?.scalarBounds, ...prop?.scalarBounds } }
        : {}),
    };
  }

  /** Converts a TypeSpec default value into a Rust expression of the mapped inner type. */
  defaultExpr(ref: TypeRef, value: unknown, mapped: MappedType): string | undefined {
    if (value === undefined || value === null) return undefined;
    const inner = ref.kind === "nullable" ? ref.of : ref;

    if (inner.kind === "named") {
      const info = this.named.get(inner.id);
      if (info?.kind === "enum") {
        if (value instanceof ExactNumericDefault) {
          return `${mapped.rustType}::from_wire_text(${rustString(value.text)}).expect("valid default enum")`;
        }
        const typeIR = this.typesById.get(inner.id);
        if (typeIR?.kind === "enum" && (typeof value === "string" || typeof value === "number")) {
          const member = typeIR.members.find((m) => m.value === value || String(m.value) === String(value));
          if (member) {
            return `${mapped.rustType}::from_wire_value(&::serde_json::json!(${JSON.stringify(member.value)})).expect("valid default enum")`;
          }
        }
      }
      if (info?.kind === "open-enum" && typeof value === "string") {
        return `${mapped.rustType}::from(${rustString(value)})`;
      }
      return undefined;
    }

    if (value instanceof ExactNumericDefault) {
      const text = value.text;
      if (mapped.rustType === "self::runtime::BigInt") {
        return `self::runtime::BigInt::new(${rustString(text)})`;
      }
      if (mapped.rustType === "self::runtime::Decimal") {
        return `self::runtime::Decimal::new(${rustString(text)})`;
      }
      if (mapped.rustType === "f32" || mapped.rustType === "f64") {
        return `${formatFloat(Number(text))}_${mapped.rustType}`;
      }
      if (/^-?\d+$/.test(text)) {
        return `${text}_${mapped.rustType}`;
      }
      return undefined;
    }

    if (typeof value === "boolean" && mapped.rustType === "bool") {
      return value ? "true" : "false";
    }
    if (typeof value === "string") {
      if (mapped.rustType === "::std::string::String") return `::std::string::String::from(${rustString(value)})`;
      if (mapped.rustType === "self::runtime::BigInt") return `self::runtime::BigInt::new(${rustString(value)})`;
      if (mapped.rustType === "self::runtime::Decimal") return `self::runtime::Decimal::new(${rustString(value)})`;
      if (mapped.rustType === "::uuid::Uuid")
        return `::uuid::Uuid::parse_str(${rustString(value)}).expect("valid uuid default")`;
      return undefined;
    }
    if (typeof value === "number") {
      if (mapped.rustType === "self::runtime::BigInt")
        return `self::runtime::BigInt::new(${rustString(String(value))})`;
      if (mapped.rustType === "self::runtime::Decimal")
        return `self::runtime::Decimal::new(${rustString(String(value))})`;
      if (mapped.rustType === "f32" || mapped.rustType === "f64") return `${formatFloat(value)}_${mapped.rustType}`;
      if (
        mapped.rustType === "i8" ||
        mapped.rustType === "i16" ||
        mapped.rustType === "i32" ||
        mapped.rustType === "i64" ||
        mapped.rustType === "u8" ||
        mapped.rustType === "u16" ||
        mapped.rustType === "u32" ||
        mapped.rustType === "u64"
      ) {
        return `${Math.trunc(value)}_${mapped.rustType}`;
      }
    }
    return undefined;
  }

  /** Rust expression converting `&T` (bound as `vVar`) into `String` for HTTP path/query/header/cookie parameters. */
  textFormatExpr(ref: TypeRef, vVar = "v", modelsPrefix = "self"): string {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    const m = this.map(inner, "param");
    const rt = `${modelsPrefix}::runtime`;
    if (m.wireEncoding) {
      switch (m.wireEncoding.kind) {
        case "base64":
          return `${rt}::base64_encode(${vVar})`;
        case "base64url":
          return `${rt}::base64url_encode(${vVar})`;
        case "http-date":
          return m.wireEncoding.chrono ? `${rt}::format_http_date(${vVar})` : `(${vVar}).clone()`;
        case "unix-int":
          return m.wireEncoding.chrono ? `(${vVar}).timestamp().to_string()` : `(${vVar}).to_string()`;
        case "string-int":
        case "string-float":
        case "string-bool":
        case "duration-seconds":
        case "duration-milliseconds":
          return `(${vVar}).to_string()`;
        case "string-bigint":
        case "string-decimal":
          return `(${vVar}).as_str().to_string()`;
        case "delimited-array":
          return `(${vVar}).iter().map(|v| ${m.wireEncoding.itemFormat}).collect::<::std::vec::Vec<_>>().join(${rustString(m.wireEncoding.delimiter)})`;
        case "vec":
        case "map":
          return `::serde_json::to_string(${vVar}).unwrap_or_default()`;
      }
    }
    if (inner.kind === "named") {
      const info = this.named.get(inner.id);
      if (info?.kind === "enum" || info?.kind === "open-enum") {
        return `(${vVar}).to_wire_text()`;
      }
      return `::serde_json::to_string(${vVar}).unwrap_or_default()`;
    }
    if (inner.kind === "scalar") {
      if (inner.name === "bytes") return `${rt}::base64_encode(${vVar})`;
      if (inner.name === "utcDateTime" && this.dateTimeMode === "chrono") return `(${vVar}).to_rfc3339()`;
      if (inner.name === "offsetDateTime" && this.dateTimeMode === "chrono") return `(${vVar}).to_rfc3339()`;
      if (inner.name === "plainDate" && this.dateTimeMode === "chrono")
        return `(${vVar}).format("%Y-%m-%d").to_string()`;
      if (inner.name === "plainTime" && this.dateTimeMode === "chrono")
        return `(${vVar}).format("%H:%M:%S").to_string()`;
      if (
        inner.name === "integer" ||
        inner.name === "decimal" ||
        inner.name === "decimal128" ||
        inner.name === "numeric"
      ) {
        return `(${vVar}).as_str().to_string()`;
      }
      return `(${vVar}).to_string()`;
    }
    if (inner.kind === "literal") return `(${vVar}).to_string()`;
    if (inner.kind === "map" || inner.kind === "array" || inner.kind === "unknown") {
      return `::serde_json::to_string(${vVar}).unwrap_or_default()`;
    }
    return `(${vVar}).to_string()`;
  }

  /** Rust expression parsing `&str` (bound as `sVar`) into `Result<T, String>`. */
  textParseExpr(ref: TypeRef, sVar = "s", modelsPrefix = "self"): string {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    const m = this.map(inner, "param");
    const rustType = qualifySelf(m.rustType, modelsPrefix);
    const rt = `${modelsPrefix}::runtime`;

    if (m.wireEncoding) {
      switch (m.wireEncoding.kind) {
        case "base64":
          return `${rt}::base64_decode(${sVar})`;
        case "base64url":
          return `${rt}::base64url_decode(${sVar})`;
        case "http-date":
          return m.wireEncoding.chrono
            ? `${rt}::parse_http_date(${sVar})`
            : `::std::result::Result::<::std::string::String, ::std::string::String>::Ok((${sVar}).to_string())`;
        case "unix-int":
          return m.wireEncoding.chrono
            ? `(${sVar}).parse::<i64>().map_err(|e| e.to_string()).and_then(|ts| ::chrono::DateTime::from_timestamp(ts, 0).ok_or_else(|| "invalid unix timestamp".to_string()))`
            : `(${sVar}).parse::<${m.wireEncoding.rustType}>().map_err(|e| e.to_string())`;
        case "string-int":
        case "string-float":
        case "string-bool":
        case "duration-seconds":
        case "duration-milliseconds":
          return `(${sVar}).parse::<${rustType}>().map_err(|e| e.to_string())`;
        case "string-bigint":
          return `${rt}::BigInt::parse(${sVar})`;
        case "string-decimal":
          return `${rt}::Decimal::parse(${sVar})`;
        case "delimited-array":
          return `(${sVar}).split(${rustString(m.wireEncoding.delimiter)}).map(|s| ${m.wireEncoding.itemParse}).collect::<::std::result::Result<::std::vec::Vec<_>, ::std::string::String>>()`;
        case "vec":
        case "map":
          return `::serde_json::from_str::<${rustType}>(${sVar}).map_err(|e| e.to_string())`;
      }
    }
    if (inner.kind === "named") {
      const info = this.named.get(inner.id);
      if (info?.kind === "enum" || info?.kind === "open-enum") {
        return `${rustType}::from_wire_text(${sVar})`;
      }
      return `::serde_json::from_str::<${rustType}>(${sVar}).map_err(|e| e.to_string())`;
    }
    if (inner.kind === "scalar") {
      if (inner.name === "bytes") return `${rt}::base64_decode(${sVar})`;
      if (inner.name === "integer") return `${rt}::BigInt::parse(${sVar})`;
      if (inner.name === "decimal" || inner.name === "decimal128" || inner.name === "numeric") {
        return `${rt}::Decimal::parse(${sVar})`;
      }
      if (inner.name === "utcDateTime" && this.dateTimeMode === "chrono") {
        return `::chrono::DateTime::parse_from_rfc3339(${sVar}).map(|d| d.with_timezone(&::chrono::Utc)).map_err(|e| e.to_string())`;
      }
      if (inner.name === "offsetDateTime" && this.dateTimeMode === "chrono") {
        return `::chrono::DateTime::parse_from_rfc3339(${sVar}).map_err(|e| e.to_string())`;
      }
      if (inner.name === "plainDate" && this.dateTimeMode === "chrono") {
        return `::chrono::NaiveDate::parse_from_str(${sVar}, "%Y-%m-%d").map_err(|e| e.to_string())`;
      }
      if (inner.name === "plainTime" && this.dateTimeMode === "chrono") {
        return `::chrono::NaiveTime::parse_from_str(${sVar}, "%H:%M:%S%.f").or_else(|_| ::chrono::NaiveTime::parse_from_str(${sVar}, "%H:%M:%S")).map_err(|e| e.to_string())`;
      }
      if (rustType === "::std::string::String") {
        return `::std::result::Result::<::std::string::String, ::std::string::String>::Ok((${sVar}).to_string())`;
      }
      if (rustType === "::uuid::Uuid") return `::uuid::Uuid::parse_str(${sVar}).map_err(|e| e.to_string())`;
      return `(${sVar}).parse::<${rustType}>().map_err(|e| e.to_string())`;
    }
    if (inner.kind === "literal") {
      if (rustType === "::std::string::String") {
        return `::std::result::Result::<::std::string::String, ::std::string::String>::Ok((${sVar}).to_string())`;
      }
      if (rustType === `${rt}::BigInt`) return `${rt}::BigInt::parse(${sVar})`;
      return `(${sVar}).parse::<${rustType}>().map_err(|e| e.to_string())`;
    }
    if (inner.kind === "map" || inner.kind === "array" || inner.kind === "unknown") {
      return `::serde_json::from_str::<${rustType}>(${sVar}).map_err(|e| e.to_string())`;
    }
    return `::std::result::Result::<::std::string::String, ::std::string::String>::Ok((${sVar}).to_string())`;
  }
}

/** Replaces leading `self::` references with `prefix::` for client/server modules importing models. */
export function qualifySelf(rustType: string, modelsPrefix: string): string {
  if (modelsPrefix === "self") return rustType;
  return rustType.replaceAll(/\bself::/g, `${modelsPrefix}::`);
}

function formatFloat(n: number): string {
  const s = String(n);
  return s.includes(".") || s.includes("e") || s.includes("E") ? s : `${s}.0`;
}

function collectionWireKind(
  we?: RustWireEncoding,
): "base64" | "base64url" | "string-parse" | "string-bigint" | "string-decimal" | undefined {
  if (!we) return undefined;
  switch (we.kind) {
    case "base64":
      return "base64";
    case "base64url":
      return "base64url";
    case "string-int":
    case "string-float":
    case "string-bool":
      return "string-parse";
    case "string-bigint":
      return "string-bigint";
    case "string-decimal":
      return "string-decimal";
    case "http-date":
    case "unix-int":
    case "duration-seconds":
    case "duration-milliseconds":
    case "delimited-array":
    case "vec":
    case "map":
      return undefined;
  }
}
