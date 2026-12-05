import { NoTarget, type Program } from "@typespec/compiler";
import {
  decoratorArg,
  decoratorArgs,
  declarationScopes,
  resolveMeta,
  type ApiIR,
  type DecoratorData,
  type EnumIR,
  type FeatureNodeKind,
  type ModelIR,
  type PropertyIR,
  type ResolvedFeatures,
  type TypeIR,
  type TypeRef,
  type UnionIR,
} from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic, type ExtraPolicy, type JavaUuidMode } from "../lib.js";
import {
  getterName,
  javaConstName,
  javaFieldName,
  javaString,
  javaTypeName,
  packagePath,
  setterName,
  uniqueName,
  validPackage,
  versionedPackage,
} from "../naming.js";
import type {
  JavaClass,
  JavaEnum,
  JavaEnumMember,
  JavaField,
  JavaInterface,
  JavaOpenEnum,
  JavaTuple,
  JavaUnion,
  JavaUnionVariant,
} from "./model.js";
import { fitsInJavaLong, TypeMapper, type NamedTypeInfo } from "./types.js";

function javaAnnotations(decorators: DecoratorData): string[] {
  return decoratorArgs(decorators, "Java.annotate")
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
}

function isPureLiteralUnion(u: UnionIR): boolean {
  if (u.discriminator || u.variants.length === 0) return false;
  return u.variants.every(
    (v) => v.type.kind === "literal" && (typeof v.type.value === "string" || typeof v.type.value === "number"),
  );
}

function isOpenStringUnion(u: UnionIR): boolean {
  if (u.discriminator || u.variants.length < 2) return false;
  let hasString = false;
  let hasLiteral = false;
  for (const v of u.variants) {
    if (v.type.kind === "scalar" && v.type.name === "string" && !v.type.custom?.format) {
      hasString = true;
    } else if (v.type.kind === "literal" && typeof v.type.value === "string") {
      hasLiteral = true;
    } else {
      return false;
    }
  }
  return hasString && hasLiteral;
}

/** Builds all Java type declarations (enums, open enums, interfaces, classes, unions, tuples). */
export class DeclarationBuilder {
  readonly typesById: Map<string, TypeIR>;
  readonly named = new Map<string, NamedTypeInfo>();
  readonly mapper: TypeMapper;

  readonly enums: JavaEnum[] = [];
  readonly openEnums: JavaOpenEnum[] = [];
  readonly interfaces: JavaInterface[] = [];
  readonly classes: JavaClass[] = [];
  readonly unions: JavaUnion[] = [];
  readonly tuples: JavaTuple[] = [];

  private readonly usedByPackage = new Map<string, Map<string, string>>(); // pkg → (lowerName → typeId)
  private readonly declaredNames = new Map<string, { name: string; pkg: string }>();
  private readonly discriminatedBaseIds = new Set<string>();
  private readonly subclassedClassIds = new Set<string>();
  usesOptionalPresence = false;

  constructor(
    private readonly program: Program,
    private readonly api: ApiIR,
    private readonly defaultPkg: string,
    private readonly runtimePkg: string,
    private readonly allVersions: string | undefined,
    private readonly extra: ExtraPolicy,
    private readonly uuid: JavaUuidMode,
    private readonly features: ResolvedFeatures,
  ) {
    this.typesById = new Map(api.types.map((t) => [t.id, t]));
    this.mapper = new TypeMapper(program, runtimePkg, uuid, this.typesById, this.named);
  }

  private featureEnabled(
    key: string,
    decorators: DecoratorData,
    nsDecorators?: DecoratorData[],
    kind: FeatureNodeKind = "model",
  ): boolean {
    return this.features.at(key, resolveMeta(declarationScopes(decorators, nsDecorators), "java"), kind);
  }

  /** Whether a class name is already claimed in the default models package (case-insensitively). */
  taken(name: string, pkg = this.defaultPkg): boolean {
    return this.usedByPackage.get(pkg)?.has(name.toLowerCase()) ?? false;
  }

  /** Claims a Java class name in `pkg` (default models package). */
  claimName(name: string, id: string, pkg = this.defaultPkg): string {
    let map = this.usedByPackage.get(pkg);
    if (!map) {
      map = new Map();
      this.usedByPackage.set(pkg, map);
    }
    const lower = name.toLowerCase();
    const existing = map.get(lower);
    if (existing && existing !== id) {
      reportDiagnostic(this.program, {
        code: "duplicate-name",
        format: { name: `${pkg}.${name}`, first: existing, second: id },
        target: NoTarget,
      });
    } else {
      map.set(lower, id);
    }
    return name;
  }

  declaredName(id: string): string | undefined {
    return this.declaredNames.get(id)?.name;
  }

