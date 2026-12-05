import {
  getNamespaceFullName,
  resolveEncodedName,
  type Model,
  type ModelProperty,
  type Program,
  type Scalar,
  type Type,
} from "@typespec/compiler";
import type { HttpOperation } from "@typespec/http";
import type { XmlIR, XmlNamespaceIR, XmlPropertyIR } from "./types.js";

/** The part of `@typespec/xml` tspgen uses; an optional peer, loaded only when a spec imports it. */
export interface XmlLibrary {
  isAttribute(program: Program, target: ModelProperty): boolean;
  isUnwrapped(program: Program, target: ModelProperty): boolean;
  getNs(program: Program, target: Type): XmlNamespaceIR | undefined;
}

/** Undefined when the library cannot be loaded. */
export async function loadXmlLibrary(): Promise<XmlLibrary | undefined> {
  const importOptional = (specifier: string): Promise<Record<string, unknown>> => import(specifier);
  try {
    const { isAttribute, isUnwrapped, getNs } = await importOptional("@typespec/xml");
    const library = { isAttribute, isUnwrapped, getNs };
    return Object.values(library).every((f) => typeof f === "function") ? (library as XmlLibrary) : undefined;
  } catch {
    return undefined;
  }
}

export function usesXmlLibrary(program: Program): boolean {
  return program.getGlobalNamespaceType().namespaces.get("TypeSpec")?.namespaces.has("Xml") === true;
}

/** `application/xml`, `text/xml` or a `+xml` media type. */
export function isXmlMediaType(type: string): boolean {
  return /^(application|text)\/xml$|\+xml$/.test(type.split(";")[0].trim().toLowerCase());
}

/** Whether a body is XML: it declares XML media types only (one also offering JSON is sent as JSON). */
export function isXmlBody(contentTypes: readonly string[]): boolean {
  return contentTypes.length > 0 && contentTypes.every(isXmlMediaType);
}

/** Whether an operation sends or returns an XML body. */
export function hasXmlBody(op: HttpOperation): boolean {
  const bodies = [op.parameters.body, ...op.responses.flatMap((r) => r.responses.map((content) => content.body))];
  return bodies.some((body) => body?.bodyKind === "single" && isXmlBody(body.contentTypes));
}

export function xmlInfo(program: Program, library: XmlLibrary | undefined, type: Type & { name?: unknown }): XmlIR {
  const ns = library?.getNs(program, type);
  return { name: xmlName(program, type), ...(ns ? { ns: { namespace: ns.namespace, prefix: ns.prefix } } : {}) };
}

export function xmlProperty(program: Program, library: XmlLibrary | undefined, prop: ModelProperty): XmlPropertyIR {
  const element = arrayElement(prop.type);
  return {
    ...xmlInfo(program, library, prop),
    ...(library?.isAttribute(program, prop) ? { attribute: true } : {}),
    ...(library?.isUnwrapped(program, prop) ? { unwrapped: true } : {}),
    ...(element ? { item: xmlInfo(program, library, element) } : {}),
  };
}

function xmlName(program: Program, type: Type & { name?: unknown }): string {
  if (
    type.kind === "ModelProperty" ||
    ((type.kind === "Model" || type.kind === "Scalar" || type.kind === "Enum" || type.kind === "Union") && type.name)
  ) {
    return resolveEncodedName(program, type as ModelProperty & { name: string }, "application/xml");
  }
  return type.kind === "String"
    ? "string"
    : type.kind === "Boolean"
      ? "boolean"
      : type.kind === "Number"
        ? "numeric"
        : "item";
}

function arrayElement(type: Type): Type | undefined {
  if (type.kind === "Union") {
    const variants = [...type.variants.values()].filter(
      (v) => !(v.type.kind === "Intrinsic" && v.type.name === "null"),
    );
    return variants.length === 1 ? arrayElement(variants[0].type) : undefined;
  }
  return type.kind === "Model" && isArray(type) ? type.indexer!.value : undefined;
}

function isArray(model: Model): boolean {
  const key: Scalar | undefined = model.indexer?.key;
  return key?.name === "integer" && key.namespace !== undefined && getNamespaceFullName(key.namespace) === "TypeSpec";
}
