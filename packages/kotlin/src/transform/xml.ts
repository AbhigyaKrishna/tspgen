import type { ApiIR, ModelIR, PropertyIR, TypeIR, TypeRef, XmlIR } from "@abhigyakrishna/tspgen-core";
import { kotlinString } from "../kotlin-string.js";
import { camel, identifier } from "../naming.js";

/** One model's entry in the generated `XmlShapes`. */
export interface XmlShapeDecl {
  name: string;
  /** Kotlin `XmlProperty(…)` expressions. */
  properties: string[];
}

/** An XML body: the Kotlin expression of its `XmlBody`. */
export interface XmlBodyUse {
  expr: string;
  imports: string[];
}

class Unsupported extends Error {}

type Env = Readonly<Record<string, TypeRef>>;

/** Shapes of the models XML bodies use: how each JSON value the models' serializers write maps to XML. */
export class XmlBuilder {
  readonly shapes = new Map<string, XmlShapeDecl>();
  readonly package: string;
  private readonly types: Map<string, TypeIR>;
  private readonly names = new Set<string>();
  used = false;

  constructor(
    api: ApiIR,
    modelsPackage: string,
    private readonly preciseNumbers: boolean,
  ) {
    this.package = `${modelsPackage}.xml`;
    this.types = new Map(api.types.map((t) => [t.id, t]));
  }

  /** The XML body `ref` is, or why it has none. A failing body leaves no shapes behind. */
  body(ref: TypeRef): XmlBodyUse | { reason: string } {
    const shapes = new Map(this.shapes);
    const names = new Set(this.names);
    try {
      const model = ref.kind === "named" ? this.types.get(ref.id) : undefined;
      if (model?.kind !== "model") throw new Unsupported("only a model can be the root element of an XML body");
      const shape = this.shape(ref, {}, model.name);
      this.used = true;
      return {
        expr: `XmlBody(${xmlName(model.xml ?? { name: model.name })}, ${shape})`,
        imports: ["XmlBody", "XmlName", "XmlShapes"].map((name) => `${this.package}.${name}`),
      };
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      this.shapes.clear();
      for (const [id, shape] of shapes) this.shapes.set(id, shape);
      this.names.clear();
      for (const name of names) this.names.add(name);
      return { reason: error.message };
    }
  }

  private shape(ref: TypeRef, env: Env, where: string, item?: XmlIR): string {
    switch (ref.kind) {
      case "nullable":
        return this.shape(ref.of, env, where, item);
      case "typeParam":
        return this.shape(env[ref.name] ?? { kind: "unknown" }, {}, where, item);
      case "array":
        if (ref.delimiter !== undefined) return "XmlScalar.TEXT";
        if (!item) throw new Unsupported(`${where} is a list whose items have no XML name`);
        return `XmlArray(${xmlName(item)}, ${this.shape(ref.of, env, `an item of ${where}`)})`;
      case "map":
        return `XmlMap(${this.shape(ref.of, env, `a value of ${where}`)})`;
      case "scalar":
        return `XmlScalar.${this.scalar(ref)}`;
      case "literal":
        return `XmlScalar.${literalKind(ref.value, where)}`;
      case "named":
        return this.named(ref, env, where);
      case "file":
      case "unknown":
        throw new Unsupported(`${where} has the type ${ref.kind}, which has no XML form`);
    }
  }

  private scalar(ref: Extract<TypeRef, { kind: "scalar" }>): string {
    if (ref.name === "boolean") return ref.wireEncoding?.type === "string" ? "TEXT" : "BOOLEAN";
    const numeric = ref.wireEncoding
      ? ref.wireEncoding.type !== "string"
      : ref.encoding !== "string" &&
        (/^(u?int|integer|safeint|float|numeric)/.test(ref.name) ||
          (this.preciseNumbers && ref.name.startsWith("decimal")));
    if (numeric) return "NUMBER";
    return ref.name === "string" || ref.name === "url" ? "TEXT" : "TOKEN";
  }

  private named(ref: Extract<TypeRef, { kind: "named" }>, env: Env, where: string): string {
    const type = this.types.get(ref.id);
    if (type?.kind === "enum")
      return `XmlScalar.${oneKind(
        type.members.map((m) => literalKind(m.value, where)),
        where,
      )}`;
    if (type?.kind === "union") {
      if (type.discriminator || type.variants.some((v) => v.type.kind !== "literal" && v.type.kind !== "scalar")) {
        throw new Unsupported(`${where} is the union ${type.name}, which has no XML form`);
      }
      // String unions are enums (or open enums); other scalar unions are read by their JSON kind, which XML text lacks.
      return `XmlScalar.${oneKind(
        type.variants.map((v) =>
          v.type.kind === "literal"
            ? literalKind(v.type.value, where)
            : v.type.kind === "scalar"
              ? this.scalar(v.type)
              : "TEXT",
        ),
        where,
      )}`;
    }
    if (type?.kind !== "model") throw new Unsupported(`${where} has an unknown type`);
    const args = ref.args?.map((arg) => substitute(arg, env));
    const key = args?.length ? `${ref.id}<${JSON.stringify(args)}>` : ref.id;
    const existing = this.shapes.get(key);
    if (existing) return `XmlShapes.${existing.name}`;
    const base = camel(type.name);
    let name = base;
    for (let i = 2; this.names.has(name); i++) name = `${base}${i}`;
    this.names.add(name);
    const decl: XmlShapeDecl = { name: identifier(name), properties: [] };
    this.shapes.set(key, decl);
    const inner: Env = Object.fromEntries(
      (type.typeParameters ?? []).map((p, i) => [p, args?.[i] ?? { kind: "unknown" as const }]),
    );
    decl.properties = this.properties(type, inner);
    return `XmlShapes.${decl.name}`;
  }