  /** Runs the two-pass declaration transform: first classify & allocate names, then emit IR nodes. */
  build(): void {
    // Identify discriminated bases (models with discriminator mapping pointing to at least one distinct subtype)
    for (const t of this.api.types) {
      if (t.kind === "model" && !t.multipart && !t.tuple && t.discriminator) {
        const subtypes = Object.values(t.discriminator.mapping).filter((id) => id !== t.id);
        if (subtypes.length > 0) this.discriminatedBaseIds.add(t.id);
      }
    }

    // Identify non-discriminated concrete classes that are extended by another concrete class
    for (const t of this.api.types) {
      if (t.kind === "model" && !t.multipart && !t.tuple && t.baseId) {
        if (!this.discriminatedBaseIds.has(t.baseId)) {
          this.subclassedClassIds.add(t.baseId);
        }
      }
    }

    // Pass 1: allocate package + Java type names (handling same-name namespace disambiguation)
    const activeTypes = this.api.types.filter((t) => {
      if (t.kind === "model" && t.multipart) return false;
      if (t.kind === "union" && t.events && !t.jsonLines) return false;
      return true;
    });

    const pending = activeTypes.map((t) => {
      const pkgArg = decoratorArg(t.decorators, "Java.packageName");
      let pkg = this.defaultPkg;
      if (typeof pkgArg === "string" && pkgArg.trim()) {
        const candidate = versionedPackage(pkgArg.trim(), this.allVersions);
        if (!validPackage(candidate)) {
          reportDiagnostic(this.program, { code: "invalid-package", format: { name: candidate }, target: NoTarget });
        } else {
          pkg = candidate;
        }
      }
      const nameArg = decoratorArg(t.decorators, "Java.name");
      const rawName =
        typeof nameArg === "string" && nameArg.trim() ? javaTypeName(nameArg.trim()) : javaTypeName(t.name);
      const customTypeArg = decoratorArg(t.decorators, "Java.type");
      const customType = typeof customTypeArg === "string" && customTypeArg.trim() ? customTypeArg.trim() : undefined;
      return {
        t,
        pkg,
        baseName: rawName,
        explicitName: typeof nameArg === "string" && nameArg.trim().length > 0,
        customType,
      };
    });

    // Disambiguate colliding names within the same package using innermost namespace prefixes
    const groups = new Map<string, typeof pending>();
    for (const entry of pending) {
      if (entry.customType) continue;
      const key = `${entry.pkg}:${entry.baseName.toLowerCase()}`;
      const list = groups.get(key) ?? [];
      list.push(entry);
      groups.set(key, list);
    }

    const resolvedNames = new Map<string, { name: string; pkg: string }>();
    for (const entry of pending) {
      if (entry.customType) continue;
      const key = `${entry.pkg}:${entry.baseName.toLowerCase()}`;
      const siblings = groups.get(key)!;
      let finalName = entry.baseName;
      if (siblings.length > 1 && !entry.explicitName && entry.t.namespace.length > 0) {
        // Prefix innermost namespace segments until distinct from siblings
        const ns = entry.t.namespace;
        for (let depth = 1; depth <= ns.length; depth++) {
          const prefix = ns
            .slice(ns.length - depth)
            .map((s) => javaTypeName(s))
            .join("");
          const candidate = `${prefix}${entry.baseName}`;
          const clashes = siblings.some((other) => {
            if (other === entry) return false;
            const ons = other.t.namespace;
            const oprefix = ons
              .slice(Math.max(0, ons.length - depth))
              .map((s) => javaTypeName(s))
              .join("");
            return `${oprefix}${other.baseName}`.toLowerCase() === candidate.toLowerCase();
          });
          finalName = candidate;
          if (!clashes) break;
        }
      }
      this.claimName(finalName, entry.t.id, entry.pkg);
      resolvedNames.set(entry.t.id, { name: finalName, pkg: entry.pkg });
      this.declaredNames.set(entry.t.id, { name: finalName, pkg: entry.pkg });
    }

    // Register NamedTypeInfo for every type so TypeMapper can resolve cross-references
    for (const entry of pending) {
      const { t, customType } = entry;
      if (customType) {
        this.named.set(t.id, {
          id: t.id,
          fqn: customType,
          kind: "class",
          typeParameters: [],
          codecRef: `${this.runtimePkg}.ModelJson.opaque(${customType}.class)`,
          textual: t.kind === "enum",
          jsonKind: "any",
          customType,
        });
        continue;
      }
      const { name, pkg } = resolvedNames.get(t.id)!;
      const fqn = `${pkg}.${name}`;
      if (t.kind === "enum") {
        const allStr = t.members.every((m) => typeof m.value === "string");
        const allNum = t.members.every((m) => typeof m.value === "number");
        this.named.set(t.id, {
          id: t.id,
          fqn,
          kind: "enum",
          typeParameters: [],
          codecRef: `${fqn}.CODEC`,
          textual: true,
          jsonKind: allStr ? "string" : allNum ? "number" : "any",
          isLiteralOrEnum: true,
        });
      } else if (t.kind === "union") {
        if (isPureLiteralUnion(t)) {
          const allStr = t.variants.every((v) => v.type.kind === "literal" && typeof v.type.value === "string");
          const allNum = t.variants.every((v) => v.type.kind === "literal" && typeof v.type.value === "number");
          this.named.set(t.id, {
            id: t.id,
            fqn,
            kind: "enum",
            typeParameters: [],
            codecRef: `${fqn}.CODEC`,
            textual: true,
            jsonKind: allStr ? "string" : allNum ? "number" : "any",
            isLiteralOrEnum: true,
          });
        } else if (isOpenStringUnion(t)) {
          this.named.set(t.id, {
            id: t.id,
            fqn,
            kind: "open-enum",
            typeParameters: [],
            codecRef: `${fqn}.CODEC`,
            textual: true,
            jsonKind: "string",
            isLiteralOrEnum: true,
          });
        } else {
          this.named.set(t.id, {
            id: t.id,
            fqn,
            kind: "union",
            typeParameters: [],
            codecRef: `${fqn}.CODEC`,
            textual: false, // refined after all types are registered
            jsonKind: t.discriminator ? "object" : "any",
          });
        }
      } else if (t.kind === "model") {
        if (t.tuple) {
          this.named.set(t.id, {
            id: t.id,
            fqn,
            kind: "tuple",
            typeParameters: [],
            codecRef: `${fqn}.CODEC`,
            textual: false,
            jsonKind: "array",
          });
        } else if (this.discriminatedBaseIds.has(t.id)) {
          this.named.set(t.id, {
            id: t.id,
            fqn,
            kind: "interface",
            typeParameters: [],
            codecRef: `${fqn}.CODEC`,
            textual: false,
            jsonKind: "object",
          });
        } else {
          this.named.set(t.id, {
            id: t.id,
            fqn,
            kind: "class",
            typeParameters: t.typeParameters ?? [],
            codecRef: `${fqn}.CODEC`,
            textual: false,
            jsonKind: "object",
          });
        }
      }
    }

    // Refine `textual` on untagged unions (a union whose variants are all textual scalars/enums/literals is textual)
    for (const entry of pending) {
      if (entry.customType || entry.t.kind !== "union") continue;
      const info = this.named.get(entry.t.id);
      if (info?.kind === "union" && !entry.t.discriminator) {
        info.textual = entry.t.variants.every((v) => this.mapper.isTextual(v.type));
      }
    }

    // Pass 2: build concrete Java IR declarations
    const orderedModels = this.topoSortModels(
      pending.filter((e) => !e.customType && e.t.kind === "model").map((e) => e.t as ModelIR),
    );

    for (const entry of pending) {
      if (entry.customType) continue;
      const { t } = entry;
      const { name, pkg } = resolvedNames.get(t.id)!;
      if (t.kind === "enum") {
        this.enums.push(this.buildEnum(t, name, pkg));
      } else if (t.kind === "union") {
        if (isPureLiteralUnion(t)) {
          this.enums.push(this.buildLiteralUnionEnum(t, name, pkg));
        } else if (isOpenStringUnion(t)) {
          this.openEnums.push(this.buildOpenEnum(t, name, pkg));
        } else {
          this.unions.push(this.buildUnion(t, name, pkg));
        }
      }
    }

    for (const m of orderedModels) {
      const { name, pkg } = resolvedNames.get(m.id)!;
      if (m.tuple) {
        this.tuples.push(this.buildTuple(m, name, pkg));
      } else if (this.discriminatedBaseIds.has(m.id)) {
        this.interfaces.push(this.buildInterface(m, name, pkg));
      } else {
        this.classes.push(this.buildClass(m, name, pkg));
      }
    }
  }

