import { NoTarget, type Program } from "@typespec/compiler";
import {
  declarationScopes,
  metaScopes,
  resolveMeta,
  type DecoratorData,
  type EnumIR,
  type ModelIR,
  type ResolvedFeatures,
  type TypeIR,
  type TypeRef,
  type UnionIR,
} from "@abhigyakrishna/tspgen-core";
import { qualifyText } from "../imports.js";
import { kotlinString } from "../kotlin-string.js";
import { reportDiagnostic, type EnumMemberNaming } from "../lib.js";
import { typeName } from "../naming.js";
import { enumMemberName, identifiers, uniqueMemberName, type UnionShape } from "./declaration-helpers.js";
import { decoratorArg } from "./decorators.js";
import { jsonShape } from "./json-shape.js";
import type {
  KtDataClass,
  KtDecl,
  KtEnum,
  KtEnumMember,
  KtEvent,
  KtEvents,
  KtSealedInterface,
  KtTypeUse,
} from "./model.js";
import { JSON_ELEMENT, scalarTypeUse } from "./type-map.js";

export interface UnionContext {
  program: Program;
  types: ReadonlyMap<string, TypeIR>;
  decls: Map<string, KtDecl>;
  nested: Map<string, { parent: KtSealedInterface; decl: KtDataClass }>;
  enumMemberNaming: EnumMemberNaming;
  features?: ResolvedFeatures;
  unionShape: (u: UnionIR) => UnionShape;
  typeUse: (ref: TypeRef) => KtTypeUse;
  enumValues: (ref: TypeRef) => string[];
  chain: (model: ModelIR) => ModelIR[];
  annotations: (item: { deprecated?: string; decorators: DecoratorData }, where: string) => string[];
}

export function fillEnumDecl(ctx: UnionContext, e: EnumIR): void {
  const decl = ctx.decls.get(e.id)!;
  if (decl.kind === "enum") {
    decl.jsonValues = e.members.some((member) => typeof member.value === "number") || undefined;
    if (decl.jsonValues) decl.serializerName = "Serializer";
    const taken = new Set<string>();
    decl.members = e.members.map((m): KtEnumMember => ({
      name: uniqueMemberName(
        decoratorArg(m.decorators, "Kotlin.name") ?? enumMemberName(m.name, ctx.enumMemberNaming),
        taken,
      ),
      serialName: String(m.value),
      value: m.value,
      ...(m.numericText ? { numericText: m.numericText } : {}),
      ...(m.docs ? { docs: m.docs } : {}),
      annotations: ctx.annotations(m, `${e.id}.${m.name}`),
      meta: metaScopes(m.decorators),
    }));
    fillUnknown(ctx, decl, e);
    if (decl.jsonValues && !decl.unknown) {
      while (decl.members.some((member) => member.name === decl.serializerName)) decl.serializerName += "_";
    }
    return;
  }
  if (decl.kind === "typealias") {
    const integers = e.members.every((m) => Number.isInteger(m.value));
    decl.target = scalarTypeUse(integers ? "int32" : "float64");
    reportDiagnostic(ctx.program, {
      code: "numeric-enum",
      format: { id: e.id, type: decl.target.text },
      target: NoTarget,
    });
  }
}

