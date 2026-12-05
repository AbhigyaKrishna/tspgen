import {
  isXmlBody,
  type ApiIR,
  type ModelIR,
  type PropertyIR,
  type TypeRef,
  type XmlIR,
  type XmlPropertyIR,
} from "@abhigyakrishna/tspgen-core";
import type { GoIR } from "./model.js";
import { delimitedType, isEnumUnion, typeIndex } from "./type-map.js";

const XML_NAME = /^[\p{L}_][\p{L}\p{N}_.-]*$/u;

function bodyTypes(api: ApiIR): TypeRef[] {
  return api.services
    .flatMap((service) => service.groups)
    .flatMap((group) => group.operations)
    .flatMap((op) => [
      ...(op.body?.kind === "single" && isXmlBody(op.body.contentTypes) ? [op.body.type] : []),
      ...op.responses.flatMap((response) =>
        response.body && isXmlBody(response.body.contentTypes) ? [response.body.type] : [],
      ),
    ]);
}

/** Ids of the models XML bodies reach; empty without XML bodies. */
export function xmlModels(api: ApiIR): Set<string> {
  const types = typeIndex(api);
  const found = new Set<string>();
  const visit = (ref: TypeRef): void => {
    if (ref.kind === "array" || ref.kind === "map" || ref.kind === "nullable") return visit(ref.of);
    if (ref.kind !== "named") return;
    for (const arg of ref.args ?? []) visit(arg);
    const model = types.get(ref.id);
    if (model?.kind !== "model" || found.has(model.id)) return;
    found.add(model.id);
    if (model.baseId) visit({ kind: "named", id: model.baseId });
    for (const property of model.properties) visit(property.type);
  };
  for (const ref of bodyTypes(api)) visit(ref);
  return found;
}

/** Whether an HTTP parameter, header or XML body carries bytes as base64 text. */
export function usesBytesText(api: ApiIR): boolean {
  const bytes = (ref: TypeRef): boolean =>
    ref.kind === "scalar" ? ref.name === "bytes" : ref.kind === "array" && bytes(ref.of);
  return (
    xmlModels(api).size > 0 ||
    api.services
      .flatMap((service) => service.groups)
      .flatMap((group) => group.operations)
      .some(
        (op) =>
          op.params.some((param) => bytes(param.type)) ||
          op.responses.some((response) => response.headers.some((header) => bytes(header.type))),
      )
  );
}

function qualified(xml: XmlIR): string {
  return `${xml.ns?.prefix ?? ""}|${xml.ns?.namespace ?? ""}|${xml.name}`;
}

/** Field tag value: kind, element (or attribute) name, item element name. */
export function xmlTag(xml: XmlPropertyIR, ref: TypeRef): string {
  const type = ref.kind === "nullable" ? ref.of : ref;
  const list = type.kind === "array" && !delimitedType(type.delimiter);
  const kind = xml.attribute ? "attr" : !xml.unwrapped ? "element" : list ? "list" : "text";
  return `${kind}|${qualified(xml)}|${xml.item && list ? qualified(xml.item) : "||"}`;
}

