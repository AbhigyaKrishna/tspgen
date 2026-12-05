import { NoTarget, type Program } from "@typespec/compiler";
import {
  isXmlMediaType,
  type ApiIR,
  type ModelIR,
  type PropertyIR,
  type TypeIR,
  type TypeRef,
  type UnionIR,
  type XmlIR,
} from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic } from "../lib.js";
import type { DeclarationBuilder } from "./declarations.js";
import type { TsXml, TsXmlField, TsXmlName, TsXmlType, TsXmlValue } from "./model.js";

type Named = Extract<TypeRef, { kind: "named" }>;
type Env = ReadonlyMap<string, TypeRef>;

const NO_ENV: Env = new Map();

function xmlName(xml: XmlIR): TsXmlName {
  return { name: xml.name, ...(xml.ns ? { ns: xml.ns } : {}) };
}

/** The media type a body is sent with: its JSON type when it also offers XML (it is then sent as JSON), else the first. */
export function bodyContentType(contentTypes: readonly string[]): string {
  const first = contentTypes[0] ?? "application/json";
  return isXmlMediaType(first) ? (contentTypes.find((t) => /[/+]json(;|$)/i.test(t)) ?? first) : first;
}

/**
 * Describes XML bodies for the generated XML codec. The codec converts between XML and the JSON form of a value, so
 * types and schemas are shared with JSON. What XML cannot express is reported (`unsupported-xml`), and the codec throws.
 */
export class XmlBuilder {
  private readonly types: Record<string, TsXmlType> = {};
  private readonly roots: Record<string, TsXmlName & { value: TsXmlValue }> = {};
  private readonly declared: Map<string, TypeIR>;
  private readonly reported = new Set<string>();

  constructor(
    private readonly program: Program,
    api: ApiIR,
    private readonly builder: DeclarationBuilder,
  ) {
    this.declared = new Map(api.types.map((t) => [t.id, t]));
  }

  /** The generated codec's data, once some body is XML. */
  get result(): Pick<TsXml, "types" | "roots"> | undefined {
    return Object.keys(this.roots).length > 0 ? { types: this.types, roots: this.roots } : undefined;
  }

  /** Registers a body type; returns the codec's key for it. */
  root(ref: TypeRef, where: string): string {
    const key = this.builder.typeUse(ref).text;
    if (Object.hasOwn(this.roots, key)) return key;
    const inner = ref.kind === "nullable" ? ref.of : ref;
    const type = inner.kind === "named" ? this.declared.get(inner.id) : undefined;
    const value: TsXmlValue =
      type?.kind === "model" || (type?.kind === "union" && type.discriminator?.envelope === "none")
        ? this.named(inner as Named, NO_ENV, where)
        : this.unsupported(where, "only a model has a name for its root element");
    const name = type?.kind === "model" && type.xml ? xmlName(type.xml) : { name: type?.name ?? "body" };
    this.roots[key] = { ...name, value };
    return key;
  }

  /** Reports `reason` once per place. */
  unsupported(where: string, reason: string): TsXmlValue {
    if (!this.reported.has(`${where} ${reason}`)) {
      this.reported.add(`${where} ${reason}`);
      reportDiagnostic(this.program, { code: "unsupported-xml", format: { where, reason }, target: NoTarget });
    }
    return { unsupported: `${where}: ${reason}` };
  }

  private value(ref: TypeRef, env: Env, where: string, item?: TsXmlName): TsXmlValue {
    switch (ref.kind) {
      case "nullable":
        return this.value(ref.of, env, where, item);
      case "typeParam": {
        const arg = env.get(ref.name);
        return arg ? this.value(arg, NO_ENV, where, item) : this.unsupported(where, "its type parameter is unknown");
      }
      case "scalar": {
        const use = this.builder.typeUse(ref);
        // Big numbers stay text, which their codecs read exactly; dates have the form of their JSON encoding.
        if (use.big) return "string";
        if (use.date) return use.dateWire === "unixTimestamp" ? "number" : "string";
        return use.text === "number" || use.text === "boolean" ? use.text : "string";
      }
      case "literal":
        return typeof ref.value === "number" ? "number" : typeof ref.value === "boolean" ? "boolean" : "string";
      case "array":
        if (ref.delimiter !== undefined) return "string";
        if (ref.of.kind === "nullable") return this.unsupported(where, "an array item cannot be null");
        if (!item) return this.unsupported(where, "its array items have no element name");
        return { list: this.value(ref.of, env, where), item };
      case "map":
        return ref.of.kind === "nullable"
          ? this.unsupported(where, "a map value cannot be null")
          : { map: this.value(ref.of, env, where) };
      case "named":
        return this.named(ref, env, where);
      case "file":
        return this.unsupported(where, "a file has no XML form");
      case "unknown":
        return this.unsupported(where, "a value of unknown type has no XML form");
    }
  }