  private properties(model: ModelIR, env: Env): string[] {
    const chain: ModelIR[] = [];
    for (let m: ModelIR | undefined = model; m;) {
      chain.unshift(m);
      const parent: TypeIR | undefined = m.baseId ? this.types.get(m.baseId) : undefined;
      m = parent?.kind === "model" ? parent : undefined;
    }
    if (chain.some((m) => m.discriminator))
      throw new Unsupported(`${model.name} is polymorphic (@discriminator), which has no XML form`);
    if (chain.some((m) => m.additionalProperties))
      throw new Unsupported(
        `${model.name} has additional properties next to its own; declare a Record property instead`,
      );
    if (model.tuple) throw new Unsupported(`${model.name} is a tuple, which has no XML form`);
    const byName = new Map<string, PropertyIR>();
    for (const m of chain) for (const p of m.properties) byName.set(p.name, p);
    const props = [...byName.values()];
    const taken = new Map<string, string>();
    for (const p of props) {
      const key = `${p.xml?.attribute ? "@" : ""}{${p.xml?.ns?.namespace ?? ""}}${p.xml?.unwrapped && !isArray(p.type) ? "#text" : (p.xml?.name ?? p.wireName)}`;
      const other = taken.get(key);
      if (other) throw new Unsupported(`${model.name}.${other} and ${model.name}.${p.name} have the same XML name`);
      taken.set(key, p.name);
    }
    const text = props.find((p) => p.xml?.unwrapped && !isArray(p.type));
    if (text && props.some((p) => p !== text && !p.xml?.attribute)) {
      throw new Unsupported(`${model.name}.${text.name} is the element's text next to child elements (mixed content)`);
    }
    return props.map((p) => this.property(model, p, env));
  }

  private property(model: ModelIR, p: PropertyIR, env: Env): string {
    const where = `${model.name}.${p.name}`;
    const type = p.type.kind === "nullable" ? p.type.of : p.type;
    const array = isArray(p.type);
    const shape = this.shape(p.type, env, where, p.xml?.item);
    const scalar = shape.startsWith("XmlScalar.");
    if (p.xml?.attribute && !scalar) throw new Unsupported(`${where} is an attribute but not a scalar`);
    if (p.xml?.unwrapped && !array && !scalar)
      throw new Unsupported(`${where} is unwrapped but neither a list nor a scalar`);
    if (p.xml?.unwrapped && array && type.kind === "array" && type.of.kind === "array")
      throw new Unsupported(`${where} is an unwrapped list of lists`);
    const flags = [
      ...(p.xml?.attribute ? ["attribute = true"] : []),
      ...(p.xml?.unwrapped ? ["unwrapped = true"] : []),
      ...(p.optional ? ["optional = true"] : []),
      ...(p.type.kind === "nullable" ? ["nullable = true"] : []),
    ];
    return `XmlProperty(${[kotlinString(p.wireName), xmlName(p.xml ?? { name: p.wireName }), shape, ...flags].join(", ")})`;
  }
}

function isArray(ref: TypeRef): boolean {
  const type = ref.kind === "nullable" ? ref.of : ref;
  return type.kind === "array" && type.delimiter === undefined;
}

function literalKind(value: unknown, where: string): string {
  if (typeof value === "string") return "TEXT";
  if (typeof value === "number") return "NUMBER";
  if (typeof value === "boolean") return "BOOLEAN";
  throw new Unsupported(`${where} is the literal null, which has no XML form`);
}

function oneKind(kinds: string[], where: string): string {
  const [first, ...others] = new Set(kinds);
  if (!first || others.length > 0)
    throw new Unsupported(`${where} mixes text, numbers or booleans, which XML text does not tell apart`);
  return first;
}

function substitute(ref: TypeRef, env: Env): TypeRef {
  if (ref.kind === "typeParam") return env[ref.name] ?? ref;
  if (ref.kind === "array" || ref.kind === "map" || ref.kind === "nullable")
    return { ...ref, of: substitute(ref.of, env) };
  if (ref.kind === "named" && ref.args) return { ...ref, args: ref.args.map((arg) => substitute(arg, env)) };
  return ref;
}

function xmlName(xml: XmlIR): string {
  return `XmlName(${[xml.name, ...(xml.ns ? [xml.ns.namespace, xml.ns.prefix] : [])].map(kotlinString).join(", ")})`;
}
