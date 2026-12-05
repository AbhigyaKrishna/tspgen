import type { ApiIR, ResolvedFeatures, TypeIR, TypeRef, UnionIR } from "@abhigyakrishna/tspgen-core";
import type { EnumMemberNaming } from "../lib.js";
import { identifier, typeName, upperSnake } from "../naming.js";
import type { KtTypeUse } from "./model.js";
import { serializerExpr } from "./type-map.js";

export type UnionShape = "enum" | "string-alias" | "open-enum" | "sealed-interface" | "untagged" | "json";

export function needsGenericCodec(type: KtTypeUse): boolean {
  if (type.generic && serializerExpr(type)) return true;
  return (
    Boolean(type.element && needsGenericCodec(type.element)) || Boolean(type.value && needsGenericCodec(type.value))
  );
}

export function unionShapeOf(u: UnionIR, types: ReadonlyMap<string, TypeIR>, features?: ResolvedFeatures): UnionShape {
  const variantTypes = u.variants.map((v) => v.type);
  const stringLiterals = variantTypes.filter((t) => t.kind === "literal" && typeof t.value === "string").length;
  if (stringLiterals === variantTypes.length) return "enum";
  const strings = variantTypes.filter((t) => t.kind === "scalar" && t.name === "string").length;
  if (stringLiterals > 0 && stringLiterals + strings === variantTypes.length) {
    return features?.values["open-enums"] ? "open-enum" : "string-alias";
  }
  if (
    u.discriminator?.envelope === "none" &&
    variantTypes.every((t) => {
      const model = t.kind === "named" && !t.args?.length ? types.get(t.id) : undefined;
      return model?.kind === "model" && !model.typeParameters?.length;
    })
  ) {
    return "sealed-interface";
  }
  return u.jsonLines || u.discriminator?.envelope === "object" || features?.values["untagged-unions"]
    ? "untagged"
    : "json";
}

export function enumMemberName(name: string, naming: EnumMemberNaming): string {
  return naming === "PascalCase" ? typeName(name) : upperSnake(name);
}

export function uniqueMemberName(raw: string, taken: Set<string>): string {
  let candidate = raw;
  for (let suffix = 2; taken.has(candidate); suffix++) candidate = `${raw}_${suffix}`;
  taken.add(candidate);
  return identifier(candidate);
}

/** How often each named type is referenced across the IR's types and services. */
export function countNamedUses(api: ApiIR): Map<string, number> {
  const uses = new Map<string, number>();
  const count = (id: string | undefined) => {
    if (id) uses.set(id, (uses.get(id) ?? 0) + 1);
  };
  const visit = (ref: TypeRef | undefined): void => {
    if (!ref) return;
    switch (ref.kind) {
      case "named":
        count(ref.id);
        ref.args?.forEach(visit);
        break;
      case "array":
      case "map":
      case "nullable":
        visit(ref.of);
        break;
      case "file":
      case "literal":
      case "scalar":
      case "typeParam":
      case "unknown":
        break;
    }
  };
  for (const t of api.types) {
    if (t.kind === "model") {
      t.properties.forEach((p) => visit(p.type));
      visit(t.additionalProperties);
      count(t.baseId);
      t.templateArgs?.forEach(visit);
    } else if (t.kind === "union") {
      t.variants.forEach((v) => visit(v.type));
    }
  }
  for (const group of api.services.flatMap((s) => s.groups)) {
    for (const op of group.operations) {
      op.params.forEach((p) => visit(p.type));
      visit(op.body?.type);
      for (const r of op.responses) {
        visit(r.body?.type);
        r.headers.forEach((h) => visit(h.type));
      }
    }
  }
  return uses;
}

/** Simple identifiers in a Kotlin type expression (`Map<String, List<Pet>>` → Map, String, List, Pet). */
export function identifiers(text: string): string[] {
  return text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
}
