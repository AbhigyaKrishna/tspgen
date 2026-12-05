import {
  getEntityName,
  getFormat,
  getNamespaceFullName,
  getTypeName,
  isArrayModelType,
  isNullType,
  isTemplateInstance,
  type DiagnosticTarget,
  type Entity,
  type Enum,
  type Model,
  type ModelProperty,
  type Program,
  type Scalar,
  type Type,
  type Union,
} from "@typespec/compiler";
import { getHttpPart } from "@typespec/http";
import { pascal } from "../naming.js";

/** `@format` nearest along a scalar's own base chain (e.g. "uuid"), as `{ format }`. */
export function scalarFormat(program: Program, scalar: Scalar): { format?: string } {
  for (let current: Scalar | undefined = scalar; current; current = current.baseScalar) {
    const format = getFormat(program, current);
    if (format) return { format };
  }
  return {};
}

/** "text/plain" for string payloads (scalars deriving from string, string literals), "application/json" otherwise. */
export function defaultEventContentType(type: Type): string {
  if (type.kind === "String") return "text/plain";
  for (let current = type.kind === "Scalar" ? type : undefined; current; current = current.baseScalar) {
    if (current.name === "string" && current.namespace && getNamespaceFullName(current.namespace) === "TypeSpec") {
      return "text/plain";
    }
  }
  return "application/json";
}

/** What distinguishes versions of a declaration: its properties, members or variants. */
export function shape(type: Type): string {
  if (type.kind === "Model") {
    const base = type.baseModel ? `extends:${typeId(type.baseModel)}|` : "";
    const indexer = type.indexer ? `[${typeId(type.indexer.value)}]|` : "";
    return (
      base +
      indexer +
      [...type.properties.values()].map((p) => `${p.name}${p.optional ? "?" : ""}:${typeId(p.type)}`).join(",")
    );
  }
  if (type.kind === "Enum") {
    return [...type.members.values()].map((m) => `${m.name}=${m.value ?? m.name}`).join(",");
  }
  if (type.kind === "Union") {
    return [...type.variants.values()].map((v) => `${String(v.name)}:${typeId(v.type)}`).join(",");
  }
  return "";
}

/** The root of a `sourceProperty` chain: where a `model … is …` or `...spread` copy's property originates. */
export function rootProperty(prop: ModelProperty): ModelProperty {
  let current = prop;
  while (current.sourceProperty) current = current.sourceProperty;
  return current;
}

/**
 * The dedupe key and diagnostic target for an `unsupported-encoding` report on `source`: the node where `@encode`
 * was actually written. Spread, `model … is …` and template-instantiated copies of a property share their origin's
 * node, so keying on the node collapses every copy of the same declared `@encode` into one warning.
 */
export function declaringEncodeTarget(source: ModelProperty | Scalar): { key: unknown; target: DiagnosticTarget } {
  const root = source.kind === "ModelProperty" ? rootProperty(source) : source;
  const target: DiagnosticTarget = root.node ?? root;
  return { key: target, target };
}

/** The `bytes` scalar or a scalar extending it. */
export function isBytes(type: Type): boolean {
  for (let current = type.kind === "Scalar" ? type : undefined; current; current = current.baseScalar) {
    if (current.name === "bytes" && current.namespace && getNamespaceFullName(current.namespace) === "TypeSpec")
      return true;
  }
  return false;
}

/** `HttpPart<T>` or `HttpPart<T>[]`. */
export function isPartType(program: Program, type: Type): boolean {
  if (type.kind !== "Model") return false;
  if (getHttpPart(program, type)) return true;
  return (
    isArrayModelType(type) &&
    type.indexer.value.kind === "Model" &&
    getHttpPart(program, type.indexer.value) !== undefined
  );
}

/** Whether `model` declares (not inherits) `HttpPart` properties. */
export function hasParts(program: Program, model: Model): boolean {
  return [...model.properties.values()].some((p) => isPartType(program, p.type));
}

export function literalValues(type: Type): (string | number | boolean)[] {
  if (type.kind === "String" || type.kind === "Number" || type.kind === "Boolean") return [type.value];
  if (type.kind === "EnumMember") return [type.value ?? type.name];
  if (type.kind === "UnionVariant") return literalValues(type.type);
  if (type.kind === "Union") return [...type.variants.values()].flatMap((v) => literalValues(v.type));
  return [];
}