export function fillUnionDecl(ctx: UnionContext, u: UnionIR): void {
  const decl = ctx.decls.get(u.id)!;
  if (decl.kind === "events") {
    fillEventsDecl(ctx, u, decl);
    return;
  }
  const shape = ctx.unionShape(u);
  if (decl.kind === "value-class" && shape === "open-enum") {
    const taken = new Set<string>();
    decl.constants = u.variants.flatMap((variant) =>
      variant.type.kind === "literal" && typeof variant.type.value === "string"
        ? [
            {
              name: uniqueMemberName(enumMemberName(variant.name ?? variant.type.value, ctx.enumMemberNaming), taken),
              value: variant.type.value,
              ...(variant.docs ? { docs: variant.docs } : {}),
              annotations: ctx.annotations(
                { ...variant, decorators: variant.decorators ?? {} },
                `${u.id}.${variant.name ?? variant.type.value}`,
              ),
            },
          ]
        : [],
    );
    return;
  }
  if (decl.kind === "untagged-union") {
    const names = new Set(["Serializer"]);
    const preciseNumbers = Boolean(ctx.features?.values["precise-numbers"]);
    decl.variants = u.variants.map((v, index) => {
      const base = typeName(
        v.name ?? (v.type.kind === "named" ? ctx.types.get(v.type.id)?.name : undefined) ?? `Variant${index + 1}`,
      );
      let name = base;
      for (let suffix = 2; names.has(name); suffix++) name = `${base}${suffix}`;
      names.add(name);
      return {
        name,
        type: ctx.typeUse(v.type),
        guard: jsonShape(v.type, ctx.types, preciseNumbers),
        ...(v.docs ? { docs: v.docs } : {}),
        annotations: ctx.annotations({ ...v, decorators: v.decorators ?? {} }, `${u.id}.${v.name ?? index}`),
        ...(v.type.kind === "literal" ? { literal: v.type.numericText ?? JSON.stringify(v.type.value) } : {}),
      };
    });
    const nested = new Set(["Serializer", ...decl.variants.map((v) => v.name)]);
    for (const variant of decl.variants) {
      const collisions = variant.type.imports.filter((fqn) => nested.has(fqn.slice(fqn.lastIndexOf(".") + 1)));
      variant.type = {
        ...variant.type,
        text: qualifyText(variant.type.text, collisions),
        ...(variant.type.serialText ? { serialText: qualifyText(variant.type.serialText, collisions) } : {}),
      };
    }
    const values = u.variants.map((v) => ctx.enumValues(v.type));
    decl.variants.forEach((variant, i) => {
      const after = decl.variants
        .filter((_, j) => j < i && values[j].some((value) => values[i].includes(value)))
        .map((v) => v.name);
      if (after.length > 0) variant.after = after;
    });
    if (u.discriminator?.envelope === "object") {
      decl.discriminator = { property: u.discriminator.property, envelopeProperty: u.discriminator.envelopeProperty };
      decl.variants.forEach((variant, index) => {
        variant.guard = kotlinString(u.variants[index].name ?? String(index));
      });
    }
    return;
  }
  if (decl.kind === "enum") {
    const taken = new Set<string>();
    decl.members = u.variants.map((v) => {
      const value = v.type.kind === "literal" ? String(v.type.value) : "";
      return {
        name: uniqueMemberName(enumMemberName(v.name ?? value, ctx.enumMemberNaming), taken),
        serialName: value,
        ...(v.docs ? { docs: v.docs } : {}),
        annotations: ctx.annotations({ ...v, decorators: v.decorators ?? {} }, `${u.id}.${v.name ?? value}`),
        meta: {},
      };
    });
    fillUnknown(ctx, decl, u);
  } else if (decl.kind === "sealed-interface") {
    const variantDocs = u.variants.flatMap((variant, index) => {
      const text = [variant.docs, variant.deprecated !== undefined ? `Deprecated: ${variant.deprecated}` : undefined]
        .filter(Boolean)
        .join(" ");
      return text ? [`${variant.name ?? `Variant ${index + 1}`}: ${text}`] : [];
    });
    const docsEnabled = ctx.features?.at("docs", resolveMeta(metaScopes(u.decorators), "kotlin"), "union") !== false;
    if (docsEnabled && variantDocs.length) decl.docs = [decl.docs, ...variantDocs].filter(Boolean).join("\n\n");
    for (const variant of u.variants) {
      if (variant.type.kind !== "named") continue;
      const target = ctx.decls.get(variant.type.id);
      if (target?.kind !== "data-class") continue;
      target.implements.push(decl.fqn);
      if (target.serialName === undefined && variant.name) target.serialName = variant.name;
      target.properties = target.properties.filter((p) => p.wireName !== decl.discriminator);
      target.discriminator = decl.discriminator;
    }
  } else if (decl.kind === "typealias") {
    if (shape === "string-alias") {
      decl.target = scalarTypeUse("string");
    } else {
      decl.target = JSON_ELEMENT;
      reportDiagnostic(ctx.program, { code: "unsupported-union", format: { id: u.id }, target: NoTarget });
    }
  }
}

