import type { ConstraintsIR, ModelIR, TypeRef } from "@abhigyakrishna/tspgen-core";
import type { GoIR } from "../transform/model.js";
import { delimitedType, stringEncoded, typeIndex, typeUse, isEnumUnion } from "../transform/type-map.js";
import { patternSample } from "./patterns.js";

/** A value with no sample, with the reason. */
export class NoSample extends Error {}

type Environment = Map<string, TypeRef>;

/** JSON texts (not values: exact numbers stay exact) of schema-valid samples. */
export class Samples {
  constructor(private readonly ir: GoIR) {}

  json(ref: TypeRef, constraints?: ConstraintsIR): string {
    return this.sample(ref, constraints, [], new Map());
  }

  /** HTTP text of a scalar, enum or text union. */
  text(ref: TypeRef, constraints?: ConstraintsIR): string {
    const json = this.json(ref, constraints);
    return json.startsWith('"') ? (JSON.parse(json) as string) : json;
  }

  private sample(ref: TypeRef, constraints: ConstraintsIR | undefined, stack: string[], env: Environment): string {
    switch (ref.kind) {
      case "scalar":
        return this.scalar(ref, { ...ref.custom?.constraints, ...constraints });
      case "literal":
        return ref.numericText ?? JSON.stringify(ref.value);
      case "unknown":
        return "{}";
      case "file":
        throw new NoSample("a file has no JSON sample");
      case "nullable":
        try {
          return this.sample(ref.of, constraints, stack, env);
        } catch (error) {
          if (error instanceof NoSample) return "null";
          throw error;
        }
      case "typeParam": {
        const argument = env.get(ref.name);
        if (!argument) throw new NoSample(`type parameter ${ref.name} is unbound`);
        return this.sample(argument, constraints, stack, new Map());
      }
      case "array":
        return this.array(ref, constraints, stack, env);
      case "map":
        try {
          return `{"key":${this.sample(ref.of, undefined, stack, env)}}`;
        } catch (error) {
          if (error instanceof NoSample) return "{}";
          throw error;
        }
      case "named":
        return this.named(ref, stack, env);
    }
  }

  private array(
    ref: Extract<TypeRef, { kind: "array" }>,
    constraints: ConstraintsIR | undefined,
    stack: string[],
    env: Environment,
  ): string {
    const count = Math.min(Math.max(constraints?.minItems ?? 1, 1), constraints?.maxItems ?? Infinity);
    let items: string[] = [];
    try {
      if (count) {
        const item = this.sample(ref.of, undefined, stack, env);
        items = Array.from({ length: count }, () => item);
      }
    } catch (error) {
      if (!(error instanceof NoSample) || constraints?.minItems) throw error;
    }
    if (!delimitedType(ref.delimiter)) return `[${items.join(",")}]`;
    return JSON.stringify(
      items.map((item) => (item.startsWith('"') ? (JSON.parse(item) as string) : item)).join(ref.delimiter),
    );
  }

  private named(ref: Extract<TypeRef, { kind: "named" }>, stack: string[], env: Environment): string {
    const type = typeIndex(this.ir.api).get(ref.id);
    if (!type) throw new NoSample(`unknown type ${ref.id}`);
    if (type.kind === "enum") {
      const member = type.members[0];
      if (!member) throw new NoSample(`enum ${type.name} has no members`);
      return member.numericText ?? JSON.stringify(member.value);
    }
    if (stack.includes(ref.id)) throw new NoSample(`${type.name} contains itself`);
    const next = [...stack, ref.id];
    if (type.kind === "union") {
      const candidates = isEnumUnion(type)
        ? type.variants.filter((variant) => variant.type.kind === "literal")
        : type.variants;
      return this.first(
        candidates.filter((variant) => !type.discriminator || variant.name),
        type.name,
        (variant) => {
          const value = this.sample(variant.type, undefined, next, env);
          if (!type.discriminator) return value;
          const { property, envelope, envelopeProperty } = type.discriminator;
          if (envelope === "object")
            return `{${JSON.stringify(property)}:${JSON.stringify(variant.name)},${JSON.stringify(envelopeProperty)}:${value}}`;
          return this.withProperty(value, property, JSON.stringify(variant.name));
        },
      );
    }
    const args: Environment = new Map(
      type.typeParameters?.map((name, index) => {
        const argument = ref.args?.[index] ?? { kind: "unknown" as const };
        return [name, argument.kind === "typeParam" ? (env.get(argument.name) ?? argument) : argument];
      }) ?? [],
    );
    const mapping = Object.entries(type.discriminator?.mapping ?? {}).filter(([, id]) => id !== type.id);
    if (type.discriminator && mapping.length) {
      const name = type.discriminator.property;
      const wire = this.properties(type).find((property) => property.name === name)?.wireName ?? name;
      return this.first(mapping, type.name, ([value, id]) => {
        const sample = this.sample({ kind: "named", id }, undefined, next, args);
        const derived = typeIndex(this.ir.api).get(id);
        const own =
          derived?.kind === "model" &&
          Object.keys(derived.discriminator?.mapping ?? {}).length > 0 &&
          derived.discriminator?.property === name;
        return own ? sample : this.withProperty(sample, wire, JSON.stringify(value));
      });
    }
    return this.model(type, next, args);
  }

