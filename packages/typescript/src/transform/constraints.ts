import type { ConstraintsIR } from "@abhigyakrishna/tspgen-core";
import type { TsTypeUse } from "./model.js";
import { codecsHelperImports, DECIMAL_STRING, INTEGER_STRING, UNSIGNED_INTEGER_STRING } from "./type-map.js";

const NULLABLE = ".nullable()";

/**
 * Appends zod refinements for TypeSpec constraint decorators (and the `notBlank` meta flag) to a string,
 * number or array schema, before any `.nullable()`. Constraints that don't fit the base schema are ignored,
 * as in the Kotlin emitter; refines `schema` and `effectSchema`. A `@pattern` is compiled with the `u` flag when valid
 * there, else without flags; one JavaScript can't parse at all is skipped and passed to `onInvalidPattern`.
 * `@minValue`/`@maxValue` on an `@encode(string)` integer (base `INTEGER_STRING`/`UNSIGNED_INTEGER_STRING`) are
 * checked with a `BigInt`-comparing `.refine()` (the value can exceed `Number`'s safe range). The same on a
 * decimal (base `DECIMAL_STRING`, always a string) can't be checked losslessly this way — `onUnsupportedBounds`
 * is called instead so the caller can warn that the bound has no effect.
 */
export function constrain(
  type: TsTypeUse,
  c: ConstraintsIR | undefined,
  notBlank = false,
  onInvalidPattern?: (pattern: string) => void,
  onUnsupportedBounds?: () => void,
): TsTypeUse {
  if (!c && !notBlank) return type;
  if (type.big) return c ? constrainBig(type, c) : type;
  const isNullable = type.schema.endsWith(NULLABLE);
  const base = isNullable ? type.schema.slice(0, -NULLABLE.length) : type.schema;
  const rules = refinements(base, c ?? {}, notBlank, onInvalidPattern, onUnsupportedBounds);
  if (rules.length === 0) return type;
  return {
    ...type,
    schema: `${base}${rules.join("")}${isNullable ? NULLABLE : ""}`,
    ...(type.effectSchema ? { effectSchema: constrainEffect(type.effectSchema, base, c ?? {}, notBlank) } : {}),
  };
}

function refinements(
  base: string,
  c: ConstraintsIR,
  notBlank: boolean,
  onInvalidPattern: ((pattern: string) => void) | undefined,
  onUnsupportedBounds: (() => void) | undefined,
): string[] {
  const rules: string[] = [];
  const add = (method: string, value: number | undefined) => {
    if (value !== undefined) rules.push(`.${method}(${value})`);
  };
  if (base.startsWith("z.string()")) {
    if (base === INTEGER_STRING || base === UNSIGNED_INTEGER_STRING) {
      if (c.minValue !== undefined) rules.push(bigintBound(">=", c.minValue));
      if (c.maxValue !== undefined) rules.push(bigintBound("<=", c.maxValue));
    } else if (base === DECIMAL_STRING && (c.minValue !== undefined || c.maxValue !== undefined)) {
      onUnsupportedBounds?.();
    }
    if (notBlank) rules.push(`.regex(/\\S/, "must not be blank")`);
    add("min", c.minLength);
    add("max", c.maxLength);
    if (c.pattern !== undefined) {
      const regex = regexExpression(c.pattern);
      if (regex) rules.push(`.regex(${regex})`);
      else onInvalidPattern?.(c.pattern);
    }
  } else if (base.startsWith("z.number()")) {
    add("gte", c.minValue);
    add("lte", c.maxValue);
    add("gt", c.minValueExclusive);
    add("lt", c.maxValueExclusive);
  } else if (base.startsWith("z.array(")) {
    add("min", c.minItems);
    add("max", c.maxItems);
  }
  return rules;
}

const BOUNDS = [
  ["minValue", ">="],
  ["maxValue", "<="],
  ["minValueExclusive", ">"],
  ["maxValueExclusive", "<"],
] as const;

/**
 * `@minValue`/`@maxValue` (and exclusive bounds) on a `big-numbers` use (`bigint` or exact decimal text): checked
 * exactly with `compareDecimal` from the codecs file, against the bound's exact text when it exceeds a JavaScript number.
 */
