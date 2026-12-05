import { getEncode, getTypeName, type ModelProperty, type Program, type Scalar } from "@typespec/compiler";
import { reportDiagnostic } from "../lib.js";
import { declaringEncodeTarget, stdScalarName } from "./type-helpers.js";
import type { TypeRef } from "./types.js";

/** Std roots `@encode(string)` turns into JSON strings (base-10 integers, decimal strings). */
const STRING_ENCODABLE = new Set(["int64", "uint64", "integer", "safeint", "decimal", "decimal128"]);

/** Encodings naming a scalar's default JSON form: accepted without a warning. */
const DEFAULT_ENCODINGS: Record<string, readonly string[]> = {
  utcDateTime: ["rfc3339"],
  offsetDateTime: ["rfc3339"],
  duration: ["ISO8601"],
  bytes: ["base64"],
};

const WIRE_ENCODINGS: Record<string, readonly string[]> = {
  utcDateTime: ["rfc3339", "rfc7231", "unixTimestamp"],
  offsetDateTime: ["rfc3339", "rfc7231", "unixTimestamp"],
  duration: ["ISO8601", "seconds", "milliseconds"],
  bytes: ["base64", "base64url"],
};

const ARRAY_DELIMITERS: Record<string, string> = {
  pipeDelimited: "|",
  spaceDelimited: " ",
  commaDelimited: ",",
  newlineDelimited: "\n",
};

export interface EncodingOptions {
  wireEncodings?: boolean;
  stringEncodings?: boolean;
}

/** Resolves `@encode(...)` decorators on properties and scalars, reporting unsupported encodings once per declaration. */
export class EncodingResolver {
  private readonly reported = new Set<unknown>();

  constructor(
    private readonly program: Program,
    private readonly options: EncodingOptions,
  ) {}

  apply(ref: TypeRef, state: ModelProperty): TypeRef {
    const data = getEncode(this.program, state);
    if (!data) return ref;
    const target = ref.kind === "nullable" ? ref.of : ref;
    const arrayEncoding = data.encoding?.split(".").at(-1);
    if (
      this.options.wireEncodings &&
      target.kind === "array" &&
      arrayEncoding &&
      Object.hasOwn(ARRAY_DELIMITERS, arrayEncoding)
    ) {
      const encoded: TypeRef = { ...target, delimiter: ARRAY_DELIMITERS[arrayEncoding] };
      return ref.kind === "nullable" ? { kind: "nullable", of: encoded } : encoded;
    }
    if (target.kind !== "scalar") {
      this.reportUnsupported(state, data.encoding ?? "string");
      return ref;
    }
    const encoding = this.stringEncoding(state, target.name);
    const wireEncoding = this.wireEncoding(state, target.name);
    const encoded: TypeRef = {
      kind: "scalar",
      name: target.name,
      ...(target.custom ? { custom: target.custom } : {}),
      ...(encoding ? { encoding } : {}),
      ...(wireEncoding ? { wireEncoding } : {}),
    };
    return ref.kind === "nullable" ? { kind: "nullable", of: encoded } : encoded;
  }

  /**
   * `"string"` for `@encode(string)` on a string-encodable number; undefined for none or a scalar's default JSON
   * encoding. Anything else is reported once per declaration and ignored.
   */
  stringEncoding(target: ModelProperty | Scalar, root: string): "string" | undefined {
    const data = getEncode(this.program, target);
    if (!data) return undefined;
    const encoding = data.encoding ?? "string";
    if (encoding === "string" && STRING_ENCODABLE.has(root)) return "string";
    if (DEFAULT_ENCODINGS[root]?.includes(encoding)) return undefined;
    if (this.wireEncoding(target, root)) return undefined;
    this.reportUnsupported(target, encoding);
    return undefined;
  }

  wireEncoding(target: ModelProperty | Scalar, root: string) {
    if (!this.options.wireEncodings && !this.options.stringEncodings) return undefined;
    const data = getEncode(this.program, target);
    if (!data) return undefined;
    const name = data.encoding ?? "string";
    if (name === "string" && (/^(u?int|integer|safeint|float|numeric|decimal)/.test(root) || root === "boolean")) {
      return STRING_ENCODABLE.has(root) ? undefined : { name, type: "string" };
    }
    if (!this.options.wireEncodings) return undefined;
    const supported = WIRE_ENCODINGS[root] ?? [];
    return supported.includes(name) ? { name, type: stdScalarName(data.type, this.options.wireEncodings) } : undefined;
  }

  reportUnsupported(source: ModelProperty | Scalar, encoding: string): void {
    const { key, target } = declaringEncodeTarget(source);
    if (this.reported.has(key)) return;
    this.reported.add(key);
    reportDiagnostic(this.program, {
      code: "unsupported-encoding",
      format: { encoding, where: getTypeName(source) },
      target,
    });
  }
}
