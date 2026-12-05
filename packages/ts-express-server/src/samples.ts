import type { ApiIR, ConstraintsIR, ModelIR, PropertyIR, TypeIR, TypeRef } from "@abhigyakrishna/tspgen-core";

type Env = ReadonlyMap<string, TypeRef>;

const NO_ENV: Env = new Map();

/** Thrown when a type has no finite sample (a required property of its own type) or no known one. */
class NoSample extends Error {}

/** Samples of types in their JSON wire form. */
export class Sampler {
  private readonly types: Map<string, TypeIR>;

  constructor(api: ApiIR) {
    this.types = new Map(api.types.map((t) => [t.id, t]));
  }

  /** A value of the type; undefined when there is none. */
  sample(ref: TypeRef, constraints?: ConstraintsIR): { value: unknown } | undefined {
    try {
      return { value: this.value(ref, constraints, NO_ENV, []) };
    } catch (error) {
      if (error instanceof NoSample) return undefined;
      throw error;
    }
  }

  private value(ref: TypeRef, constraints: ConstraintsIR | undefined, env: Env, stack: readonly string[]): unknown {
    switch (ref.kind) {
      case "nullable":
        try {
          return this.value(ref.of, constraints, env, stack);
        } catch (error) {
          if (error instanceof NoSample) return null;
          throw error;
        }
      case "literal":
        return ref.value;
      case "unknown":
        return {};
      case "file":
        throw new NoSample();
      case "typeParam": {
        const arg = env.get(ref.name);
        if (!arg) throw new NoSample();
        return this.value(arg, constraints, NO_ENV, stack);
      }
      case "map":
        try {
          return { key: this.value(ref.of, undefined, env, stack) };
        } catch (error) {
          if (error instanceof NoSample) return {};
          throw error;
        }
      case "array":
        return this.array(ref, constraints, env, stack);
      case "scalar":
        return sampleScalar(ref, { ...ref.custom?.constraints, ...constraints });
      case "named":
        return this.named(ref, env, stack);
    }
  }

  private array(
    ref: Extract<TypeRef, { kind: "array" }>,
    constraints: ConstraintsIR | undefined,
    env: Env,
    stack: readonly string[],
  ): unknown {
    const min = constraints?.minItems ?? 0;
    const count = Math.min(Math.max(1, min), constraints?.maxItems ?? Number.POSITIVE_INFINITY);
    let items: unknown[] = [];
    try {
      items = Array.from({ length: count }, () => this.value(ref.of, undefined, env, stack));
    } catch (error) {
      if (!(error instanceof NoSample) || min > 0) throw error;
    }
    return ref.delimiter === undefined ? items : items.map(String).join(ref.delimiter);
  }

  private named(ref: Extract<TypeRef, { kind: "named" }>, env: Env, stack: readonly string[]): unknown {
    const type = this.types.get(ref.id);
    if (!type || stack.includes(ref.id)) throw new NoSample();
    const inner = [...stack, ref.id];
    if (type.kind === "enum") return type.members[0]?.value;
    if (type.kind === "union") {
      for (const v of type.variants) {
        try {
          const value = this.value(v.type, undefined, env, inner);
          if (!type.discriminator) return value;
          const { property, envelope, envelopeProperty } = type.discriminator;
          const name = v.name ?? "";
          return envelope === "object"
            ? { [property]: name, [envelopeProperty]: value }
            : { [property]: name, ...(value as object) };
        } catch (error) {
          if (!(error instanceof NoSample)) throw error;
        }
      }
      throw new NoSample();
    }
    const args = new Map(
      (type.typeParameters ?? []).map((name, i): [string, TypeRef] => {
        const arg = ref.args?.[i] ?? { kind: "unknown" };
        return [name, arg.kind === "typeParam" ? (env.get(arg.name) ?? arg) : arg];
      }),
    );
    for (const [value, id] of Object.entries(type.discriminator?.mapping ?? {})) {
      if (id === type.id) continue;
      const found = { ...(this.named({ kind: "named", id }, env, inner) as object) } as Record<string, unknown>;
      found[this.discriminator(type)] = value;
      return found;
    }
    const value = this.model(type, args, inner);
    const own = Object.entries(type.discriminator?.mapping ?? {}).find(([, id]) => id === type.id);
    if (own) value[this.discriminator(type)] = own[0];
    return type.tuple ? Object.values(value) : value;
  }

  private discriminator(type: ModelIR): string {
    const name = type.discriminator!.property;
    return (
      this.chain(type)
        .flatMap((m) => m.properties)
        .find((p) => p.name === name)?.wireName ?? name
    );
  }

  private chain(model: ModelIR): ModelIR[] {
    const base = model.baseId === undefined ? undefined : this.types.get(model.baseId);
    return [...(base?.kind === "model" ? this.chain(base) : []), model];
  }

  private model(model: ModelIR, env: Env, stack: readonly string[]): Record<string, unknown> {
    const properties = new Map<string, PropertyIR>();
    for (const m of this.chain(model)) for (const p of m.properties) properties.set(p.name, p);
    const value: Record<string, unknown> = {};
    for (const p of properties.values()) {
      try {
        value[p.wireName] = this.value(p.type, p.constraints, env, stack);
      } catch (error) {
        if (!(error instanceof NoSample) || !p.optional) throw error;
      }
    }
    return value;
  }
}