function nameReason(xml: XmlIR, where: string): string | undefined {
  if (!XML_NAME.test(xml.name)) return `${where} has the invalid XML name ${JSON.stringify(xml.name)}`;
  if (!xml.ns) return undefined;
  if (xml.ns.prefix && (!XML_NAME.test(xml.ns.prefix) || /^xml/i.test(xml.ns.prefix)))
    return `${where} has the invalid XML namespace prefix ${JSON.stringify(xml.ns.prefix)}`;
  if (!xml.ns.namespace || /[|"`\\]/.test(xml.ns.namespace))
    return `${where} has the invalid XML namespace ${JSON.stringify(xml.ns.namespace)}`;
  return undefined;
}

class XmlCheck {
  private readonly seen = new Set<string>();
  constructor(private readonly ir: GoIR) {}

  /** Text of an element or attribute. */
  private text(ref: TypeRef): boolean {
    if (ref.kind === "scalar") return true;
    if (ref.kind === "literal") return ref.value !== null;
    if (ref.kind === "array") return delimitedType(ref.delimiter) !== undefined;
    if (ref.kind !== "named") return false;
    const type = typeIndex(this.ir.api).get(ref.id);
    if (type?.kind === "enum" || (type && isEnumUnion(type))) return true;
    const decl = this.ir.declarations.find((item) => item.id === ref.id);
    return decl?.kind === "union" && decl.text;
  }

  /** An element's content: text or a model. */
  private content(ref: TypeRef, where: string): string | undefined {
    if (ref.kind === "typeParam" || this.text(ref)) return undefined;
    if (ref.kind !== "named") return `${where} (${ref.kind}) has no XML form`;
    for (const arg of ref.args ?? []) {
      const reason = this.content(arg, `a type argument of ${where}`);
      if (reason) return reason;
    }
    const model = typeIndex(this.ir.api).get(ref.id);
    const decl = this.ir.declarations.find((item) => item.id === ref.id);
    if (model?.kind !== "model" || decl?.kind !== "struct")
      return `${where} is a union or discriminated model, which has no XML form`;
    if (decl.tags.length) return `${where} is a discriminated variant, which has no XML form`;
    return this.model(model);
  }

  private property(model: ModelIR, property: PropertyIR): string | undefined {
    const where = `${model.name}.${property.name}`;
    const xml = property.xml;
    if (!xml) return `${where} has no XML description`;
    const reason = nameReason(xml, where);
    if (reason) return reason;
    const ref = property.type.kind === "nullable" ? property.type.of : property.type;
    if (xml.attribute) {
      if (xml.ns && !xml.ns.prefix) return `attribute ${where} needs a namespace prefix`;
      return this.text(ref) ? undefined : `attribute ${where} must be a scalar, enum or delimited list`;
    }
    if (ref.kind === "array" && !delimitedType(ref.delimiter)) {
      if (ref.of.kind === "typeParam")
        return `${where} is an array of a template parameter, whose XML item name is unknown`;
      const itemReason = !xml.unwrapped && xml.item ? nameReason(xml.item, `an item of ${where}`) : undefined;
      return itemReason ?? this.content(ref.of, `an item of ${where}`);
    }
    if (xml.unwrapped) return this.text(ref) ? undefined : `@unwrapped ${where} must be an array or text`;
    if (ref.kind === "map") return this.content(ref.of, `a value of ${where}`);
    return this.content(ref, where);
  }

  model(model: ModelIR): string | undefined {
    if (this.seen.has(model.id)) return undefined;
    this.seen.add(model.id);
    const types = typeIndex(this.ir.api);
    const chain: ModelIR[] = [];
    for (let current: ModelIR | undefined = model; current;) {
      chain.unshift(current);
      const base: unknown = current.baseId ? types.get(current.baseId) : undefined;
      current =
        (base as ModelIR | undefined)?.kind === "model" && !chain.includes(base as ModelIR)
          ? (base as ModelIR)
          : undefined;
    }
    if (model.tuple) return `tuple ${model.name} has no XML form`;
    if (chain.some((item) => item.additionalProperties))
      return `${model.name} has additional properties, which have no XML form`;
    const properties = [
      ...new Map(chain.flatMap((item) => item.properties).map((property) => [property.name, property])).values(),
    ];
    const names = new Set<string>();
    for (const property of properties) {
      const reason = this.property(model, property);
      if (reason) return reason;
      const xml = property.xml!;
      const key = `${xml.attribute ? "@" : ""}${xml.ns?.namespace ?? ""}|${xml.name}`;
      const text = xml.unwrapped && xmlTag(xml, property.type).startsWith("text|");
      if (!text && names.has(key)) return `${model.name} uses the XML name ${JSON.stringify(xml.name)} twice`;
      if (!text) names.add(key);
      if (text && properties.some((other) => other !== property && !other.xml?.attribute)) {
        return `${model.name} mixes text with elements`;
      }
    }
    return undefined;
  }

  root(ref: TypeRef): { root: string } | string {
    const model = ref.kind === "named" ? typeIndex(this.ir.api).get(ref.id) : undefined;
    if (model?.kind !== "model" || !model.xml) return "XML bodies must be models (or a string or bytes of raw XML)";
    if (model.id.startsWith("$anon")) return "an XML body needs a named model for its root element";
    const reason = nameReason(model.xml, model.name) ?? this.content(ref, model.name);
    return reason ?? { root: qualified(model.xml) };
  }
}

/** Root element of an XML body, or why it has none. */
export function xmlRoot(ref: TypeRef, ir: GoIR): { root: string } | string {
  return new XmlCheck(ir).root(ref);
}
