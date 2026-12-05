import type { ApiIR, ConstraintsIR, EnumIR, ModelIR, TypeRef, UnionIR } from "@abhigyakrishna/tspgen-core";

/** No schema-valid sample value could be made. */
export class NoSample extends Error {}

type Env = ReadonlyMap<string, TypeRef>;

const INTEGER = /^(u?int(8|16|32|64)|integer|safeint)$/;
const DATE = "2024-01-01T00:00:00Z";

/** Makes schema-valid sample values of types, as JSON text (exact for numbers JavaScript cannot represent). */
export class Samples {
  private readonly types: Map<string, ModelIR | EnumIR | UnionIR>;

  constructor(api: ApiIR) {
    this.types = new Map(api.types.map((t) => [t.id, t]));
  }

  json(ref: TypeRef, constraints?: ConstraintsIR, env: Env = new Map(), stack: readonly string[] = []): string {
    switch (ref.kind) {
      case "nullable":
        try {
          return this.json(ref.of, constraints, env, stack);
        } catch (error) {
          if (error instanceof NoSample) return "null";
          throw error;
        }
      case "typeParam": {
        const arg = env.get(ref.name);
        return arg ? this.json(arg, constraints, new Map(), stack) : '"sample"';
      }
      case "literal":
        return ref.numericText ?? JSON.stringify(ref.value);
      case "unknown":
        return "{}";
      case "file":
        throw new NoSample("a file inside JSON");
      case "array":
        return this.array(ref.of, constraints, env, stack);
      case "map":
        try {
          return `{"key":${this.json(ref.of, undefined, env, stack)}}`;
        } catch (error) {
          if (error instanceof NoSample) return "{}";
          throw error;
        }
      case "scalar":
        return this.scalar(ref, constraints);
      case "named":
        return this.named(ref, constraints, env, stack);
    }
  }

  private array(of: TypeRef, c: ConstraintsIR | undefined, env: Env, stack: readonly string[]): string {
    const count = Math.min(Math.max(1, c?.minItems ?? 0), c?.maxItems ?? Infinity);
    if (count === 0) return "[]";
    try {
      const item = this.json(of, undefined, env, stack);
      return `[${Array.from({ length: count }, () => item).join(",")}]`;
    } catch (error) {
      if (error instanceof NoSample && !c?.minItems) return "[]";
      throw error;
    }
  }

  private named(
    ref: Extract<TypeRef, { kind: "named" }>,
    constraints: ConstraintsIR | undefined,
    env: Env,
    stack: readonly string[],
  ): string {
    const type = this.types.get(ref.id);
    if (!type) throw new NoSample(`the unknown type '${ref.id}'`);
    if (type.kind === "enum") {
      const member = type.members[0];
      if (!member) throw new NoSample(`the empty enum '${ref.id}'`);
      return member.numericText ?? JSON.stringify(member.value);
    }
    if (type.kind === "union") return this.union(type, constraints, env, stack);
    const args = (ref.args ?? []).map((a) => substitute(a, env));
    return this.model(
      type,
      new Map((type.typeParameters ?? []).map((p, i) => [p, args[i] ?? { kind: "unknown" as const }])),
      stack,
    );
  }

  private union(u: UnionIR, constraints: ConstraintsIR | undefined, env: Env, stack: readonly string[]): string {
    const key = JSON.stringify(u.discriminator?.property ?? "");
    const reasons: string[] = [];
    for (const variant of u.variants) {
      try {
        const value = this.json(variant.type, constraints, env, [...stack]);
        const d = u.discriminator;
        if (!d) return value;
        const tag = JSON.stringify(variant.name ?? "");
        if (d.envelope === "object" || !value.startsWith("{"))
          return `{${key}:${tag},${JSON.stringify(d.envelopeProperty || "value")}:${value}}`;
        return value === "{}" ? `{${key}:${tag}}` : `{${key}:${tag},${value.slice(1)}`;
      } catch (error) {
        if (!(error instanceof NoSample)) throw error;
        reasons.push(error.message);
      }
    }
    throw new NoSample(reasons[0] ?? `the empty union '${u.id}'`);
  }

  private model(m: ModelIR, env: Env, stack: readonly string[]): string {
    if (stack.includes(m.id)) throw new NoSample(`'${m.id}', which requires itself`);
    const variants = Object.values(m.discriminator?.mapping ?? {}).filter((id) => id !== m.id);
    if (variants.length && m.discriminator) {
      let reason: NoSample | undefined;
      for (const id of variants) {
        const variant = this.types.get(id);
        if (variant?.kind !== "model") continue;
        try {
          return this.model(variant, new Map(), [...stack, m.id]);
        } catch (error) {
          if (!(error instanceof NoSample)) throw error;
          reason = error;
        }
      }
      throw reason ?? new NoSample(`'${m.id}', which has no variants`);
    }
    // A base is not a value of its own here: a variant may name the base's other variants.
    const inner = [...stack, m.id];
    const chain: ModelIR[] = [];
    for (let at: ModelIR | undefined = m; at && !chain.includes(at);) {
      chain.unshift(at);
      const base: ModelIR | EnumIR | UnionIR | undefined = at.baseId ? this.types.get(at.baseId) : undefined;
      at = base?.kind === "model" ? base : undefined;
    }
    if (m.tuple) return `[${m.properties.map((p) => this.json(p.type, p.constraints, env, inner)).join(",")}]`;
    const entries = new Map<string, string>();
    for (const level of chain) {
      for (const p of level.properties) {
        try {
          entries.set(p.name, `${JSON.stringify(p.wireName)}:${this.json(p.type, p.constraints, env, inner)}`);
        } catch (error) {
          if (!(error instanceof NoSample) || !p.optional) throw error;
        }
      }
    }
    return `{${[...entries.values()].join(",")}}`;
  }

