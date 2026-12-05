import type { ApiIR, ConstraintsIR, ModelIR, PropertyIR, TypeIR, TypeRef } from "@abhigyakrishna/tspgen-core";
import { decoratorArg } from "@abhigyakrishna/tspgen-kotlin";

/** Why a type has no sample value. */
export class NoSample extends Error {}

type Env = Readonly<Record<string, TypeRef>>;

const DATE = "2024-01-01";

/** Schema-valid JSON samples of API types, as JSON text. */
export class Samples {
  private readonly types: Map<string, TypeIR>;

  constructor(
    api: ApiIR,
    private readonly preciseNumbers: boolean,
  ) {
    this.types = new Map(api.types.map((t) => [t.id, t]));
  }

  json(ref: TypeRef, constraints?: ConstraintsIR, env: Env = {}, open: readonly string[] = []): string {
    switch (ref.kind) {
      case "nullable":
        return this.json(ref.of, constraints, env, open);
      case "typeParam":
        return this.json(env[ref.name] ?? { kind: "unknown" }, constraints, {}, open);
      case "literal":
        return ref.numericText ?? JSON.stringify(ref.value);
      case "unknown":
        return "{}";
      case "file":
        throw new NoSample("a file has no JSON form");
      case "map":
        return `{"key":${this.json(ref.of, undefined, env, open)}}`;
      case "array": {
        const count = Math.max(constraints?.minItems ?? 1, Math.min(1, constraints?.maxItems ?? 1));
        if (count === 0) return ref.delimiter === undefined ? "[]" : '""';
        const item = this.json(ref.of, undefined, env, open);
        if (ref.delimiter === undefined) return `[${Array.from({ length: count }, () => item).join(",")}]`;
        return JSON.stringify(Array.from({ length: count }, () => text(item)).join(ref.delimiter));
      }
      case "scalar":
        return this.scalar(ref, { ...ref.custom?.constraints, ...constraints });
      case "named":
        return this.named(ref, env, open);
    }
  }

  private scalar(ref: Extract<TypeRef, { kind: "scalar" }>, c: ConstraintsIR): string {
    if (decoratorArg(ref.custom?.decorators, "Kotlin.type"))
      throw new NoSample(`the scalar ${ref.custom!.name} has a custom Kotlin type`);
    const { name } = ref;
    const encoding = ref.wireEncoding?.name;
    const quoted = ref.wireEncoding?.type === "string" || ref.encoding === "string";
    if (name === "string" || name === "url")
      return JSON.stringify(sampleString(c, ref.custom?.format ?? (name === "url" ? "url" : undefined)));
    if (name === "boolean") return quoted ? '"true"' : "true";
    if (name === "bytes") return JSON.stringify("c2FtcGxl");
    const bound = c.scalarBounds?.minValue ?? c.scalarBounds?.maxValue;
    if (name === "utcDateTime" || name === "offsetDateTime") {
      const instant = new Date(bound ?? `${DATE}T00:00:00Z`);
      if (encoding === "unixTimestamp")
        return quoted ? `"${Math.floor(instant.getTime() / 1000)}"` : String(Math.floor(instant.getTime() / 1000));
      if (encoding === "rfc7231") return JSON.stringify(instant.toUTCString());
      return JSON.stringify(bound ?? `${DATE}T00:00:00Z`);
    }
    if (name === "plainDate") return JSON.stringify(bound ?? DATE);
    if (name === "plainTime") return JSON.stringify(bound ?? "12:00:00");
    if (name === "duration") {
      if (!encoding || encoding === "ISO8601") return JSON.stringify(bound ?? "PT1H");
      if (bound) throw new NoSample("a bounded duration in seconds");
      const value = encoding === "milliseconds" ? "3600000" : "3600";
      return quoted ? `"${value}"` : value;
    }
    const number = sampleNumber(c, /^(u?int|integer|safeint)/.test(name));
    const asText = quoted || (name.startsWith("decimal") && !this.preciseNumbers);
    return asText ? JSON.stringify(number) : number;
  }

