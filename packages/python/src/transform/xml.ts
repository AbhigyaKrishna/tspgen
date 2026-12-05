import type { ApiIR, EnumIR, ModelIR, PropertyIR, TypeRef, UnionIR, XmlIR } from "@abhigyakrishna/tspgen-core";
import { pyString } from "../naming.js";
import type { PyXml, PyXmlModel } from "./model.js";
import { Unsupported } from "./unsupported.js";

type Env = ReadonlyMap<string, TypeRef>;
type Leaf = "str" | "int" | "float" | "decimal" | "bool";

const XML_NAME = /^[\p{L}_][\p{L}\p{N}_.-]*$/u;
const INTEGER = /^(u?int(8|16|32|64)|integer|safeint)$/;

function tuple(items: string[]): string {
  return items.length === 1 ? `(${items[0]},)` : `(${items.join(", ")})`;
}

/** Describes the XML form of body types as the data `_xml.py` reads; throws `Unsupported` for what XML cannot carry. */
export class XmlBuilder {
  private readonly types: Map<string, ModelIR | EnumIR | UnionIR>;
  /** Finished models by key (a model id, with its type arguments); reserved while being built. */
  private readonly built = new Map<string, PyXmlModel | undefined>();
  private readonly uris = new Map<string, string>();

  constructor(api: ApiIR) {
    this.types = new Map(api.types.map((t) => [t.id, t]));
  }

  get models(): PyXmlModel[] {
    return [...this.built.values()].filter((m): m is PyXmlModel => m !== undefined);
  }

  /** Namespace URI → declared prefix. */
  get prefixes(): [string, string][] {
    return [...this.uris];
  }

  /** The XML form of a body: its root element and shape. */
  body(ref: TypeRef): PyXml {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    const model = inner.kind === "named" ? this.types.get(inner.id) : undefined;
    if (model?.kind !== "model") throw new Unsupported("an XML body must be a model (its name is the root element)");
    const known = new Set(this.built.keys());
    try {
      return {
        root: pyString(this.name(model.xml ?? { name: model.name })),
        shape: this.shape(inner, new Map(), `model '${model.id}'`),
      };
    } catch (error) {
      // Models described on the way may refer to the one that failed.
      for (const key of this.built.keys()) if (!known.has(key)) this.built.delete(key);
      throw error;
    }
  }

  private name(xml: XmlIR): string {
    if (!XML_NAME.test(xml.name)) throw new Unsupported(`'${xml.name}' is not an XML name`);
    if (!xml.ns) return xml.name;
    if (!this.uris.has(xml.ns.namespace)) this.uris.set(xml.ns.namespace, xml.ns.prefix);
    return `{${xml.ns.namespace}}${xml.name}`;
  }

  private resolve(ref: TypeRef, env: Env): TypeRef {
    if (ref.kind === "nullable") return { kind: "nullable", of: this.resolve(ref.of, env) };
    return ref.kind === "typeParam" ? (env.get(ref.name) ?? ref) : ref;
  }

  private shape(ref: TypeRef, env: Env, where: string): string {
    const type = this.resolve(ref, env);
    if (type.kind === "nullable") return this.shape(type.of, env, where);
    const leaf = this.leaf(type);
    if (leaf) return `("text", "${leaf}")`;
    if (type.kind === "map") return `("map", ${this.shape(type.of, env, where)})`;
    if (type.kind === "named") {
      const decl = this.types.get(type.id);
      if (decl?.kind === "model")
        return `("model", ${pyString(
          this.model(
            decl,
            (type.args ?? []).map((a) => this.substitute(a, env)),
          ),
        )})`;
      throw new Unsupported(`${where} uses the union '${type.id}', which has no XML form`);
    }
    if (type.kind === "array") throw new Unsupported(`${where} nests an array whose items have no XML element name`);
    throw new Unsupported(`${where} uses a type (${type.kind}) without an XML form`);
  }

  private substitute(ref: TypeRef, env: Env): TypeRef {
    switch (ref.kind) {
      case "typeParam":
        return env.get(ref.name) ?? ref;
      case "array":
      case "map":
      case "nullable":
        return { ...ref, of: this.substitute(ref.of, env) };
      case "named":
        return ref.args ? { ...ref, args: ref.args.map((a) => this.substitute(a, env)) } : ref;
      case "file":
      case "literal":
      case "scalar":
      case "unknown":
        return ref;
    }
  }