export function templateArgsName(type: Model | Union | Enum): string {
  const args = (type as { templateMapper?: { args: readonly unknown[] } }).templateMapper?.args ?? [];
  return args
    .map((raw) => {
      if (!raw || typeof raw !== "object") return "";
      const a =
        "entityKind" in raw &&
        raw.entityKind === "Indeterminate" &&
        "type" in raw &&
        raw.type &&
        typeof raw.type === "object"
          ? raw.type
          : raw;
      if ("kind" in a && (a.kind === "String" || a.kind === "Number" || a.kind === "Boolean") && "value" in a) {
        return pascal(String(a.value));
      }
      if (
        "valueKind" in a &&
        (a.valueKind === "StringValue" || a.valueKind === "NumericValue" || a.valueKind === "BooleanValue") &&
        "value" in a
      ) {
        return pascal(String(a.value));
      }
      if (!("name" in a) || typeof a.name !== "string") return "";
      const nested =
        "kind" in a && (a.kind === "Model" || a.kind === "Union" || a.kind === "Enum")
          ? templateArgsName(a as Model | Union | Enum)
          : "";
      return pascal(a.name) + nested;
    })
    .join("");
}

/**
 * `getTypeName`, except that template instances of unions keep their arguments (`S.Maybe<int32>`) — the compiler
 * prints a union instance as its bare name, so instances would share an id — including when nested in another
 * instance's arguments.
 */
export function typeId(entity: Entity): string {
  if (!isType(entity)) return getEntityName(entity);
  if (entity.kind === "Union") {
    if (entity.name && isTemplateInstance(entity))
      return `${getTypeName(entity)}${templateArgsId(entity.templateMapper.args)}`;
    if (!entity.name && entity.expression) return [...entity.variants.values()].map((v) => typeId(v.type)).join(" | ");
    return getTypeName(entity);
  }
  if (entity.kind === "Model") {
    if (isArrayModelType(entity) && entity.name === "Array") return `${typeId(entity.indexer.value)}[]`;
    if (entity.name && isTemplateInstance(entity)) {
      const args = entity.templateMapper.args;
      const name = getTypeName(entity);
      const suffix = `<${args.map((a) => getEntityName(a)).join(", ")}>`;
      if (name.endsWith(suffix)) return name.slice(0, -suffix.length) + templateArgsId(args);
    }
    return getTypeName(entity);
  }
  if (entity.kind === "Tuple") {
    return `[${entity.values.map(typeId).join(", ")}]`;
  }
  return getTypeName(entity);
}

function templateArgsId(args: readonly Entity[]): string {
  return args.length ? `<${args.map(typeId).join(", ")}>` : "";
}

export function splitNamespace(fullName: string): string[] {
  return fullName ? fullName.split(".") : [];
}

export function templateArgTypes(model: Model): Type[] {
  return (model.templateMapper?.args ?? []).filter(
    (arg): arg is Type =>
      typeof arg === "object" &&
      arg !== null &&
      (arg as { entityKind?: string }).entityKind === "Type" &&
      (arg as Type).kind !== "Intrinsic",
  );
}

export function isType(entity: unknown): entity is Type {
  return typeof entity === "object" && entity !== null && (entity as { entityKind?: string }).entityKind === "Type";
}

/** Whether a decorator named `name` is applied to `type` (also on template declarations, where it does not run). */
export function applies(type: Model, name: string): boolean {
  return type.decorators.some((d) => d.definition?.name === `@${name}` || d.decorator.name === `$${name}`);
}

/** The scalar of `Scalar` or of an anonymous `Scalar | null`; undefined otherwise. */
export function constrainedScalar(type: Type): Scalar | undefined {
  if (type.kind === "Scalar") return type;
  if (type.kind !== "Union" || type.name) return undefined;
  const variants = [...type.variants.values()];
  const nonNull = variants.filter((v) => !isNullType(v.type));
  return nonNull.length === 1 && nonNull.length < variants.length && nonNull[0].type.kind === "Scalar"
    ? nonNull[0].type
    : undefined;
}

/** Constraint precedence follows the nearest scalar before its base scalars. */
export function scalarChain(scalar: Scalar): Scalar[] {
  const chain: Scalar[] = [];
  for (let current: Scalar | undefined = scalar; current; current = current.baseScalar) chain.push(current);
  return chain;
}

/** Whether `scalar` is declared in the built-in `TypeSpec` namespace. */
export function isStdScalar(scalar: Scalar): boolean {
  return scalar.namespace !== undefined && getNamespaceFullName(scalar.namespace) === "TypeSpec";
}

/** Built-in `TypeSpec` root scalar name of `scalar`, optionally unwrapping `unixTimestamp32` for wire encodings. */
export function stdScalarName(scalar: Scalar, wireEncodings = false): string {
  let current = scalar;
  while (current.baseScalar && !isStdScalar(current)) current = current.baseScalar;
  if (wireEncodings && current.name === "unixTimestamp32" && current.baseScalar) current = current.baseScalar;
  return current.name;
}
