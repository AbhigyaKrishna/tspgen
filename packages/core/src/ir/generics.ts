import {
  getDiscriminator,
  getEncode,
  getFriendlyName,
  isArrayModelType,
  isNullType,
  isRecordModelType,
  isTemplateDeclaration,
  type Model,
  type Program,
  type Type,
} from "@typespec/compiler";
import { applies, isType } from "./type-helpers.js";

export interface GenericsContext {
  program: Program;
  generics: boolean | ((declaration: Model) => boolean);
  wireEncodings?: boolean;
  isHttpEnvelope: (model: Model) => boolean;
  stdCollectionArgs: (model: Model) => Type[];
  serviceDeclarations: () => Map<unknown, Model> | undefined;
}

/**
 * Decides whether a TypeSpec template model instance (`Page<Pet>`) can be emitted as a generic class/type
 * referencing a single generic declaration, or must stay monomorphized per instance.
 */
export class GenericAnalyzer {
  private readonly genericDeclarations = new Map<Model, boolean>();
  private readonly genericVisiting = new Set<Model>();
  private readonly genericsCache = new Map<Model, boolean>();

  constructor(private readonly ctx: GenericsContext) {}

  /** The declaration and type arguments of an instance that can be emitted as a use of a generic model. */
  genericTemplate(instance: Model): { declaration: Model; args: Type[] } | undefined {
    const args = instance.templateMapper?.args ?? [];
    if (args.length === 0 || !instance.templateNode) return undefined;
    const declaration =
      this.ctx.serviceDeclarations()?.get(instance.templateNode) ??
      this.ctx.program.checker.getTypeForNode(instance.templateNode);
    if (declaration.kind !== "Model" || !isTemplateDeclaration(declaration)) return undefined;
    if (!this.genericsFor(declaration)) return undefined;
    const types = args.filter(
      (arg): arg is Type =>
        (arg as { entityKind?: string }).entityKind === "Type" &&
        ((arg as Type).kind !== "Intrinsic" || (arg as { name?: string }).name === "unknown"),
    );
    if (types.length !== args.length || !this.expressible(instance, declaration)) return undefined;
    return this.declarationGeneric(declaration) ? { declaration, args: types } : undefined;
  }

  private genericsFor(declaration: Model): boolean {
    const { generics } = this.ctx;
    if (typeof generics !== "function") return generics;
    const cached = this.genericsCache.get(declaration);
    if (cached !== undefined) return cached;
    const result = generics(declaration);
    this.genericsCache.set(declaration, result);
    return result;
  }

  private expressible(instance: Model, declaration: Model): boolean {
    if (declaration.baseModel || getDiscriminator(this.ctx.program, instance)) return false;
    if (applies(declaration, "discriminator") || applies(declaration, "friendlyName")) return false;
    if (getFriendlyName(this.ctx.program, instance)) return false;
    if (this.ctx.isHttpEnvelope(declaration) || this.ctx.isHttpEnvelope(instance)) return false;
    if (instance.indexer && !declaration.indexer) return false;
    if (
      this.ctx.wireEncodings &&
      [...instance.properties.values()].some((property) => {
        const declared = declaration.properties.get(property.name);
        return getEncode(this.ctx.program, property) && declared && this.mentionsTemplateParameter(declared.type);
      })
    ) {
      return false;
    }
    const names = (m: Model) => [...m.properties.keys()].join("\0");
    return names(instance) === names(declaration);
  }

  private declarationGeneric(declaration: Model): boolean {
    const known = this.genericDeclarations.get(declaration);
    if (known !== undefined) return known;
    if (this.genericVisiting.has(declaration)) return true;
    const isRoot = this.genericVisiting.size === 0;
    this.genericVisiting.add(declaration);
    let ok: boolean;
    try {
      ok = [...declaration.properties.values()].every((p) => this.genericSafe(p.type));
    } finally {
      this.genericVisiting.delete(declaration);
    }
    if (!ok || isRoot) this.genericDeclarations.set(declaration, ok);
    return ok;
  }

  private genericSafe(type: Type): boolean {
    if (!this.mentionsTemplateParameter(type)) return true;
    switch (type.kind) {
      case "TemplateParameter":
        return true;
      case "Model": {
        const [element] = this.ctx.stdCollectionArgs(type);
        if (element) return this.genericSafe(element);
        if (isArrayModelType(type) || isRecordModelType(type)) return this.genericSafe(type.indexer!.value);
        const generic = this.genericTemplate(type);
        return generic !== undefined && generic.args.every((arg) => this.genericSafe(arg));
      }
      case "Union": {
        const variants = [...type.variants.values()].filter((v) => !isNullType(v.type));
        return !type.name && variants.length === 1 && this.genericSafe(variants[0].type);
      }
      default:
        return false;
    }
  }

  mentionsTemplateParameter(type: Type, seen = new Set<Type>()): boolean {
    if (seen.has(type)) return false;
    seen.add(type);
    switch (type.kind) {
      case "TemplateParameter":
        return true;
      case "ModelProperty":
        return this.mentionsTemplateParameter(type.type, seen);
      case "Model":
        if ((type.templateMapper?.args ?? []).some((a) => isType(a) && this.mentionsTemplateParameter(a, seen))) return true;
        if (type.indexer && this.mentionsTemplateParameter(type.indexer.value, seen)) return true;
        return !type.name && [...type.properties.values()].some((p) => this.mentionsTemplateParameter(p.type, seen));
      case "Union":
        return [...type.variants.values()].some((v) => this.mentionsTemplateParameter(v.type, seen));
      case "Tuple":
        return type.values.some((value) => this.mentionsTemplateParameter(value, seen));
      default:
        return false;
    }
  }
}