function sampleScalar(ref: Extract<TypeRef, { kind: "scalar" }>, constraints: ConstraintsIR): unknown {
  const integer = /^(u?int(8|16|32|64)|integer|safeint)$/.test(ref.name);
  const number = () => sampleNumber(integer, constraints);
  switch (ref.wireEncoding?.name) {
    case "string":
      return ref.name === "boolean" ? "true" : String(number());
    case "rfc7231":
      return "Fri, 26 Aug 2022 14:38:00 GMT";
    case "unixTimestamp":
      return 1661524680;
    case "seconds":
    case "milliseconds":
      return 1;
    case "base64url":
      return "c2FtcGxl";
    case undefined:
      break;
  }
  if (ref.encoding === "string" || ref.name.startsWith("decimal")) return String(number());
  if (integer || /^(float(32|64)?|numeric)$/.test(ref.name)) return number();
  switch (ref.name) {
    case "boolean":
      return true;
    case "bytes":
      return "c2FtcGxl";
    case "utcDateTime":
    case "offsetDateTime":
      return "2024-01-01T00:00:00Z";
    case "plainDate":
      return "2024-01-01";
    case "plainTime":
      return "12:00:00";
    case "duration":
      return "PT1S";
    case "url":
      return "https://example.com/";
  }
  if (constraints.pattern === undefined && ref.custom?.format === "uuid") return "00000000-0000-4000-8000-000000000000";
  if (constraints.pattern === undefined && ref.custom?.format === "email") return "sample@example.com";
  return sampleString(constraints);
}

function sampleNumber(integer: boolean, c: ConstraintsIR): number {
  const step = integer ? 1 : 0.5;
  const low = c.minValue ?? (c.minValueExclusive === undefined ? undefined : c.minValueExclusive + step);
  const high = c.maxValue ?? (c.maxValueExclusive === undefined ? undefined : c.maxValueExclusive - step);
  let value = Math.max(1, low ?? 1);
  if (high !== undefined && value > high) value = high;
  if (low !== undefined && value < low) value = low + ((c.maxValueExclusive ?? high ?? low) - low) / 2;
  return integer ? Math.ceil(value) : value;
}

function sampleString(c: ConstraintsIR): string {
  const min = c.minLength ?? 0;
  const max = c.maxLength ?? Number.POSITIVE_INFINITY;
  if (c.pattern === undefined) {
    const text = "sample".repeat(Math.max(1, Math.ceil(min / 6)));
    return text.slice(0, Math.min(max, Math.max(6, min)));
  }
  let regex: RegExp;
  try {
    regex = new RegExp(c.pattern);
  } catch {
    throw new NoSample();
  }
  const candidates = [1, 2, 4, 8, 16, 32, 64].flatMap((repeat) => {
    const found = matching(c.pattern!, repeat);
    return found === undefined ? [] : [found];
  });
  const fits = [...candidates, ...candidates.map((t) => t.padEnd(min, "a"))].find(
    (t) => regex.test(t) && t.length >= min && t.length <= max,
  );
  if (fits === undefined) throw new NoSample();
  return fits;
}

/** A text a (simple) regular expression matches; `repeat`: how often open-ended quantifiers repeat. */
function matching(pattern: string, repeat: number): string | undefined {
  let i = 0;
  const alternatives = (): string => {
    let first: string | undefined;
    for (;;) {
      const text = sequence();
      first ??= text;
      if (pattern[i] !== "|") return first;
      i++;
    }
  };
  const sequence = (): string => {
    let out = "";
    while (i < pattern.length && pattern[i] !== "|" && pattern[i] !== ")") out += quantified(atom());
    return out;
  };
  const quantified = (text: string): string => {
    const match = /^(?:([*+?])|\{(\d+)(,?)(\d*)\})\??/.exec(pattern.slice(i));
    if (!match) return text;
    i += match[0].length;
    if (match[1] === "?") return "";
    if (match[1]) return text.repeat(match[1] === "*" ? repeat - 1 : repeat);
    const low = Number(match[2]);
    if (!match[3]) return text.repeat(low);
    return text.repeat(Math.max(low, Math.min(repeat, match[4] ? Number(match[4]) : repeat)));
  };
  const escape = (c: string): string => {
    if (c === "d") return "1";
    if (c === "w" || c === "S" || c === "D") return "a";
    if (c === "s") return " ";
    if (c === "b" || c === "B") return "";
    if (c === "W") return "-";
    if (/[a-zA-Z0-9]/.test(c)) throw new NoSample();
    return c;
  };
  const atom = (): string => {
    const c = pattern[i++];
    if (c === "^" || c === "$") return "";
    if (c === ".") return "a";
    if (c === "\\") return escape(pattern[i++] ?? "");
    if (c === "(") {
      const prefix = /^\?(?::|<[A-Za-z_]\w*>)/.exec(pattern.slice(i));
      if (prefix) i += prefix[0].length;
      else if (pattern[i] === "?") throw new NoSample();
      const text = alternatives();
      i++;
      return text;
    }
    if (c === "[") return characterClass();
    return c;
  };
  const characterClass = (): string => {
    const start = i;
    while (i < pattern.length && (pattern[i] !== "]" || i === start)) i += pattern[i] === "\\" ? 2 : 1;
    const source = `[${pattern.slice(start, i)}]`;
    i++;
    const regex = new RegExp(source);
    for (const c of "a1A-_. /@#:+") if (regex.test(c)) return c;
    for (let code = 33; code < 127; code++) if (regex.test(String.fromCharCode(code))) return String.fromCharCode(code);
    throw new NoSample();
  };
  try {
    const text = alternatives();
    return i >= pattern.length ? text : undefined;
  } catch {
    return undefined;
  }
}