  private topoSortModels(models: ModelIR[]): ModelIR[] {
    const byId = new Map(models.map((m) => [m.id, m]));
    const visited = new Set<string>();
    const result: ModelIR[] = [];
    const visit = (m: ModelIR) => {
      if (visited.has(m.id)) return;
      visited.add(m.id);
      if (m.baseId && byId.has(m.baseId)) visit(byId.get(m.baseId)!);
      result.push(m);
    };
    for (const m of models) visit(m);
    return result;
  }

  private buildEnum(e: EnumIR, name: string, pkg: string): JavaEnum {
    const docs = this.featureEnabled("docs", e.decorators, e.namespaceDecorators);
    const unknown = this.featureEnabled("enum-unknown", e.decorators, e.namespaceDecorators);
    const allStr = e.members.every((m) => typeof m.value === "string");
    const allNum = e.members.every((m) => typeof m.value === "number");
    const allInt =
      allNum &&
      e.members.every(
        (m) =>
          Number.isInteger(m.value) && !(m.numericText && (m.numericText.includes(".") || /[eE]/.test(m.numericText))),
      );
    const allLong = allInt && e.members.every((m) => fitsInJavaLong(m.numericText ?? String(m.value)));
    const kind: JavaEnum["kind"] = allStr
      ? "string"
      : allLong
        ? "int"
        : allInt
          ? "bigint"
          : allNum
            ? "double"
            : "mixed";
    const valueType =
      kind === "string"
        ? "java.lang.String"
        : kind === "int"
          ? "java.lang.Long"
          : kind === "bigint"
            ? "java.math.BigInteger"
            : kind === "double"
              ? "java.lang.Double"
              : "java.lang.Object";

    const used = new Set<string>(unknown ? ["UNKNOWN"] : []);
    const members: JavaEnumMember[] = e.members.map((m) => {
      const memberNameArg = decoratorArg(m.decorators, "Java.name");
      const rawConst =
        typeof memberNameArg === "string" && memberNameArg.trim() ? memberNameArg.trim() : javaConstName(m.name);
      const constName = uniqueName(rawConst, used);
      const isStr = typeof m.value === "string";
      const rawNum = m.numericText ?? String(m.value);
      const isInt = !isStr && Number.isInteger(m.value) && !rawNum.includes(".") && !/[eE]/.test(rawNum);
      const valueKind: JavaEnumMember["valueKind"] = isStr ? "string" : isInt ? "int" : "double";
      let javaValue: string;
      if (isStr) javaValue = javaString(m.value as string);
      else if (kind === "bigint" || (isInt && !fitsInJavaLong(rawNum)))
        javaValue = `new java.math.BigInteger(${javaString(rawNum)})`;
      else if (kind === "double" || (kind === "mixed" && !isInt)) javaValue = `${rawNum}d`;
      else javaValue = `${rawNum}L`;
      return {
        name: constName,
        value: m.value,
        ...(m.numericText !== undefined ? { numericText: m.numericText } : {}),
        javaValue,
        valueKind,
        ...(docs && m.docs ? { docs: m.docs } : {}),
        ...(m.deprecated !== undefined ? { deprecated: m.deprecated } : {}),
      };
    });

    return {
      id: e.id,
      name,
      packageName: pkg,
      packagePath: packagePath(pkg),
      fqn: `${pkg}.${name}`,
      ...(docs && e.docs ? { docs: e.docs } : {}),
      ...(e.deprecated !== undefined ? { deprecated: e.deprecated } : {}),
      annotations: javaAnnotations(e.decorators),
      valueType,
      kind,
      unknown,
      members,
    };
  }