  private named(ref: Named, env: Env, where: string): TsXmlValue {
    const type = this.declared.get(ref.id);
    if (!type) return this.unsupported(where, "its type is unknown");
    if (type.kind === "enum") {
      const kinds = new Set(type.members.map((m) => typeof m.value));
      return kinds.size > 1
        ? this.unsupported(where, "an enum mixing numbers and strings has no XML form")
        : kinds.has("number")
          ? "number"
          : "string";
    }
    if (type.kind === "union" && !type.discriminator) return this.scalars(type, env, where);
    const args = (ref.args ?? []).map((arg) => (arg.kind === "typeParam" ? (env.get(arg.name) ?? arg) : arg));
    const key = args.length > 0 ? `${ref.id}<${args.map((arg) => this.builder.typeUse(arg).text).join(", ")}>` : ref.id;
    if (Object.hasOwn(this.types, key)) return { type: key };
    if (type.kind === "union") {
      if (type.discriminator!.envelope === "object")
        return this.unsupported(where, "a discriminated union with an envelope has no XML form");
      this.variants(
        key,
        type.discriminator!.property,
        type.variants.map((v, i) => [v.name ?? String(i), v.type]),
        env,
      );
      return { type: key };
    }
    if (type.tuple) return this.unsupported(where, "a tuple has no XML form");
    const mapping = Object.entries(type.discriminator?.mapping ?? {});
    if (mapping.length > 0) {
      this.variants(
        key,
        type.discriminator!.property,
        mapping.map(([value, id]) => [value, { kind: "named", id }]),
        env,
        type.id,
      );
      return { type: key };
    }
    this.model(key, type, new Map((type.typeParameters ?? []).map((name, i) => [name, args[i]])));
    return { type: key };
  }

  /** A union without a discriminator: scalars read the same way only. */
  private scalars(type: UnionIR, env: Env, where: string): TsXmlValue {
    const values = type.variants
      .filter((v) => !(v.type.kind === "literal" && v.type.value === null))
      .map((v) => this.value(v.type, env, where));
    const kinds = new Set(values.map((v) => (typeof v === "string" ? v : "")));
    if (kinds.size === 1 && !kinds.has("")) return values[0];
    const failed = values.find((v) => typeof v === "object" && "unsupported" in v);
    return failed ?? this.unsupported(where, "XML cannot tell the variants of this union apart");
  }

  private variants(key: string, property: string, cases: [string, TypeRef][], env: Env, self?: string): void {
    const variants: Record<string, TsXmlValue> = {};
    const type: TsXmlType = { by: { key: property, name: property, value: "string" }, variants };
    this.types[key] = type;
    for (const [value, ref] of cases) {
      if (ref.kind === "named" && ref.id === self) {
        this.model(`${key} (itself)`, this.declared.get(self) as ModelIR, NO_ENV);
        variants[value] = { type: `${key} (itself)` };
      } else {
        variants[value] = this.value(ref, env, key);
      }
    }
    for (const variant of Object.values(variants)) {
      const fields = typeof variant === "object" && "type" in variant ? this.types[variant.type]?.fields : undefined;
      if (!fields) continue;
      const declared = fields.find((f) => f.key === property);
      if (declared) type.by = declared;
      else fields.unshift({ key: property, name: property, value: "string", required: true });
    }
  }

  private model(key: string, model: ModelIR, env: Env): void {
    const fields: TsXmlField[] = [];
    const type: TsXmlType = { fields };
    this.types[key] = type;
    const chain = this.builder.chainOf(model);
    const properties = new Map<string, PropertyIR>();
    for (const m of chain) for (const p of m.properties) properties.set(p.name, p);
    for (const p of properties.values()) fields.push(this.field(p, env, `${model.id}.${p.name}`));
    const rest = chain.toReversed().find((m) => m.additionalProperties)?.additionalProperties;
    if (rest) type.rest = this.value(rest, env, `${model.id} (additional properties)`);
    const texts = fields.filter((f) => f.text);
    if (texts.length > 1 || (texts.length === 1 && (type.rest || fields.some((f) => !f.text && !f.attribute)))) {
      for (const f of texts) f.value = this.unsupported(model.id, "text content mixes with other elements");
    }
  }

  private field(p: PropertyIR, env: Env, where: string): TsXmlField {
    const ref = p.type.kind === "nullable" ? p.type.of : p.type;
    const xml = p.xml ?? { name: p.wireName };
    const list = ref.kind === "array" && ref.delimiter === undefined;
    // An array of a type parameter takes the name of the argument's type.
    const param = list && ref.of.kind === "typeParam" ? env.get(ref.of.name) : undefined;
    const item = list ? (param ? this.itemName(param) : xml.item ? xmlName(xml.item) : undefined) : undefined;
    const field: TsXmlField = {
      key: p.wireName,
      ...xmlName(xml),
      value: xml.unwrapped && list ? this.value(ref.of, env, where) : this.value(ref, env, where, item),
      ...(xml.attribute ? { attribute: true as const } : {}),
      ...(xml.unwrapped ? (list ? { unwrapped: true as const } : { text: true as const }) : {}),
      ...(p.optional ? {} : { required: true as const }),
      ...(p.type.kind === "nullable" ? { nullable: true as const } : {}),
    };
    const failed = typeof field.value === "object" && "unsupported" in field.value;
    if ((field.attribute || field.text) && typeof field.value !== "string" && !failed) {
      field.value = this.unsupported(
        where,
        field.attribute ? "an attribute must be a scalar" : "only arrays and scalars can be unwrapped",
      );
    }
    return field;
  }

  private itemName(ref: TypeRef): TsXmlName {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    if (inner.kind === "scalar") return { name: inner.custom?.name ?? inner.name };
    const type = inner.kind === "named" ? this.declared.get(inner.id) : undefined;
    if (type?.kind === "model" && type.xml) return xmlName(type.xml);
    return { name: type?.name ?? "item" };
  }
}
