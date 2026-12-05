import { NoTarget, type Program } from "@typespec/compiler";
import { isRecord } from "./features.js";
import type { DecoratorData } from "./ir/types.js";
import { reportDiagnostic } from "./lib.js";

export type MetaData = Record<string, unknown>;
/** Metadata by scope: "*", "<language>", "<language>:<target>". */
export type MetaScopes = Record<string, MetaData>;

export const META_DECORATOR = "TspGen.meta";

function setOwn(obj: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

function getOwn<T>(obj: Record<string, T> | undefined, key: string): T | undefined {
  return obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Key-by-key merge; `b` wins, except arrays on both sides are concatenated and `features` objects merge by key. */
export function mergeMeta(a: MetaData, b: MetaData): MetaData {
  const out: MetaData = {};
  for (const [key, value] of Object.entries(a)) setOwn(out, key, value);
  for (const [key, value] of Object.entries(b)) {
    const current = getOwn(out, key);
    if (Array.isArray(current) && Array.isArray(value))
      setOwn(out, key, [...(current as unknown[]), ...(value as unknown[])]);
    else if (key === "features" && isRecord(current) && isRecord(value)) {
      const merged: MetaData = {};
      for (const [fk, fv] of Object.entries(current)) setOwn(merged, fk, fv);
      for (const [fk, fv] of Object.entries(value)) setOwn(merged, fk, fv);
      setOwn(out, key, merged);
    } else setOwn(out, key, value);
  }
  return out;
}

export function mergeScopes(a: MetaScopes, b: MetaScopes): MetaScopes {
  const out: MetaScopes = {};
  for (const [scope, data] of Object.entries(a)) setOwn(out, scope, data);
  for (const [scope, data] of Object.entries(b)) setOwn(out, scope, mergeMeta(getOwn(out, scope) ?? {}, data));
  return out;
}

/** Metadata scopes from `@TspGen.meta` applications (in source order). */
export function metaScopes(decorators: DecoratorData | undefined): MetaScopes {
  const scopes: MetaScopes = {};
  for (const [scope, data] of decorators?.[META_DECORATOR] ?? []) {
    if (typeof scope !== "string" || !isRecord(data)) continue;
    setOwn(scopes, scope, mergeMeta(getOwn(scopes, scope) ?? {}, data));
  }
  return scopes;
}

/** Effective metadata for a language (and optionally one of its targets): "*" → language → language:target. */
export function resolveMeta(scopes: MetaScopes | undefined, language: string, target?: string): MetaData {
  const order = ["*", language, ...(target ? [`${language}:${target}`] : [])];
  return order.reduce<MetaData>((acc, scope) => mergeMeta(acc, getOwn(scopes, scope) ?? {}), {});
}

function invalid(program: Program, key: string, where: string, expected: string): undefined {
  reportDiagnostic(program, { code: "invalid-meta", format: { key, where, expected }, target: NoTarget });
  return undefined;
}

/** A string or list of strings; [] when absent or invalid. */
export function metaStrings(program: Program, meta: MetaData, key: string, where: string): string[] {
  const value = getOwn(meta, key);
  if (value === undefined) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value;
  invalid(program, key, where, "a string or a list of strings");
  return [];
}

export function metaBoolean(program: Program, meta: MetaData, key: string, where: string): boolean | undefined {
  const value = getOwn(meta, key);
  if (value === undefined || typeof value === "boolean") return value;
  return invalid(program, key, where, "a boolean");
}

export function metaNumber(program: Program, meta: MetaData, key: string, where: string): number | undefined {
  const value = getOwn(meta, key);
  if (value === undefined || typeof value === "number") return value;
  return invalid(program, key, where, "a number");
}

export function metaObject(program: Program, meta: MetaData, key: string, where: string): MetaData | undefined {
  const value = getOwn(meta, key);
  if (value === undefined || isRecord(value)) return value;
  return invalid(program, key, where, "an object");
}

/** A list of objects; [] when absent or invalid. */
export function metaObjects(program: Program, meta: MetaData, key: string, where: string): MetaData[] {
  const value = getOwn(meta, key);
  if (value === undefined) return [];
  if (Array.isArray(value) && value.every(isRecord)) return value;
  invalid(program, key, where, "a list of objects");
  return [];
}
