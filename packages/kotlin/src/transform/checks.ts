import type { Program } from "@typespec/compiler";
import {
  metaBoolean,
  resolveMeta,
  type ConstraintsIR,
  type PropertyIR,
  type TypeRef,
} from "@abhigyakrishna/tspgen-core";
import { kotlinString } from "../kotlin-string.js";
import { boundChecks } from "./bounds.js";
import type { KtProperty, KtTypeUse } from "./model.js";

export interface CheckContext {
  program: Program;
  validation?: boolean;
  typeUse: (ref: TypeRef) => KtTypeUse;
  defaultLiteral: (value: unknown, ref: TypeRef, type: KtTypeUse) => string | undefined;
}

function items(n: number): string {
  return `${n} ${n === 1 ? "item" : "items"}`;
}

/** `c` without the constraints a value-class property's scalar already checks in its own init block. */
function withoutScalarConstraints(c: ConstraintsIR, ref: TypeRef): ConstraintsIR | undefined {
  const scalar = ref.kind === "nullable" ? ref.of : ref;
  const own = scalar.kind === "scalar" ? scalar.custom?.constraints : undefined;
  if (!own) return c;
  const rest = Object.entries(c).filter(([key, value]) => own[key as keyof ConstraintsIR] !== value);
  return rest.length > 0 ? (Object.fromEntries(rest) as ConstraintsIR) : undefined;
}

/**
 * Check lines (throwing `ModelCheckException`) for a property: its constraint decorators when `validation` is on, and the
 * `notBlank` meta flag (an explicit request, so emitted regardless of `validation`). Typealias scalars are checked
 * as their base type; value-class scalars through `.value`, minus the constraints the class checks itself.
 */
export function propertyChecks(ctx: CheckContext, p: PropertyIR, prop: KtProperty, where: string): string[] {
  if (prop.presence) {
    const inner = propertyChecks(
      ctx,
      p,
      { ...prop, presence: undefined, name: `${prop.name}.value`, type: prop.presence },
      where,
    );
    return inner.length
      ? [`if (${prop.name} is OptionalValue.Present) {`, ...inner.map((line) => `    ${line}`), "}"]
      : [];
  }
  const notBlank = metaBoolean(ctx.program, resolveMeta(prop.meta, "kotlin"), "notBlank", where) === true;
  let c = ctx.validation ? p.constraints : undefined;
  let expr = prop.name;
  let type = prop.type;
  if (type.underlying) {
    if (type.wrapper === "value-class") {
      c = c && withoutScalarConstraints(c, p.type);
      expr = `${prop.name}.value`;
    }
    type = { ...type.underlying, nullable: type.nullable };
  }
  const checks = constraintChecks(expr, p.name, c, type, notBlank, prop.name);
  if (ctx.validation !== false) {
    checks.push(...literalChecks(ctx, p.type, prop.name, type.nullable));
    checks.push(...collectionChecks(ctx, p.type, prop.type, prop.name, p.name));
  }
  return checks;
}

function literalChecks(ctx: CheckContext, ref: TypeRef, expression: string, nullableValue: boolean): string[] {
  if (ref.kind === "nullable") return literalChecks(ctx, ref.of, expression, true);
  if (ref.kind !== "literal" || ref.value === null) return [];
  const literal = ctx.defaultLiteral(ref.numericText ?? ref.value, ref, ctx.typeUse(ref));
  if (literal === undefined) return [];
  const condition = `${nullableValue ? `${expression} == null || ` : ""}${expression} == ${literal}`;
  return [
    `if (!(${condition})) throw ModelCheckException(${kotlinString(`${expression} must equal ${String(ref.value)}`)})`,
  ];
}

export function collectionChecks(
  ctx: CheckContext,
  ref: TypeRef,
  type: KtTypeUse,
  expression: string,
  label: string,
  depth = 0,
): string[] {
  if (ref.kind === "nullable") return collectionChecks(ctx, ref.of, type, expression, label, depth);
  if (ref.kind !== "array" && ref.kind !== "map") return [];
  const element = ref.of;
  const itemType = ref.kind === "array" ? type.element : type.value;
  if (!itemType) return [];
  const item = `item${depth}`;
  const scalar = element.kind === "nullable" ? element.of : element;
  const constraints =
    scalar.kind === "scalar" && itemType.wrapper !== "value-class" ? scalar.custom?.constraints : undefined;
  const underlying = itemType.underlying;
  const value = itemType.wrapper === "value-class" ? `${item}.value` : item;
  const checks = constraintChecks(
    value,
    `${label} item`,
    constraints,
    underlying ? { ...underlying, nullable: itemType.nullable } : itemType,
    false,
    item,
  );
  checks.push(...literalChecks(ctx, element, item, itemType.nullable));
  checks.push(...collectionChecks(ctx, element, itemType, item, label, depth + 1));
  if (!checks.length) return [];
  const values = ref.kind === "map" ? `${expression}${type.nullable ? "?" : ""}.values` : expression;
  return [`${values}${type.nullable ? "?" : ""}.forEach { ${item} ->`, ...checks.map((check) => `    ${check}`), "}"];
}

/** Lines checking `c` (and `notBlank`) on `expr` of `type`; `guard` is null-checked first when nullable. */
export function constraintChecks(
  expr: string,
  label: string,
  c: ConstraintsIR | undefined,
  type: KtTypeUse,
  notBlank: boolean,
  guard = expr,
): string[] {
  if (!c && !notBlank) return [];
  const name = expr;
  const base = type.text.replace(/\?$/, "");
  const out: string[] = [];
  const add = (condition: string, message: string) => {
    const guarded = type.nullable ? `${guard} == null || ${condition}` : condition;
    out.push(`if (!(${guarded})) throw ModelCheckException(${kotlinString(message)})`);
  };
  if (notBlank && base === "String") add(`${name}.isNotBlank()`, `${label} must not be blank`);
  if (!c) return out;
  if (base === "String") {
    // isNotBlank() already rules out the empty string.
    if (c.minLength === 1) {
      if (!notBlank) add(`${name}.isNotEmpty()`, `${label} must not be empty`);
    } else if (c.minLength !== undefined) {
      add(`${name}.length >= ${c.minLength}`, `${label} must be at least ${c.minLength} characters`);
    }
    if (c.maxLength !== undefined)
      add(`${name}.length <= ${c.maxLength}`, `${label} must be at most ${c.maxLength} characters`);
    if (c.pattern !== undefined)
      add(`Regex(${kotlinString(c.pattern)}).containsMatchIn(${name})`, `${label} must match ${c.pattern}`);
  }
  if (base.startsWith("List<")) {
    if (c.minItems !== undefined)
      add(`${name}.size >= ${c.minItems}`, `${label} must have at least ${items(c.minItems)}`);
    if (c.maxItems !== undefined)
      add(`${name}.size <= ${c.maxItems}`, `${label} must have at most ${items(c.maxItems)}`);
  }
  for (const check of boundChecks(name, label, c, type)) add(check.condition, check.message);
  return out;
}