  private buildLiteralUnionEnum(u: UnionIR, name: string, pkg: string): JavaEnum {
    const docs = this.featureEnabled("docs", u.decorators, u.namespaceDecorators);
    const unknown = this.featureEnabled("enum-unknown", u.decorators, u.namespaceDecorators);
    const lits = u.variants.map((v) => ({
      v,
      lit: v.type as Extract<TypeRef, { kind: "literal" }>,
    }));
    const allStr = lits.every(({ lit }) => typeof lit.value === "string");
    const allNum = lits.every(({ lit }) => typeof lit.value === "number");
    const allInt =
      allNum &&
      lits.every(
        ({ lit }) =>
          Number.isInteger(lit.value) &&
          !(lit.numericText && (lit.numericText.includes(".") || /[eE]/.test(lit.numericText))),
      );
    const allLong = allInt && lits.every(({ lit }) => fitsInJavaLong(lit.numericText ?? String(lit.value)));
    const kind: JavaEnum["kind"] = allStr
      ? "string"
      : allLong
        ? "int"
        : allInt
          ? "bigint"
          : allNum
            ? "double"
            : "mixed";
    const valueType =
      kind === "string"
        ? "java.lang.String"
        : kind === "int"
          ? "java.lang.Long"
          : kind === "bigint"
            ? "java.math.BigInteger"
            : kind === "double"
              ? "java.lang.Double"
              : "java.lang.Object";

    const used = new Set<string>(unknown ? ["UNKNOWN"] : []);
    const members: JavaEnumMember[] = lits.map(({ v, lit }) => {
      const label =
        v.name ?? (typeof lit.value === "string" ? lit.value || "EMPTY" : `V_${lit.numericText ?? lit.value}`);
      const constName = uniqueName(javaConstName(label), used);
      const isStr = typeof lit.value === "string";
      const rawNum = lit.numericText ?? String(lit.value);
      const isInt = !isStr && Number.isInteger(lit.value) && !rawNum.includes(".") && !/[eE]/.test(rawNum);
      const valueKind: JavaEnumMember["valueKind"] = isStr ? "string" : isInt ? "int" : "double";
      let javaValue: string;
      if (isStr) javaValue = javaString(lit.value as string);
      else if (kind === "bigint" || (isInt && !fitsInJavaLong(rawNum)))
        javaValue = `new java.math.BigInteger(${javaString(rawNum)})`;
      else if (kind === "double" || (kind === "mixed" && !isInt)) javaValue = `${rawNum}d`;
      else javaValue = `${rawNum}L`;
      return {
        name: constName,
        value: lit.value as string | number,
        ...(lit.numericText !== undefined ? { numericText: lit.numericText } : {}),
        javaValue,
        valueKind,
        ...(docs && v.docs ? { docs: v.docs } : {}),
        ...(v.deprecated !== undefined ? { deprecated: v.deprecated } : {}),
      };
    });

    return {
      id: u.id,
      name,
      packageName: pkg,
      packagePath: packagePath(pkg),
      fqn: `${pkg}.${name}`,
      ...(docs && u.docs ? { docs: u.docs } : {}),
      ...(u.deprecated !== undefined ? { deprecated: u.deprecated } : {}),
      annotations: javaAnnotations(u.decorators),
      valueType,
      kind,
      unknown,
      members,
    };
  }