  /** The text form of a scalar, literal, enum or union of those; undefined for other types. */
  private leaf(ref: TypeRef): Leaf | undefined {
    switch (ref.kind) {
      case "nullable":
        return this.leaf(ref.of);
      case "literal":
        if (ref.value === null) return undefined;
        return typeof ref.value === "string"
          ? "str"
          : typeof ref.value === "boolean"
            ? "bool"
            : Number.isInteger(ref.value)
              ? "int"
              : "float";
      case "scalar":
        // An encoded number, date or boolean is decoded from its text by its annotation.
        if (ref.encoding ?? ref.custom?.encoding ?? ref.wireEncoding ?? ref.custom?.wireEncoding) return "str";
        if (INTEGER.test(ref.name)) return "int";
        if (ref.name.startsWith("float")) return "float";
        if (ref.name === "numeric" || ref.name.startsWith("decimal")) return "decimal";
        return ref.name === "boolean" ? "bool" : "str";
      case "named": {
        const type = this.types.get(ref.id);
        if (type?.kind === "enum")
          return this.only(
            type.members.map((m) =>
              typeof m.value === "string" ? "str" : Number.isInteger(m.value) ? "int" : "float",
            ),
            ref.id,
          );
        if (type?.kind !== "union" || type.discriminator || type.events) return undefined;
        const kinds = type.variants
          .filter((v) => !(v.type.kind === "literal" && v.type.value === null))
          .map((v) => this.leaf(v.type));
        return kinds.every((k) => k !== undefined) ? this.only(kinds, ref.id) : undefined;
      }
      case "array":
      case "file":
      case "map":
      case "typeParam":
      case "unknown":
        return undefined;
    }
  }

  /** XML text is untyped: values of different JSON types could not be told apart when decoding. */
  private only(kinds: Leaf[], id: string): Leaf | undefined {
    const distinct = new Set(kinds);
    if (distinct.size > 1)
      throw new Unsupported(`'${id}' mixes ${[...distinct].join(" and ")} values, which XML text cannot tell apart`);
    return kinds[0];
  }

  private model(m: ModelIR, args: TypeRef[]): string {
    const key = args.length ? `${m.id}<${args.map((a) => JSON.stringify(a)).join(",")}>` : m.id;
    if (this.built.has(key)) return key;
    if (m.tuple || m.multipart) throw new Unsupported(`'${m.id}' (a tuple or multipart model) has no XML form`);
    this.built.set(key, undefined);
    this.built.set(
      key,
      this.describe(
        m,
        key,
        new Map((m.typeParameters ?? []).map((p, i) => [p, args[i] ?? { kind: "unknown" as const }])),
      ),
    );
    return key;
  }

  private lineage(m: ModelIR): ModelIR[] {
    const chain: ModelIR[] = [];
    for (let at: ModelIR | undefined = m; at && !chain.includes(at);) {
      chain.unshift(at);
      const base: ModelIR | EnumIR | UnionIR | undefined = at.baseId ? this.types.get(at.baseId) : undefined;
      at = base?.kind === "model" ? base : undefined;
    }
    return chain;
  }

