import type { ModelIR, TypeIR, TypeRef } from "@abhigyakrishna/tspgen-core";
import type { DeclarationBuilder } from "./declarations.js";
import type { JavaXmlBody, JavaXmlModel, JavaXmlProp } from "./model.js";
import { Unsupported } from "./unsupported.js";

/** Collects XML descriptors for models used in XML request/response bodies. */
export class XmlBuilder {
  readonly models: JavaXmlModel[] = [];
  private readonly byKey = new Map<string, JavaXmlModel>();
  private readonly prefixes = new Map<string, string>();

  constructor(private readonly types: DeclarationBuilder) {}

  xmlPrefixes(): [string, string][] {
    return [...this.prefixes.entries()];
  }

  private recordNs(ns?: { namespace: string; prefix: string }): string | undefined {
    if (!ns) return undefined;
    if (ns.prefix && !this.prefixes.has(ns.namespace)) {
      this.prefixes.set(ns.namespace, ns.prefix);
    }
    return ns.namespace;
  }

  body(ref: TypeRef): JavaXmlBody {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    if (inner.kind === "array") {
      const item = inner.of.kind === "nullable" ? inner.of.of : inner.of;
      if (inner.of.kind === "nullable") throw new Unsupported("nullable array items in XML");
      const child = this.body(item);
      return {
        rootName: `${child.rootName}List`,
        ...(child.rootNs ? { rootNs: child.rootNs } : {}),
        modelKey: child.modelKey,
        isArray: true,
        itemName: child.rootName,
      };
    }
    if (inner.kind !== "named") {
      throw new Unsupported(`non-model XML body '${inner.kind}'`);
    }
    const t = this.types.typesById.get(inner.id);
    if (t?.kind !== "model") {
      throw new Unsupported(`XML body '${inner.id}' is not a model`);
    }
    if (t.tuple) throw new Unsupported(`tuple model '${t.id}' in XML`);
    if (t.discriminator) throw new Unsupported(`discriminated model '${t.id}' in XML`);
    if (t.typeParameters?.length) throw new Unsupported(`generic model '${t.id}' in XML`);
    const model = this.collectModel(t);
    return {
      rootName: model.rootName,
      ...(model.rootNs ? { rootNs: model.rootNs } : {}),
      modelKey: model.key,
      isArray: false,
    };
  }

  private collectModel(m: ModelIR): JavaXmlModel {
    const existing = this.byKey.get(m.id);
    if (existing) return existing;
    if (m.tuple) throw new Unsupported(`tuple model '${m.id}' in XML`);
    if (m.discriminator) throw new Unsupported(`discriminated model '${m.id}' in XML`);
    const info = this.types.named.get(m.id);
    if (!info) throw new Unsupported(`unknown model '${m.id}' in XML`);

    const rootName = m.xml?.name ?? m.name;
    const rootNs = this.recordNs(m.xml?.ns);
    const xmlModel: JavaXmlModel = {
      key: m.id,
      typeFqn: info.fqn,
      codecExpr: `${info.fqn}.CODEC`,
      rootName,
      ...(rootNs ? { rootNs } : {}),
      props: [],
      hasExtra: Boolean(m.additionalProperties),
    };
    this.byKey.set(m.id, xmlModel);
    this.models.push(xmlModel);

    // Flatten inherited properties
    const chain: ModelIR[] = [];
    for (let cur: ModelIR | undefined = m; cur && !chain.includes(cur);) {
      chain.unshift(cur);
      const base: TypeIR | undefined = cur.baseId ? this.types.typesById.get(cur.baseId) : undefined;
      cur = base?.kind === "model" ? base : undefined;
    }

    const seen = new Set<string>();
    const allProps = chain.flatMap((c) => c.properties);
    let hasText = false;
    let hasElement = false;

    for (const p of allProps) {
      if (seen.has(p.wireName)) continue;
      seen.add(p.wireName);
      const inner = p.type.kind === "nullable" ? p.type.of : p.type;
      this.checkSupportedXmlType(inner, `${m.id}.${p.name}`);

      const isAttr = p.xml?.attribute === true;
      const isUnwrapped = p.xml?.unwrapped === true;
      const xmlName = p.xml?.name ?? p.wireName;
      const xmlNs = this.recordNs(p.xml?.ns);
      const isArray = inner.kind === "array";

      if (!isAttr) {
        if (isUnwrapped && !isArray) hasText = true;
        else hasElement = true;
      }

      let itemName: string | undefined;
      let itemNs: string | undefined;
      let childModelKey: string | undefined;

      if (isArray) {
        const elem = inner.of;
        if (elem.kind === "nullable") throw new Unsupported(`nullable array item on '${m.id}.${p.name}' in XML`);
        if (elem.kind === "array") throw new Unsupported(`nested array on '${m.id}.${p.name}' in XML`);
        this.checkSupportedXmlType(elem, `${m.id}.${p.name}[]`);
        if (elem.kind === "named") {
          const ct = this.types.typesById.get(elem.id);
          if (ct?.kind === "model") {
            const cm = this.collectModel(ct);
            childModelKey = cm.key;
            itemName = p.xml?.item?.name ?? cm.rootName;
            itemNs = this.recordNs(p.xml?.item?.ns) ?? cm.rootNs;
          } else {
            itemName = p.xml?.item?.name ?? "item";
            itemNs = this.recordNs(p.xml?.item?.ns);
          }
        } else {
          itemName = p.xml?.item?.name ?? (isUnwrapped ? xmlName : elem.kind === "scalar" ? elem.name : "item");
          itemNs = this.recordNs(p.xml?.item?.ns);
        }
      } else if (inner.kind === "named") {
        const ct = this.types.typesById.get(inner.id);
        if (ct?.kind === "model") {
          const cm = this.collectModel(ct);
          childModelKey = cm.key;
        }
      }

      const scalarRef = isArray ? inner.of : inner;
      const jk = this.types.mapper.jsonKind(scalarRef);
      const wireKind: "string" | "number" | "boolean" =
        jk === "number" ? "number" : jk === "boolean" ? "boolean" : "string";
      const prop: JavaXmlProp = {
        wireName: p.wireName,
        xmlName,
        ...(xmlNs ? { xmlNs } : {}),
        attribute: isAttr,
        unwrapped: isUnwrapped,
        isArray,
        ...(itemName ? { itemName } : {}),
        ...(itemNs ? { itemNs } : {}),
        ...(childModelKey ? { childModelKey } : {}),
        wireKind,
      };
      xmlModel.props.push(prop);
    }

    if (hasText && hasElement) {
      throw new Unsupported(`model '${m.id}' mixes unwrapped text with child XML elements`);
    }
    if (m.additionalProperties && xmlModel.props.length > 0) {
      throw new Unsupported(`model '${m.id}' has additionalProperties alongside declared properties in XML`);
    }

    return xmlModel;
  }

  private checkSupportedXmlType(ref: TypeRef, where: string): void {
    if (ref.kind === "unknown") throw new Unsupported(`unknown type at '${where}' in XML`);
    if (ref.kind === "file") throw new Unsupported(`file type at '${where}' in XML`);
    if (ref.kind === "named") {
      const t = this.types.typesById.get(ref.id);
      if (t?.kind === "union") {
        const info = this.types.named.get(ref.id);
        if (info?.kind !== "enum" && info?.kind !== "open-enum") {
          throw new Unsupported(`union '${ref.id}' at '${where}' in XML`);
        }
      }
    }
  }
}