function constrainBig(type: TsTypeUse, c: ConstraintsIR): TsTypeUse {
  const tsType = type.big === "bigint" ? "bigint" : "string";
  const zod: string[] = [];
  const effect: string[] = [];
  for (const [key, op] of BOUNDS) {
    const text = c.numericBounds?.[key] ?? (c[key] === undefined ? undefined : String(c[key]));
    if (text === undefined) continue;
    const test = `compareDecimal(String(v), ${JSON.stringify(text)}) ${op} 0`;
    zod.push(`.refine((v) => ${test}, ${JSON.stringify(`Expected a value ${op} ${text}`)})`);
    effect.push(`Schema.makeFilter((v: ${tsType}) => ${test})`);
  }
  if (zod.length === 0) return type;
  const helper = codecsHelperImports([type], "compareDecimal");
  const isNullable = type.schema.endsWith(NULLABLE);
  const base = isNullable ? type.schema.slice(0, -NULLABLE.length) : type.schema;
  const nullOr = type.effectSchema?.startsWith("Schema.NullOr(") ?? false;
  const effectBase = nullOr ? type.effectSchema!.slice("Schema.NullOr(".length, -1) : type.effectSchema;
  const checked = `${effectBase}.check(${effect.join(", ")})`;
  return {
    ...type,
    schema: `${base}${zod.join("")}${isNullable ? NULLABLE : ""}`,
    schemaImports: [...type.schemaImports, ...helper],
    ...(type.effectSchema ? { effectSchema: nullOr ? `Schema.NullOr(${checked})` : checked, effectImports: [...(type.effectImports ?? []), ...helper] } : {}),
  };
}

/** `.refine((v) => BigInt(v) >= 1n)`: an exact-precision bound check for a base-10 integer sent as a string. */
function bigintBound(op: ">=" | "<=", value: number): string {
  return `.refine((v) => BigInt(v) ${op} ${BigInt(Math.trunc(value))}n)`;
}

/** `new RegExp(…)` source for a pattern: with the `u` flag when valid there, else without; undefined if invalid. */
function regexExpression(pattern: string): string | undefined {
  const source = JSON.stringify(pattern);
  if (compiles(pattern, "u")) return `new RegExp(${source}, "u")`;
  if (compiles(pattern, "")) return `new RegExp(${source})`;
  return undefined;
}

function compiles(pattern: string, flags: string): boolean {
  try {
    new RegExp(pattern, flags);
    return true;
  } catch {
    return false;
  }
}

/** The same property constraints applied to Effect's corresponding scalar/container schema. */
function constrainEffect(schema: string, base: string, c: ConstraintsIR, notBlank: boolean): string {
  const checks: string[] = [];
  const add = (name: string, value: number | undefined) => {
    if (value !== undefined) checks.push(`Schema.${name}(${value})`);
  };
  if (base.startsWith("z.string()")) {
    if (base === INTEGER_STRING || base === UNSIGNED_INTEGER_STRING) {
      for (const [value, operator] of [[c.minValue, ">="], [c.maxValue, "<="]] as const) {
        if (value !== undefined) checks.push(`Schema.makeFilter((v: string) => /^-?\\d+$/.test(v) && BigInt(v) ${operator} ${BigInt(Math.trunc(value))}n)`);
      }
    }
    if (notBlank) checks.push("Schema.isPattern(/\\S/)");
    add("isMinLength", c.minLength);
    add("isMaxLength", c.maxLength);
    if (c.pattern !== undefined) {
      const regex = regexExpression(c.pattern);
      if (regex) checks.push(`Schema.isPattern(${regex})`);
    }
  } else if (base.startsWith("z.number()")) {
    add("isGreaterThanOrEqualTo", c.minValue);
    add("isLessThanOrEqualTo", c.maxValue);
    add("isGreaterThan", c.minValueExclusive);
    add("isLessThan", c.maxValueExclusive);
  } else if (base.startsWith("z.array(")) {
    add("isMinLength", c.minItems);
    add("isMaxLength", c.maxItems);
  }
  if (!checks.length) return schema;
  const nullable = schema.startsWith("Schema.NullOr(");
  const inner = nullable ? schema.slice("Schema.NullOr(".length, -1) : schema;
  const constrained = `${inner}.check(${checks.join(", ")})`;
  return nullable ? `Schema.NullOr(${constrained})` : constrained;
}