  private buildOpenEnum(u: UnionIR, name: string, pkg: string): JavaOpenEnum {
    const docs = this.featureEnabled("docs", u.decorators, u.namespaceDecorators);
    const used = new Set<string>(["CODEC"]);
    const members = u.variants
      .filter((v) => v.type.kind === "literal" && typeof v.type.value === "string")
      .map((v) => {
        const val = (v.type as Extract<TypeRef, { kind: "literal" }>).value as string;
        const constName = uniqueName(javaConstName(v.name ?? (val || "EMPTY")), used);
        return {
          name: constName,
          value: val,
          ...(docs && v.docs ? { docs: v.docs } : {}),
          ...(v.deprecated !== undefined ? { deprecated: v.deprecated } : {}),
        };
      });

    return {
      id: u.id,
      name,
      packageName: pkg,
      packagePath: packagePath(pkg),
      fqn: `${pkg}.${name}`,
      ...(docs && u.docs ? { docs: u.docs } : {}),
      ...(u.deprecated !== undefined ? { deprecated: u.deprecated } : {}),
      annotations: javaAnnotations(u.decorators),
      members,
    };
  }

  private buildUnion(u: UnionIR, name: string, pkg: string): JavaUnion {
    const docs = this.featureEnabled("docs", u.decorators, u.namespaceDecorators);
    const usedClasses = new Set<string>([name]);
    const usedFactories = new Set<string>();

    const variants: JavaUnionVariant[] = u.variants.map((v, idx) => {
      const baseStem = v.name ? javaTypeName(v.name) : this.variantStem(v.type, idx + 1);
      const clsName = uniqueName(`${baseStem}Variant`, usedClasses, true);
      const factoryStem = uniqueName(`of${baseStem}`, usedFactories);
      const type = this.mapper.javaType(v.type);
      const codecExpr = this.mapper.codecExpr(v.type, `${u.id}.${v.name ?? idx}`);
      const jsonKind = this.mapper.jsonKind(v.type);
      const inner = v.type.kind === "nullable" ? v.type.of : v.type;
      const isLiteralOrEnum =
        inner.kind === "literal" || (inner.kind === "named" && (this.named.get(inner.id)?.isLiteralOrEnum ?? false));

      return {
        className: clsName,
        factoryName: factoryStem,
        ...(u.discriminator ? { tag: v.name ?? String(idx) } : {}),
        type,
        codecExpr,
        jsonKind,
        isByteArray: this.mapper.isByteArray(v.type),
        isLiteralOrEnum,
        ...(docs && v.docs ? { docs: v.docs } : {}),
      };
    });

    const kind: JavaUnion["kind"] = !u.discriminator
      ? "untagged"
      : u.discriminator.envelope === "object"
        ? "discriminated-object"
        : "discriminated-none";

    return {
      id: u.id,
      name,
      packageName: pkg,
      packagePath: packagePath(pkg),
      fqn: `${pkg}.${name}`,
      ...(docs && u.docs ? { docs: u.docs } : {}),
      ...(u.deprecated !== undefined ? { deprecated: u.deprecated } : {}),
      annotations: javaAnnotations(u.decorators),
      kind,
      ...(u.discriminator ? { discriminatorProperty: u.discriminator.property } : {}),
      ...(u.discriminator?.envelope === "object"
        ? { envelopeProperty: u.discriminator.envelopeProperty || "value" }
        : {}),
      variants,
    };
  }