  private first<T>(candidates: T[], name: string, sample: (candidate: T) => string): string {
    let failure: NoSample | undefined;
    for (const candidate of candidates) {
      try {
        return sample(candidate);
      } catch (error) {
        if (!(error instanceof NoSample)) throw error;
        failure ??= error;
      }
    }
    throw failure ?? new NoSample(`${name} has no variants`);
  }

  private withProperty(json: string, name: string, value: string): string {
    if (!json.startsWith("{")) throw new NoSample("a tagged variant must be an object");
    const body = json.slice(1);
    const key = `${JSON.stringify(name)}:`;
    // Samples put tags first, so an existing tag is the first property.
    if (body.startsWith(key)) return json;
    return `{${key}${value}${body === "}" ? "" : ","}${body}`;
  }

  private properties(model: ModelIR) {
    const chain: ModelIR[] = [];
    for (let current: ModelIR | undefined = model; current && !chain.includes(current);) {
      chain.unshift(current);
      const base: unknown = current.baseId ? typeIndex(this.ir.api).get(current.baseId) : undefined;
      current = (base as ModelIR | undefined)?.kind === "model" ? (base as ModelIR) : undefined;
    }
    return [...new Map(chain.flatMap((item) => item.properties).map((property) => [property.name, property])).values()];
  }

  private model(model: ModelIR, stack: string[], env: Environment): string {
    const decl = this.ir.declarations.find((item) => item.id === model.id);
    const tags = new Map(
      decl?.kind === "struct" ? decl.tags.map((tag) => [tag.property, JSON.stringify(tag.values[0])]) : [],
    );
    const entries = new Map(tags);
    for (const property of this.properties(model)) {
      if (tags.has(property.wireName)) continue;
      try {
        entries.set(property.wireName, this.sample(property.type, property.constraints, stack, env));
      } catch (error) {
        if (!(error instanceof NoSample) || !property.optional) throw error;
      }
    }
    if (model.tuple) return `[${[...entries.values()].join(",")}]`;
    return `{${[...entries].map(([name, value]) => `${JSON.stringify(name)}:${value}`).join(",")}}`;
  }

  private scalar(ref: Extract<TypeRef, { kind: "scalar" }>, constraints: ConstraintsIR): string {
    const wire = ref.wireEncoding?.name ?? ref.custom?.wireEncoding?.name;
    const dated = (iso: string) =>
      JSON.stringify(constraints.scalarBounds?.minValue ?? constraints.scalarBounds?.maxValue ?? iso);
    switch (ref.name) {
      case "string":
        return JSON.stringify(
          ref.custom?.format === "uuid" && !constraints.pattern
            ? "123e4567-e89b-42d3-a456-426614174000"
            : this.string(constraints),
        );
      case "url":
        return JSON.stringify("https://example.com/");
      case "boolean":
        return stringEncoded(ref) ? '"true"' : "true";
      case "bytes":
        return JSON.stringify("c2FtcGxl");
      case "utcDateTime":
      case "offsetDateTime":
        if (wire === "rfc7231") return JSON.stringify("Tue, 02 Jan 2024 03:04:05 GMT");
        if (wire === "unixTimestamp") return "1704164645";
        return dated("2024-01-02T03:04:05Z");
      case "plainDate":
        return dated("2024-01-02");
      case "plainTime":
        return dated("03:04:05");
      case "duration":
        return wire === "seconds" || wire === "milliseconds" ? "1" : dated("PT1S");
    }
    const number = this.number(ref.name, constraints);
    return stringEncoded(ref) || typeUse({ ...ref, custom: undefined }, this.ir).text === "string"
      ? JSON.stringify(number)
      : number;
  }

  private string(constraints: ConstraintsIR): string {
    const minimum = constraints.minLength ?? 0;
    const maximum = constraints.maxLength ?? Infinity;
    if (constraints.pattern !== undefined) {
      const sample = patternSample(constraints.pattern, minimum, maximum);
      if (sample === undefined) throw new NoSample(`no sample matches the pattern ${constraints.pattern}`);
      return sample;
    }
    return "sample".padEnd(minimum, "e").slice(0, maximum);
  }

  private number(name: string, constraints: ConstraintsIR): string {
    const bounds = constraints.numericBounds;
    const exact = bounds?.minValue ?? bounds?.maxValue;
    if (exact !== undefined) return exact;
    const whole = /^(u?int|safeint|integer)/.test(name);
    const low = constraints.minValue ?? constraints.minValueExclusive;
    const high = constraints.maxValue ?? constraints.maxValueExclusive;
    const allowed = (value: number) =>
      (!whole || Number.isInteger(value)) &&
      (constraints.minValue === undefined || value >= constraints.minValue) &&
      (constraints.maxValue === undefined || value <= constraints.maxValue) &&
      (constraints.minValueExclusive === undefined || value > constraints.minValueExclusive) &&
      (constraints.maxValueExclusive === undefined || value < constraints.maxValueExclusive);
    const candidates = [
      1,
      ...(low !== undefined ? [Math.ceil(low), Math.floor(low) + 1, low] : []),
      ...(high !== undefined ? [Math.floor(high), Math.ceil(high) - 1, high] : []),
      ...(low !== undefined && high !== undefined ? [(low + high) / 2] : []),
    ];
    const value = candidates.find(allowed);
    if (value === undefined) throw new NoSample("no number is within its bounds");
    return String(value === 0 ? 0 : value);
  }
}
