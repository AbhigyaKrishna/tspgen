import {
  getMaxItems,
  getMaxLength,
  getMaxValue,
  getMaxValueAsNumeric,
  getMaxValueExclusive,
  getMaxValueExclusiveAsNumeric,
  getMaxValueExclusiveForScalar,
  getMaxValueForScalar,
  getMinItems,
  getMinLength,
  getMinValue,
  getMinValueAsNumeric,
  getMinValueExclusive,
  getMinValueExclusiveAsNumeric,
  getMinValueExclusiveForScalar,
  getMinValueForScalar,
  getPattern,
  type ModelProperty,
  type Program,
  type Type,
} from "@typespec/compiler";
import { collectDefault } from "./defaults.js";
import { constrainedScalar, scalarChain } from "./type-helpers.js";
import type { ConstraintsIR } from "./types.js";

/**
 * Constraint decorators of a property or parameter, then its scalar inheritance chain (also through `Scalar | null`);
 * undefined when none. Scalar-level constraints of array items (`Slug[]`) are not collected.
 */
export function propertyConstraints(
  program: Program,
  prop: ModelProperty,
  exactLiterals: boolean,
): ConstraintsIR | undefined {
  const scalar = constrainedScalar(prop.type);
  return collectConstraints(program, scalar ? [prop, ...scalarChain(scalar)] : [prop], exactLiterals);
}

/** The first value of each constraint decorator among `sources`, in order; undefined when none applies. */
export function collectConstraints(
  program: Program,
  sources: readonly Type[],
  exactLiterals: boolean,
): ConstraintsIR | undefined {
  const first = <T>(get: (program: Program, target: Type) => T | undefined): T | undefined => {
    for (const source of sources) {
      const value = get(program, source);
      if (value !== undefined) return value;
    }
    return undefined;
  };
  const all: ConstraintsIR = {
    minLength: first(getMinLength),
    maxLength: first(getMaxLength),
    minItems: first(getMinItems),
    maxItems: first(getMaxItems),
    minValue: first(getMinValue),
    maxValue: first(getMaxValue),
    minValueExclusive: first(getMinValueExclusive),
    maxValueExclusive: first(getMaxValueExclusive),
    pattern: first(getPattern),
  };
  if (exactLiterals) {
    const numericBounds: NonNullable<ConstraintsIR["numericBounds"]> = {};
    for (const [key, value] of [
      ["minValue", first(getMinValueAsNumeric)],
      ["maxValue", first(getMaxValueAsNumeric)],
      ["minValueExclusive", first(getMinValueExclusiveAsNumeric)],
      ["maxValueExclusive", first(getMaxValueExclusiveAsNumeric)],
    ] as const) {
      if (value?.asNumber() === null) numericBounds[key] = value.toString();
    }
    if (Object.keys(numericBounds).length) all.numericBounds = numericBounds;
    const scalarBounds: NonNullable<ConstraintsIR["scalarBounds"]> = {};
    for (const [key, value] of [
      ["minValue", first(getMinValueForScalar)],
      ["maxValue", first(getMaxValueForScalar)],
      ["minValueExclusive", first(getMinValueExclusiveForScalar)],
      ["maxValueExclusive", first(getMaxValueExclusiveForScalar)],
    ] as const) {
      if (value === undefined) continue;
      const logical = collectDefault(program, value, value.scalar);
      if (typeof logical === "string") scalarBounds[key] = logical;
    }
    if (Object.keys(scalarBounds).length) all.scalarBounds = scalarBounds;
  }
  const set = Object.entries(all).filter(([, value]) => value !== undefined);
  return set.length > 0 ? (Object.fromEntries(set) as ConstraintsIR) : undefined;
}