  private named(ref: Extract<TypeRef, { kind: "named" }>, env: Env, open: readonly string[]): string {
    const type = this.types.get(ref.id);
    if (!type) return "{}";
    if (decoratorArg(type.decorators, "Kotlin.type")) throw new NoSample(`${type.name} has a custom Kotlin type`);
    if (open.includes(ref.id)) throw new NoSample(`${type.name} always contains itself`);
    const inside = [...open, ref.id];
    if (type.kind === "enum") return type.members[0]?.numericText ?? JSON.stringify(type.members[0]?.value ?? "");
    if (type.kind === "union") {
      let failure: unknown;
      for (const variant of type.variants) {
        try {
          const value = this.json(variant.type, undefined, env, inside);
          const d = type.discriminator;
          if (!d) return value;
          const tag = JSON.stringify(variant.name ?? "");
          if (d.envelope === "object")
            return `{${JSON.stringify(d.property)}:${tag},${JSON.stringify(d.envelopeProperty)}:${value}}`;
          const own = JSON.parse(value) as Record<string, unknown>;
          if (d.property in own) return value;
          return value === "{}"
            ? `{${JSON.stringify(d.property)}:${tag}}`
            : `{${JSON.stringify(d.property)}:${tag},${value.slice(1)}`;
        } catch (error) {
          failure = error;
        }
      }
      throw failure instanceof NoSample ? failure : new NoSample(`the union ${type.name} is empty`);
    }
    const args = ref.args?.map((arg) => substitute(arg, env));
    const inner: Env = Object.fromEntries(
      (type.typeParameters ?? []).map((p, i) => [p, args?.[i] ?? { kind: "unknown" as const }]),
    );
    return this.model(type, inner, inside);
  }

  private chain(model: ModelIR): ModelIR[] {
    const base: TypeIR | undefined = model.baseId ? this.types.get(model.baseId) : undefined;
    return [...(base?.kind === "model" ? this.chain(base) : []), model];
  }

  private model(model: ModelIR, env: Env, open: readonly string[]): string {
    if (model.discriminator) {
      // A concrete subtype: one that is not a discriminated base itself.
      for (const type of this.types.values()) {
        if (
          type.kind !== "model" ||
          type === model ||
          type.discriminator ||
          !this.chain(type).includes(model) ||
          open.includes(type.id)
        )
          continue;
        const tag = Object.entries(model.discriminator.mapping).find(([, id]) => id === type.id)?.[0];
        return this.properties(
          type,
          env,
          [...open, type.id],
          tag === undefined ? undefined : { property: model.discriminator.property, value: tag },
        );
      }
      throw new NoSample(`${model.name} has no concrete subtype`);
    }
    if (model.tuple) return `[${model.properties.map((p) => this.json(p.type, p.constraints, env, open)).join(",")}]`;
    return this.properties(model, env, open);
  }