  private scalar(ref: Extract<TypeRef, { kind: "scalar" }>, own: ConstraintsIR | undefined): string {
    const c: ConstraintsIR = { ...ref.custom?.constraints, ...own };
    const name = ref.name;
    const wire = ref.wireEncoding ?? ref.custom?.wireEncoding;
    const text = (ref.encoding ?? ref.custom?.encoding) === "string" || wire?.name === "string";
    const number = (value: string) => (text ? JSON.stringify(value) : value);
    if (INTEGER.test(name)) return number(integer(c).toString());
    if (/^(float|numeric|decimal)/.test(name)) return number(decimal(c));
    const bound = c.scalarBounds?.minValue ?? c.scalarBounds?.maxValue;
    const strict = c.scalarBounds?.minValueExclusive ?? c.scalarBounds?.maxValueExclusive;
    if (strict !== undefined) throw new NoSample(`an exclusive ${name} bound`);
    switch (name) {
      case "boolean":
        return text ? '"true"' : "true";
      case "bytes": {
        const data = Buffer.from("sample".padEnd(c.minLength ?? 0, "x").slice(0, c.maxLength));
        return JSON.stringify(data.toString(wire?.name === "base64url" ? "base64url" : "base64"));
      }
      case "utcDateTime":
      case "offsetDateTime": {
        const value = bound ?? DATE;
        if (wire?.name === "rfc7231") return JSON.stringify(new Date(value).toUTCString());
        if (wire?.name === "unixTimestamp") return String(Math.floor(Date.parse(value) / 1000));
        return JSON.stringify(value);
      }
      case "plainDate":
        return JSON.stringify(bound ?? "2024-01-01");
      case "plainTime":
        return JSON.stringify(bound ?? "12:00:00");
      case "duration":
        if (wire && wire.name !== "ISO8601" && bound !== undefined) throw new NoSample("a bounded, encoded duration");
        if (wire?.name === "seconds") return "60";
        if (wire?.name === "milliseconds") return "60000";
        return JSON.stringify(bound ?? "PT1M");
      case "url":
        return JSON.stringify(sampleString(c, "https://example.com"));
      default: {
        const format = ref.custom?.format;
        const seed =
          format === "uuid"
            ? "6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70"
            : format === "email"
              ? "user@example.com"
              : "sample";
        return JSON.stringify(sampleString(c, seed));
      }
    }
  }
}

function substitute(ref: TypeRef, env: Env): TypeRef {
  switch (ref.kind) {
    case "typeParam":
      return env.get(ref.name) ?? ref;
    case "array":
    case "map":
    case "nullable":
      return { ...ref, of: substitute(ref.of, env) };
    case "named":
      return ref.args ? { ...ref, args: ref.args.map((a) => substitute(a, env)) } : ref;
    case "file":
    case "literal":
    case "scalar":
    case "unknown":
      return ref;
  }
}

function integer(c: ConstraintsIR): bigint {
  const nb = c.numericBounds ?? {};
  const bound = (text: string | undefined, value: number | undefined, up: boolean): bigint | undefined => {
    if (text !== undefined && /^-?\d+$/.test(text)) return BigInt(text);
    if (value === undefined) return undefined;
    return BigInt(up ? Math.ceil(value) : Math.floor(value));
  };
  const lows = [bound(nb.minValue, c.minValue, true), add(bound(nb.minValueExclusive, c.minValueExclusive, false), 1n)];
  const highs = [
    bound(nb.maxValue, c.maxValue, false),
    add(bound(nb.maxValueExclusive, c.maxValueExclusive, true), -1n),
  ];
  const low = lows
    .filter((v) => v !== undefined)
    .reduce<bigint | undefined>((a, b) => (a === undefined || b > a ? b : a), undefined);
  const high = highs
    .filter((v) => v !== undefined)
    .reduce<bigint | undefined>((a, b) => (a === undefined || b < a ? b : a), undefined);
  if (low !== undefined && high !== undefined && low > high) throw new NoSample("an empty integer range");
  if (low !== undefined && low > 1n) return low;
  return high !== undefined && high < 1n ? high : 1n;
}

function add(value: bigint | undefined, n: bigint): bigint | undefined {
  return value === undefined ? undefined : value + n;
}