  private variantStem(ref: TypeRef, index: number): string {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    switch (inner.kind) {
      case "named":
        return javaTypeName(this.declaredName(inner.id) ?? `Option${index}`);
      case "scalar":
        return javaTypeName(inner.custom?.name ?? inner.name);
      case "array":
        return `${this.variantStem(inner.of, index)}List`;
      case "map":
        return `${this.variantStem(inner.of, index)}Map`;
      case "literal":
        if (inner.value === null) return "Null";
        return javaTypeName(String(inner.value), `Literal${index}`);
      case "file":
        return "File";
      case "nullable":
      case "typeParam":
      case "unknown":
        return `Option${index}`;
    }
  }

  private buildTuple(m: ModelIR, name: string, pkg: string): JavaTuple {
    const docs = this.featureEnabled("docs", m.decorators, m.namespaceDecorators);
    const validation = this.featureEnabled("validation", m.decorators, m.namespaceDecorators);
    const items = m.properties.map((p, idx) => {
      const fName = javaFieldName(p.name || `item${idx + 1}`, `item${idx + 1}`);
      return {
        name: fName,
        getter: getterName(fName),
        type: this.mapper.javaType(p.type),
        codecExpr: this.mapper.codecExpr(p.type, `${m.id}.${p.name}`),
        isByteArray: this.mapper.isByteArray(p.type),
        checks: validation ? this.mapper.validationChecks(p.type, p.constraints, p.name, "v") : [],
      };
    });
    return {
      id: m.id,
      name,
      packageName: pkg,
      packagePath: packagePath(pkg),
      fqn: `${pkg}.${name}`,
      ...(docs && m.docs ? { docs: m.docs } : {}),
      ...(m.deprecated !== undefined ? { deprecated: m.deprecated } : {}),
      annotations: javaAnnotations(m.decorators),
      items,
      validation,
    };
  }

  private buildInterface(m: ModelIR, name: string, pkg: string): JavaInterface {
    const docs = this.featureEnabled("docs", m.decorators, m.namespaceDecorators);
    const parentInterfaces: string[] = [];
    if (m.baseId && this.discriminatedBaseIds.has(m.baseId)) {
      const parentInfo = this.named.get(m.baseId);
      if (parentInfo) parentInterfaces.push(parentInfo.fqn);
    }

    // Direct subtypes (whose baseId is m.id, or listed directly in discriminator.mapping without an intermediate discriminated base)
    const directSubIds = new Set<string>();
    const mapping: JavaInterface["mapping"] = [];
    for (const [discVal, targetId] of Object.entries(m.discriminator?.mapping ?? {})) {
      if (targetId === m.id) continue;
      const targetInfo = this.named.get(targetId);
      if (!targetInfo) continue;
      mapping.push({ value: discVal, fqn: targetInfo.fqn, codecExpr: `${targetInfo.fqn}.CODEC` });
      // Find the direct child of m.id along the baseId chain of targetId
      let cur = this.typesById.get(targetId);
      while (cur?.kind === "model" && cur.baseId && cur.baseId !== m.id) {
        const parent = this.typesById.get(cur.baseId);
        if (parent?.kind !== "model") break;
        cur = parent;
      }
      if (cur?.kind === "model" && cur.baseId === m.id) {
        directSubIds.add(cur.id);
      } else {
        directSubIds.add(targetId);
      }
    }
    // Also add any model whose baseId === m.id directly
    for (const other of this.api.types) {
      if (other.kind === "model" && !other.multipart && !other.tuple && other.baseId === m.id) {
        directSubIds.add(other.id);
      }
    }

    const permits: string[] = [];
    let canSeal = directSubIds.size > 0;
    for (const subId of directSubIds) {
      const subInfo = this.named.get(subId);
      if (!subInfo) continue;
      permits.push(subInfo.fqn);
      const subDecl = this.declaredNames.get(subId);
      if (!subDecl || subDecl.pkg !== pkg) canSeal = false;
    }

    // Common getters declared on m itself (not already on parent interface)
    const parentProps = new Set<string>();
    if (m.baseId) {
      for (const anc of this.ancestorChain(m.baseId)) {
        for (const p of anc.properties) parentProps.add(p.wireName);
      }
    }
    const usedFieldNames = new Set<string>();
    const getters = m.properties
      .filter((p) => !parentProps.has(p.wireName))
      .map((p) => {
        const fname = this.propertyJavaName(p, usedFieldNames);
        const { ref: unwrapped, nullable } = this.mapper.unwrap(p.type);
        const optPresence =
          this.featureEnabled("optional-presence", m.decorators, m.namespaceDecorators) && p.optional && nullable;
        const innerType = this.mapper.javaType(unwrapped);
        const type = optPresence ? `${this.runtimePkg}.OptionalValue<${innerType}>` : innerType;
        return {
          getter: getterName(fname),
          type,
          ...(docs && p.docs ? { docs: p.docs } : {}),
        };
      });

    return {
      id: m.id,
      name,
      packageName: pkg,
      packagePath: packagePath(pkg),
      fqn: `${pkg}.${name}`,
      ...(docs && m.docs ? { docs: m.docs } : {}),
      ...(m.deprecated !== undefined ? { deprecated: m.deprecated } : {}),
      annotations: javaAnnotations(m.decorators),
      parentInterfaces,
      permits,
      canSeal,
      discriminatorProperty: m.discriminator!.property,
      mapping,
      getters,
    };
  }