  private describe(m: ModelIR, key: string, env: Env): PyXmlModel {
    const chain = this.lineage(m);
    const properties = new Map<string, PropertyIR>();
    const tags = new Set(chain.map((level) => level.discriminator?.property));
    for (const level of chain) {
      for (const p of level.properties) {
        // A variant's discriminator has the XML form of the base's: it is read before the variant is known.
        const base = tags.has(p.name) ? properties.get(p.name) : undefined;
        properties.set(p.name, base ? { ...p, xml: base.xml } : p);
      }
    }
    const props = [...properties.values()].map((p) => this.property(m, p, env));
    const seen = new Set<string>();
    for (const p of props) {
      const slot = p.mode === "text" ? "text" : `${p.mode === "attribute" ? "@" : ""}${p.element}`;
      if (seen.has(slot))
        throw new Unsupported(
          `two properties of '${m.id}' share the XML ${p.mode === "text" ? "text content" : `name '${p.element}'`}`,
        );
      seen.add(slot);
    }
    const open = chain.find((level) => level.additionalProperties)?.additionalProperties;
    const variants = Object.entries(m.discriminator?.mapping ?? {}).filter(
      ([, id]) => id !== m.id && this.types.get(id)?.kind === "model",
    );
    let discriminator: string | undefined;
    if (variants.length) {
      const name = m.discriminator!.property;
      const tag =
        properties.get(name) ??
        this.lineage(this.types.get(variants[0][1]) as ModelIR)
          .flatMap((l) => l.properties)
          .find((p) => p.name === name);
      if (!tag) throw new Unsupported(`the discriminator '${name}' of '${m.id}' is not a property`);
      const described = this.property(m, tag, env);
      if (described.mode !== "attribute" && described.mode !== "element")
        throw new Unsupported(`the discriminator '${name}' of '${m.id}' is not an XML element or attribute`);
      discriminator = tuple([
        pyString(tag.wireName),
        pyString(described.element),
        described.mode === "attribute" ? "True" : "False",
        `{${variants.map(([value, id]) => `${pyString(value)}: ${pyString(this.model(this.types.get(id) as ModelIR, []))}`).join(", ")}}`,
      ]);
    }
    return {
      key,
      props: props.map((p) => tuple([pyString(p.wire), pyString(p.element), pyString(p.mode), p.shape])),
      ...(open ? { extra: this.shape(open, env, `additional properties of '${m.id}'`) } : {}),
      ...(discriminator ? { discriminator } : {}),
    };
  }

  private property(
    m: ModelIR,
    p: PropertyIR,
    env: Env,
  ): { wire: string; element: string; mode: "element" | "attribute" | "text" | "items"; shape: string } {
    const where = `property '${p.name}' of '${m.id}'`;
    const xml = p.xml ?? { name: p.name };
    const element = this.name(xml);
    const resolved = this.resolve(p.type, env);
    const type = resolved.kind === "nullable" ? this.resolve(resolved.of, env) : resolved;
    const leaf = this.leaf(type);
    if (type.kind === "array") {
      const item = type.of.kind === "nullable" ? undefined : this.resolve(type.of, env);
      if (type.delimiter !== undefined) {
        const kind = item && this.leaf(item);
        if (!kind) throw new Unsupported(`${where} joins items that are not text`);
        return {
          wire: p.wireName,
          element,
          mode: xml.attribute ? "attribute" : xml.unwrapped ? "text" : "element",
          shape: `("joined", ${pyString(type.delimiter)}, "${kind}")`,
        };
      }
      if (!item || item.kind === "nullable")
        throw new Unsupported(`${where} is an array with null items, which XML cannot carry`);
      if (xml.attribute) throw new Unsupported(`${where} is an array used as an XML attribute`);
      const shape = this.shape(item, env, where);
      if (xml.unwrapped) return { wire: p.wireName, element, mode: "items", shape };
      return {
        wire: p.wireName,
        element,
        mode: "element",
        shape: `("list", ${pyString(this.itemName(type.of, item, xml.item, where))}, ${shape})`,
      };
    }
    if (xml.attribute) {
      if (!leaf) throw new Unsupported(`${where} is not text, so it cannot be an XML attribute`);
      const text = `("text", "${leaf}")`;
      return {
        wire: p.wireName,
        element,
        mode: "attribute",
        shape: resolved.kind === "nullable" && !p.optional ? `("nullable", ${text})` : text,
      };
    }
    if (xml.unwrapped) {
      if (!leaf) throw new Unsupported(`${where} is @unwrapped but neither an array nor text`);
      return { wire: p.wireName, element, mode: "text", shape: `("text", "${leaf}")` };
    }
    const shape = this.shape(type, env, where);
    // A null is an absent element; without the element an optional property is unset instead.
    return {
      wire: p.wireName,
      element,
      mode: "element",
      shape: resolved.kind === "nullable" && !p.optional ? `("nullable", ${shape})` : shape,
    };
  }

  /** Item element name; a type parameter's is the name of the type argument. */
  private itemName(declared: TypeRef, item: TypeRef, xml: XmlIR | undefined, where: string): string {
    if (declared.kind !== "typeParam" && xml) return this.name(xml);
    if (item.kind === "named") {
      const type = this.types.get(item.id);
      if (type) return this.name(type.kind === "model" && type.xml ? type.xml : { name: type.name });
    }
    if (item.kind === "scalar" && !item.custom) return this.name({ name: item.name });
    throw new Unsupported(`the items of ${where} have no XML element name`);
  }
}