function decimal(c: ConstraintsIR): string {
  const nb = c.numericBounds ?? {};
  const low = nb.minValue !== undefined ? Number(nb.minValue) : c.minValue;
  const high = nb.maxValue !== undefined ? Number(nb.maxValue) : c.maxValue;
  const above = nb.minValueExclusive !== undefined ? Number(nb.minValueExclusive) : c.minValueExclusive;
  const below = nb.maxValueExclusive !== undefined ? Number(nb.maxValueExclusive) : c.maxValueExclusive;
  const fits = (v: number) =>
    (low === undefined || v >= low) &&
    (high === undefined || v <= high) &&
    (above === undefined || v > above) &&
    (below === undefined || v < below);
  const from = Math.max(low ?? -Infinity, above ?? -Infinity);
  const to = Math.min(high ?? Infinity, below ?? Infinity);
  const candidates = [1.5, low, high, from + 1, to - 1, (from + to) / 2].filter(
    (v): v is number => v !== undefined && Number.isFinite(v),
  );
  const found = candidates.find(fits);
  if (found === undefined) throw new NoSample("an unusual numeric range");
  return String(found);
}

function sampleString(c: ConstraintsIR, seed: string): string {
  const min = c.minLength ?? 0;
  const max = c.maxLength ?? Infinity;
  if (c.pattern === undefined) return seed.length <= max ? seed.padEnd(min, "x") : seed.slice(0, max);
  let pattern: RegExp;
  try {
    pattern = new RegExp(c.pattern);
  } catch {
    throw new NoSample(`the pattern ${c.pattern}`);
  }
  const fits = (v: string) => v.length >= min && v.length <= max && pattern.test(v);
  if (fits(seed)) return seed;
  for (let extra = 0; extra <= Math.min(64, Math.max(8, min)); extra++) {
    const value = fromPattern(c.pattern, extra);
    for (const candidate of [value, value.padEnd(min, "x")]) if (fits(candidate)) return candidate;
  }
  throw new NoSample(`the pattern ${c.pattern}`);
}

/** A string matching a regular expression, repeating each quantified item up to `extra` times more than required. */
export function fromPattern(pattern: string, extra: number): string {
  let at = 0;
  const unsupported = () => new NoSample(`the pattern ${pattern}`);
  const classOf = (escape: string): string | undefined => ({ d: "0", w: "a", s: " ", D: "a", W: "-", S: "a" })[escape];
  const character = (escape: string): string => {
    if (/[1-9pPkbBux]/.test(escape)) throw unsupported();
    return { n: "\n", t: "\t", r: "\r", f: "\f", v: "\v" }[escape] ?? escape;
  };
  const set = (): string => {
    const start = at;
    if (pattern[at] === "^") at++;
    while (at < pattern.length && (pattern[at] !== "]" || at === start)) at += pattern[at] === "\\" ? 2 : 1;
    if (pattern[at] !== "]") throw unsupported();
    const source = `[${pattern.slice(start, at)}]`;
    at++;
    const matcher = new RegExp(`^${source}$`);
    const all = `aA0bBcC1-_. ${Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join("")}`;
    const found = Array.from(all).find((ch) => matcher.test(ch));
    if (found === undefined) throw unsupported();
    return found;
  };
  const atom = (): string => {
    const ch = pattern[at++];
    if (ch === "^" || ch === "$") return "";
    if (ch === ".") return "a";
    if (ch === "[") return set();
    if (ch === "\\") {
      const escape = pattern[at++];
      if (escape === undefined) throw unsupported();
      return classOf(escape) ?? character(escape);
    }
    if (ch === "(") {
      if (pattern[at] === "?") {
        const head = /^\?(:|<[A-Za-z_]\w*>)/.exec(pattern.slice(at));
        if (!head) throw unsupported();
        at += head[0].length;
      }
      const value = alternatives();
      if (pattern[at++] !== ")") throw unsupported();
      return value;
    }
    return ch;
  };
  const sequence = (): string => {
    let out = "";
    while (at < pattern.length && pattern[at] !== "|" && pattern[at] !== ")") {
      const value = atom();
      const quantifier = /^(\*|\+|\?|\{(\d+)(,(\d*))?\})\??/.exec(pattern.slice(at));
      if (!quantifier) {
        out += value;
        continue;
      }
      at += quantifier[0].length;
      const kind = quantifier[1];
      const low = kind === "+" ? 1 : quantifier[2] ? Number(quantifier[2]) : 0;
      const high =
        kind === "?"
          ? 1
          : quantifier[2] === undefined
            ? Infinity
            : quantifier[3] === undefined
              ? low
              : quantifier[4]
                ? Number(quantifier[4])
                : Infinity;
      if (low > 10000) throw unsupported();
      out += value.repeat(Math.min(high, low + extra));
    }
    return out;
  };
  const alternatives = (): string => {
    const first = sequence();
    while (pattern[at] === "|") {
      at++;
      sequence();
    }
    return first;
  };
  const value = alternatives();
  if (at < pattern.length) throw unsupported();
  return value;
}