  private ancestorChain(startId: string | undefined): ModelIR[] {
    const chain: ModelIR[] = [];
    let curId = startId;
    while (curId) {
      const t = this.typesById.get(curId);
      if (t?.kind !== "model" || chain.includes(t)) break;
      chain.unshift(t);
      curId = t.baseId;
    }
    return chain;
  }

  private propertyJavaName(p: PropertyIR, used: Set<string>): string {
    const nameArg = decoratorArg(p.decorators, "Java.name");
    const raw = typeof nameArg === "string" && nameArg.trim() ? javaFieldName(nameArg.trim()) : javaFieldName(p.name);
    return uniqueName(raw, used);
  }

  private buildClass(m: ModelIR, name: string, pkg: string): JavaClass {
    const docs = this.featureEnabled("docs", m.decorators, m.namespaceDecorators);
    const validation = this.featureEnabled("validation", m.decorators, m.namespaceDecorators);
    const optPresenceGlobal = this.featureEnabled("optional-presence", m.decorators, m.namespaceDecorators);

    const ancestors = this.ancestorChain(m.baseId);
    const immediateBase = m.baseId ? this.typesById.get(m.baseId) : undefined;
    const extendsConcrete =
      immediateBase?.kind === "model" &&
      !this.discriminatedBaseIds.has(immediateBase.id) &&
      !immediateBase.multipart &&
      !immediateBase.tuple;
    const extendsFqn = extendsConcrete ? this.named.get(immediateBase.id)?.fqn : undefined;

    const implementsFqns: string[] = [];
    if (m.baseId && this.discriminatedBaseIds.has(m.baseId)) {
      const iface = this.named.get(m.baseId);
      if (iface) implementsFqns.push(iface.fqn);
    }

    // Collect fixed discriminator values from all discriminated ancestors + self
    const fixedDiscriminators: { wireName: string; value: string }[] = [];
    for (const anc of ancestors) {
      if (anc.discriminator) {
        const entry = Object.entries(anc.discriminator.mapping).find(([, targetId]) => {
          if (targetId === m.id) return true;
          // Check if targetId is an ancestor of m
          return ancestors.some((a) => a.id === targetId);
        });
        if (entry) {
          fixedDiscriminators.push({ wireName: anc.discriminator.property, value: entry[0] });
        }
      }
    }

    // Collect all properties in order (superclass properties first, overriding by wireName)
    const superPropMap = new Map<string, { prop: PropertyIR; owner: ModelIR }>();
    const ownPropMap = new Map<string, { prop: PropertyIR; owner: ModelIR }>();

    if (extendsConcrete) {
      for (const anc of ancestors) {
        for (const p of anc.properties) superPropMap.set(p.wireName, { prop: p, owner: anc });
      }
      for (const p of m.properties) {
        if (!superPropMap.has(p.wireName)) ownPropMap.set(p.wireName, { prop: p, owner: m });
      }
    } else {
      // Flatten all properties from discriminated interface ancestors + own properties
      for (const anc of ancestors) {
        for (const p of anc.properties) ownPropMap.set(p.wireName, { prop: p, owner: anc });
      }
      for (const p of m.properties) {
        ownPropMap.set(p.wireName, { prop: p, owner: m });
      }
    }

    const usedNames = new Set<string>(["additionalProperties"]);
    // Track discriminator property types declared on discriminated base interfaces so enum discriminators keep the base's enum type
    const discPropBaseTypes = new Map<string, TypeRef>();
    for (const anc of ancestors) {
      if (this.discriminatedBaseIds.has(anc.id) && anc.discriminator) {
        const dp = anc.properties.find((prop) => prop.wireName === anc.discriminator!.property);
        if (dp) discPropBaseTypes.set(dp.wireName, dp.type);
      }
    }

    const toField = (p: PropertyIR, owner: ModelIR, inherited: boolean): JavaField => {
      const fName = this.propertyJavaName(p, usedNames);
      const baseDiscType = discPropBaseTypes.get(p.wireName);
      const effectiveType = baseDiscType && p.type.kind === "literal" ? baseDiscType : p.type;
      const { ref: unwrapped, nullable } = this.mapper.unwrap(effectiveType);
      const optPresence = optPresenceGlobal && p.optional && nullable;
      if (optPresence) this.usesOptionalPresence = true;
      const customPropType = decoratorArg(p.decorators, "Java.type");
      const innerType =
        typeof customPropType === "string" && customPropType.trim()
          ? customPropType.trim()
          : this.mapper.javaType(unwrapped);
      const type = optPresence ? `${this.runtimePkg}.OptionalValue<${innerType}>` : innerType;
      const codecExpr =
        typeof customPropType === "string" && customPropType.trim()
          ? `${this.runtimePkg}.ModelJson.opaque(${innerType}.class)`
          : this.mapper.codecExpr(unwrapped, `${owner.id}.${p.name}`);

      const fixedDisc = fixedDiscriminators.find((d) => d.wireName === p.wireName);
      let defaultExpr: string | undefined;
      if (fixedDisc) {
        if (unwrapped.kind === "named") {
          const info = this.named.get(unwrapped.id);
          if (info?.kind === "enum") defaultExpr = `${info.fqn}.fromValue(${javaString(fixedDisc.value)})`;
          else if (info?.kind === "open-enum") defaultExpr = `${info.fqn}.of(${javaString(fixedDisc.value)})`;
          else defaultExpr = javaString(fixedDisc.value);
        } else {
          defaultExpr = javaString(fixedDisc.value);
        }
      } else if (p.default !== undefined) {
        defaultExpr = this.mapper.defaultExpr(p.default, effectiveType);
      }
      if (defaultExpr === undefined && unwrapped.kind === "literal" && !p.optional) {
        defaultExpr = this.mapper.defaultExpr(unwrapped.value, unwrapped);
      }

      let literalValue: JavaField["literalValue"];
      if (unwrapped.kind === "literal") {
        if (unwrapped.value === null) literalValue = { kind: "null", text: "null" };
        else if (typeof unwrapped.value === "string") literalValue = { kind: "string", text: unwrapped.value };
        else if (typeof unwrapped.value === "boolean")
          literalValue = { kind: "boolean", text: String(unwrapped.value) };
        else if (typeof unwrapped.value === "number")
          literalValue = { kind: "number", text: unwrapped.numericText ?? String(unwrapped.value) };
      }

      const checks =
        validation && !(typeof customPropType === "string" && customPropType.trim())
          ? this.mapper.validationChecks(unwrapped, p.constraints, p.name, "v")
          : [];

      return {
        name: fName,
        getter: getterName(fName),
        setter: setterName(fName),
        wireName: p.wireName,
        type,
        innerType,
        codecExpr,
        optional: p.optional,
        nullable,
        optionalPresence: optPresence,
        isByteArray:
          this.mapper.isByteArray(unwrapped) && !(typeof customPropType === "string" && customPropType.trim()),
        ...(defaultExpr !== undefined ? { defaultExpr } : {}),
        ...(literalValue ? { literalValue } : {}),
        checks,
        ...(docs && p.docs ? { docs: p.docs } : {}),
        ...(p.deprecated !== undefined ? { deprecated: p.deprecated } : {}),
        annotations: javaAnnotations(p.decorators),
        ...(inherited ? { inherited: true } : {}),
        ...(fixedDisc ? { discriminatorDefault: fixedDisc.value } : {}),
      };
    };

    const superFields = [...superPropMap.values()].map(({ prop, owner }) => toField(prop, owner, true));
    const fields = [...ownPropMap.values()].map(({ prop, owner }) => toField(prop, owner, false));

    // Additional properties (from self or nearest ancestor if not inherited via concrete superclass)
    let addRef = m.additionalProperties;
    if (!addRef && !extendsConcrete) {
      for (let i = ancestors.length - 1; i >= 0; i--) {
        if (ancestors[i].additionalProperties) {
          addRef = ancestors[i].additionalProperties;
          break;
        }
      }
    }
    const additionalProperties = addRef
      ? {
          type: this.mapper.javaType(addRef),
          codecExpr: this.mapper.codecExpr(addRef, `${m.id}.additionalProperties`),
          checks: validation ? this.mapper.validationChecks(addRef, undefined, "additionalProperties[*]", "v") : [],
        }
      : undefined;

    return {
      id: m.id,
      name,
      packageName: pkg,
      packagePath: packagePath(pkg),
      fqn: `${pkg}.${name}`,
      ...(docs && m.docs ? { docs: m.docs } : {}),
      ...(m.deprecated !== undefined ? { deprecated: m.deprecated } : {}),
      annotations: javaAnnotations(m.decorators),
      typeParameters: m.typeParameters ?? [],
      ...(extendsFqn ? { extendsFqn } : {}),
      implementsFqns,
      isSubclassed: this.subclassedClassIds.has(m.id),
      fields,
      superFields,
      ...(additionalProperties ? { additionalProperties } : {}),
      forbidExtra: this.extra === "forbid" && !additionalProperties,
      allowExtra: this.extra === "allow" && !additionalProperties,
      fixedDiscriminators,
      validation,
    };
  }
}