  private properties(
    model: ModelIR,
    env: Env,
    open: readonly string[],
    tag?: { property: string; value: string },
  ): string {
    const byName = new Map<string, PropertyIR>();
    const chain = this.chain(model);
    for (const m of chain) for (const p of m.properties) byName.set(p.name, p);
    const discriminators = new Map(
      chain.flatMap((m) => {
        const value =
          m !== model && m.discriminator
            ? Object.entries(m.discriminator.mapping).find(([, id]) => id === model.id)?.[0]
            : undefined;
        return value === undefined ? [] : [[m.discriminator!.property, value] as const];
      }),
    );
    if (tag) discriminators.set(tag.property, tag.value);
    const fields = [...byName.values()].flatMap((p) => {
      const value = discriminators.get(p.name);
      discriminators.delete(p.name);
      if (value !== undefined && p.type.kind !== "literal")
        return [`${JSON.stringify(p.wireName)}:${JSON.stringify(value)}`];
      if (p.optional) return [];
      if (p.type.kind === "nullable" && open.length > 8) return [`${JSON.stringify(p.wireName)}:null`];
      if (decoratorArg(p.decorators, "Kotlin.type"))
        throw new NoSample(`${model.name}.${p.name} has a custom Kotlin type`);
      return [`${JSON.stringify(p.wireName)}:${this.json(p.type, p.constraints, env, open)}`];
    });
    return `{${[...[...discriminators].map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`), ...fields].join(",")}}`;
  }
}

/** A JSON primitive as the text of a header or delimited item. */
export function text(json: string): string {
  return json.startsWith('"') ? (JSON.parse(json) as string) : json;
}

function substitute(ref: TypeRef, env: Env): TypeRef {
  if (ref.kind === "typeParam") return env[ref.name] ?? ref;
  if (ref.kind === "array" || ref.kind === "map" || ref.kind === "nullable")
    return { ...ref, of: substitute(ref.of, env) };
  if (ref.kind === "named" && ref.args) return { ...ref, args: ref.args.map((arg) => substitute(arg, env)) };
  return ref;
}

function sampleNumber(c: ConstraintsIR, integer: boolean): string {
  if (c.numericBounds) {
    const exact = c.numericBounds.minValue ?? c.numericBounds.maxValue;
    if (exact !== undefined) return exact;
    throw new NoSample("a number with exclusive bounds beyond double precision");
  }
  const step = integer ? 1 : 0.5;
  let low = c.minValue ?? -Infinity;
  if (c.minValueExclusive !== undefined) low = Math.max(low, c.minValueExclusive + step);
  let high = c.maxValue ?? Infinity;
  if (c.maxValueExclusive !== undefined) high = Math.min(high, c.maxValueExclusive - step);
  const value = Math.min(Math.max(1, integer ? Math.ceil(low) : low), integer ? Math.floor(high) : high);
  if (value >= low && value <= high) return String(value);
  // Exclusive bounds closer than a step.
  const middle = ((c.minValueExclusive ?? c.minValue ?? 0) + (c.maxValueExclusive ?? c.maxValue ?? 0)) / 2;
  if (integer) throw new NoSample("no integer satisfies the bounds");
  return String(middle);
}

const FORMATS: Record<string, string> = {
  uuid: "00000000-0000-4000-8000-000000000000",
  email: "user@example.com",
  uri: "https://example.com",
  url: "https://example.com",
  hostname: "example.com",
  ipv4: "192.0.2.1",
  ipv6: "2001:db8::1",
  date: DATE,
  "date-time": `${DATE}T00:00:00Z`,
};

function sampleString(c: ConstraintsIR, format: string | undefined): string {
  let value = format ? (FORMATS[format.toLowerCase()] ?? "sample") : "sample";
  if (c.pattern !== undefined) {
    let pattern: RegExp;
    try {
      pattern = new RegExp(c.pattern, "u");
      value = fromPattern(c.pattern, c.minLength ?? 0);
    } catch {
      throw new NoSample(`no sample for the pattern ${c.pattern}`);
    }
    if (!pattern.test(value) || value.length < (c.minLength ?? 0) || value.length > (c.maxLength ?? Infinity))
      throw new NoSample(`no sample for the pattern ${c.pattern}`);
    return value;
  }
  if (c.maxLength !== undefined && value.length > c.maxLength) value = value.slice(0, c.maxLength);
  return value.padEnd(c.minLength ?? 0, "x");
}

/** A string matching a pattern of literals, classes, groups, alternatives and quantifiers; the caller verifies it. */
function fromPattern(pattern: string, minLength: number): string {
  let i = 0;
  function alternatives(): string {
    const first = sequence();
    while (pattern[i] === "|") {
      i++;
      sequence();
    }
    return first;
  }
  function sequence(): string {
    let out = "";
    while (i < pattern.length && pattern[i] !== "|" && pattern[i] !== ")") {
      const c = pattern[i++];
      let atom = "";
      if (c === "^" || c === "$") continue;
      if (c === "(") {
        if (pattern[i] === "?") {
          if (pattern.startsWith("?:", i)) i += 2;
          else if (pattern.startsWith("?<", i) && !/[=!]/.test(pattern[i + 2])) i = pattern.indexOf(">", i) + 1;
          else throw new Error("lookaround");
        }
        atom = alternatives();
        if (pattern[i++] !== ")") throw new Error("group");
      } else if (c === "[") atom = charClass();
      else if (c === "\\") atom = escape(pattern[i++]);
      else atom = c === "." ? "a" : c;
      let min = 1;
      const braces = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i));
      let open = false;
      if (braces) {
        i += braces[0].length;
        min = Number(braces[1]);
        open = braces[2] !== undefined && braces[3] === "";
      } else if (pattern[i] === "*" || pattern[i] === "+" || pattern[i] === "?") {
        open = pattern[i] !== "?";
        min = pattern[i++] === "+" ? 1 : 0;
      }
      if (pattern[i] === "?") i++;
      out += atom.repeat(min);
      if (open && atom.length === 1 && out.length < minLength) out += atom.repeat(minLength - out.length);
    }
    return out;
  }
  function escape(c: string): string {
    if (c === "d") return "1";
    if (c === "w") return "a";
    if (c === "s") return " ";
    if (/[A-Za-z0-9]/.test(c)) throw new Error("escape");
    return c;
  }
  function charClass(): string {
    const end = (() => {
      for (let j = i; j < pattern.length; j++) {
        if (pattern[j] === "\\") j++;
        else if (pattern[j] === "]" && j > i) return j;
      }
      throw new Error("class");
    })();
    const test = new RegExp(`^[${pattern.slice(i, end)}]$`, "u");
    i = end + 1;
    const found =
      "aA1 -_.@/:".split("").find((c) => test.test(c)) ??
      Array.from({ length: 95 }, (_, n) => String.fromCharCode(32 + n)).find((c) => test.test(c));
    if (found === undefined) throw new Error("class");
    return found;
  }
  const out = alternatives();
  if (i < pattern.length) throw new Error("pattern");
  return out;
}