/** `features.enum-unknown`: the fallback member (`UNKNOWN` / `Unknown`; `_` appended when a member has that name). */
function fillUnknown(ctx: UnionContext, decl: KtEnum, source: EnumIR | UnionIR): void {
  const meta = resolveMeta(declarationScopes(source.decorators, source.namespaceDecorators), "kotlin");
  if (!ctx.features?.at("enum-unknown", meta, source.kind)) return;
  const taken = (name: string) => decl.members.some((m) => m.name === name);
  const freeName = (base: string): string => {
    let name = base;
    while (taken(name)) name += "_";
    return name;
  };
  const unknownBase = ctx.enumMemberNaming === "PascalCase" ? "Unknown" : "UNKNOWN";
  decl.unknown = freeName(unknownBase);
  let serializerName = "Serializer";
  while (taken(serializerName) || serializerName === decl.unknown) serializerName += "_";
  decl.serializerName = serializerName;
}

/**
 * One nested class per event, named after the variant (an unnamed one after its literal payload, else its event
 * name). A nested class shadows same-named types inside the interface, so names the payload types use (and the
 * interface's own) get an `Event` suffix.
 */
function fillEventsDecl(ctx: UnionContext, u: UnionIR, decl: KtEvents): void {
  const events = u.events ?? [];
  const payloads = events.map((e) => (e.payload.kind === "literal" ? undefined : ctx.typeUse(e.payload)));
  const referenced = new Set([decl.name, ...payloads.flatMap((p) => (p ? identifiers(p.text) : []))]);
  const taken = new Set<string>();
  decl.events = events.map((e, i): KtEvent => {
    const variant = u.variants[i]?.name;
    const literal = e.payload.kind === "literal" ? e.payload.value : undefined;
    const label = variant ?? (literal !== undefined && /[A-Za-z]/.test(String(literal)) ? String(literal) : e.name);
    const base = typeName(label.replaceAll(/[^A-Za-z0-9]+/g, " ").trim());
    let name = base;
    for (let n = 1; referenced.has(name) || taken.has(name); n++) name = `${base}Event${n > 1 ? n : ""}`;
    taken.add(name);
    const json = /[/+]json(;|$)/.test(e.contentType);
    const source = u.variants[i];
    const annotations = source
      ? ctx.annotations({ ...source, decorators: source.decorators ?? {} }, `${u.id}.${source.name ?? i}`)
      : [];
    return {
      ...(annotations.length ? { annotations } : {}),
      name,
      event: e.name,
      ...(literal !== undefined
        ? { literal: json ? JSON.stringify(literal) : String(literal) }
        : { data: payloads[i]! }),
      json,
      terminal: e.terminal,
      ...(e.docs ? { docs: e.docs } : {}),
    };
  });
}

/**
 * Moves the variants of a sealed union that nothing else references inside it, named after their
 * variant key (`catalog` → `Catalog`) unless @Kotlin.name renames the model.
 */
export function nestUnionVariants(ctx: UnionContext, u: UnionIR, uses: Map<string, number>): void {
  const parent = ctx.decls.get(u.id);
  if (parent?.kind !== "sealed-interface") return;
  const candidates = u.variants.flatMap((variant) => {
    if (variant.type.kind !== "named" || uses.get(variant.type.id) !== 1) return [];
    const decl = ctx.decls.get(variant.type.id);
    const source = ctx.types.get(variant.type.id);
    if (decl?.kind !== "data-class" || source?.kind !== "model") return [];
    const sealedBases = ctx
      .chain(source)
      .slice(0, -1)
      .map((m) => ctx.decls.get(m.id))
      .filter((d) => d?.kind === "sealed-interface");
    if (sealedBases.some((d) => d.package !== parent.package)) return [];
    return [{ variant, id: variant.type.id, decl, source }];
  });
  const referenced = new Set([
    parent.name,
    ...[parent, ...candidates.map((c) => c.decl)].flatMap((d) => d.properties.flatMap((p) => identifiers(p.type.text))),
  ]);
  const taken = new Set<string>();
  for (const { variant, id, decl, source } of candidates) {
    const preferred =
      decoratorArg(source.decorators, "Kotlin.name") ?? (variant.name ? typeName(variant.name) : decl.name);
    const name = [preferred, decl.name].find((n) => !referenced.has(n) && !taken.has(n));
    if (!name) continue;
    taken.add(name);
    const nestedId = id;
    decl.name = name;
    decl.package = parent.package;
    decl.fqn = `${parent.fqn}.${name}`;
    ctx.decls.delete(nestedId);
    ctx.nested.set(nestedId, { parent, decl });
    parent.variants.push(decl);
  }
}
