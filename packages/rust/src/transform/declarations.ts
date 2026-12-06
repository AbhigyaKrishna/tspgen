import { NoTarget, type Program } from "@typespec/compiler";
import {
  declarationScopes,
  decoratorArg,
  decoratorArgs,
  resolveMeta,
  type ApiIR,
  type DecoratorData,
  type EnumIR,
  type ModelIR,
  type PropertyIR,
  type ResolvedFeatures,
  type TypeIR,
  type TypeRef,
  type UnionIR,
} from "@tspgen/core";
import { reportDiagnostic, type ExtraPolicy, type RustDateTimeMode, type RustUuidMode } from "../lib.js";
import { rustConstName, rustFieldName, rustModName, rustTypeName, stripRaw, uniqueName } from "../naming.js";
import type {
  RustDiscriminatedBase,
  RustEnum,
  RustEnumMember,
  RustField,
  RustOpenEnum,
  RustStruct,
  RustTuple,
  RustUnion,
  RustUnionVariant,
} from "./model.js";
import { TypeMapper, type NamedInfo } from "./types.js";
import { Unsupported } from "./unsupported.js";

/** Builds all Rust type declarations from `ApiIR`, resolving names, inheritance, discriminators, and recursive cycles. */
export class DeclarationBuilder {
  readonly typesById = new Map<string, TypeIR>();
  readonly named = new Map<string, NamedInfo>();
  readonly mapper: TypeMapper;

  readonly enums: RustEnum[] = [];
  readonly openEnums: RustOpenEnum[] = [];
  readonly discriminatedBases: RustDiscriminatedBase[] = [];
  readonly structs: RustStruct[] = [];
  readonly unions: RustUnion[] = [];
  readonly tuples: RustTuple[] = [];
  readonly structById = new Map<string, RustStruct>();

  usesOptionalPresence = false;

  constructor(
    private readonly program: Program,
    private readonly api: ApiIR,
    private readonly extra: ExtraPolicy,
    uuidMode: RustUuidMode,
    dateTimeMode: RustDateTimeMode,
    private readonly features: ResolvedFeatures,
  ) {
    for (const t of api.types) {
      this.typesById.set(t.id, t);
    }
    this.mapper = new TypeMapper(program, this.typesById, this.named, uuidMode, dateTimeMode);
  }

  build(): void {
    this.registerNames();
    for (const t of this.api.types) {
      if (t.kind === "model" && t.multipart) continue;
      if (t.kind === "union" && t.events) continue;
      const info = this.named.get(t.id);
      if (!info || info.externalType) continue;
      try {
        if (t.kind === "enum") {
          this.buildEnum(t, info);
        } else if (t.kind === "union") {
          this.buildUnion(t, info);
        } else if (t.tuple) {
          this.buildTuple(t, info);
        } else if (t.discriminator) {
          this.buildDiscriminatedBase(t, info);
        } else {
          this.buildStruct(t, info);
        }
      } catch (error) {
        if (error instanceof Unsupported) {
          reportDiagnostic(this.program, {
            code: "unsupported-type",
            format: { id: t.id, reason: error.message },
            target: NoTarget,
          });
        } else {
          throw error;
        }
      }
    }
    this.breakRecursiveCycles();
  }

  private registerNames(): void {
    const candidates: { t: TypeIR; base: string; explicit: boolean; subModule?: string; ext?: string }[] = [];
    for (const t of this.api.types) {
      if (t.kind === "model" && t.multipart) continue;
      if (t.kind === "union" && t.events) continue;
      const ext = this.mapper.externalType(t.decorators);
      const customName = decoratorArg(t.decorators, "Rust.name");
      const explicit = typeof customName === "string" && customName.trim().length > 0;
      const base = explicit ? rustTypeName(customName.trim()) : rustTypeName(t.name);
      const rawMod = decoratorArg(t.decorators, "Rust.moduleName");
      const subModule = typeof rawMod === "string" && rawMod.trim() ? rustModName(rawMod.trim()) : undefined;
      candidates.push({ t, base, explicit, ...(subModule ? { subModule } : {}), ...(ext ? { ext } : {}) });
    }

    // Group collisions within the same submodule
    const groups = new Map<string, typeof candidates>();
    for (const c of candidates) {
      if (c.ext) continue;
      const key = `${c.subModule ?? ""}\0${c.base}`;
      const list = groups.get(key) ?? [];
      list.push(c);
      groups.set(key, list);
    }

    const usedByMod = new Map<string, Map<string, string>>();
    for (const c of candidates) {
      const modKey = c.subModule ?? "";
      let used = usedByMod.get(modKey);
      if (!used) {
        used = new Map();
        usedByMod.set(modKey, used);
      }
      let finalName = c.base;
      if (!c.ext) {
        const list = groups.get(`${modKey}\0${c.base}`) ?? [];
        if (list.length > 1 && !c.explicit) {
          // Disambiguate using shortest namespace prefix
          for (let depth = 1; depth <= c.t.namespace.length; depth++) {
            const prefix = c.t.namespace
              .slice(-depth)
              .map((s) => rustTypeName(s))
              .join("");
            const attempt = `${prefix}${c.base}`;
            if (!used.has(attempt)) {
              finalName = attempt;
              break;
            }
          }
        }
        const prev = used.get(finalName);
        if (prev) {
          if (c.explicit) {
            reportDiagnostic(this.program, {
              code: "duplicate-name",
              format: { name: finalName, first: prev, second: c.t.id },
              target: NoTarget,
            });
          } else {
            let n = 2;
            while (used.has(`${finalName}${n}`)) n++;
            finalName = `${finalName}${n}`;
          }
        }
        used.set(finalName, c.t.id);
      }

      const kind = this.classifyType(c.t);
      const enumKind = c.t.kind === "enum" ? this.classifyEnumMembers(c.t.members) : this.classifyUnionEnumKind(c.t);
      this.named.set(c.t.id, {
        id: c.t.id,
        name: finalName,
        kind,
        ...(c.subModule ? { subModule: c.subModule } : {}),
        ...(enumKind ? { enumKind } : {}),
        ...(c.t.kind === "model" && c.t.typeParameters?.length ? { typeParameters: c.t.typeParameters } : {}),
        ...(c.ext ? { externalType: c.ext } : {}),
      });
    }
  }

  private classifyType(t: TypeIR): NamedInfo["kind"] {
    if (t.kind === "enum") return "enum";
    if (t.kind === "model") {
      if (t.tuple) return "tuple";
      if (t.discriminator) return "discriminated-base";
      return "struct";
    }
    // union
    if (!t.discriminator && this.isClosedLiteralUnion(t)) return "enum";
    if (!t.discriminator && this.isOpenStringUnion(t)) return "open-enum";
    return "union";
  }

  private isClosedLiteralUnion(u: UnionIR): boolean {
    const nonNull = u.variants.filter((v) => !(v.type.kind === "literal" && v.type.value === null));
    if (nonNull.length === 0) return false;
    return nonNull.every(
      (v) => v.type.kind === "literal" && (typeof v.type.value === "string" || typeof v.type.value === "number"),
    );
  }

  private isOpenStringUnion(u: UnionIR): boolean {
    const nonNull = u.variants.filter((v) => !(v.type.kind === "literal" && v.type.value === null));
    if (nonNull.length < 2) return false;
    let hasString = false;
    let hasLiteral = false;
    for (const v of nonNull) {
      if (v.type.kind === "literal" && typeof v.type.value === "string") {
        hasLiteral = true;
      } else if (v.type.kind === "scalar" && v.type.name === "string" && !v.type.custom?.format) {
        hasString = true;
      } else {
        return false;
      }
    }
    return hasString && hasLiteral;
  }

  private classifyEnumMembers(members: { value: string | number; numericText?: string }[]): RustEnum["kind"] {
    let hasStr = false;
    let hasInt = false;
    let hasBigInt = false;
    let hasFloat = false;
    for (const m of members) {
      if (typeof m.value === "string") {
        hasStr = true;
      } else {
        const text = m.numericText ?? String(m.value);
        if (/^-?\d+$/.test(text)) {
          const n = BigInt(text);
          if (n >= -9223372036854775808n && n <= 9223372036854775807n) hasInt = true;
          else hasBigInt = true;
        } else {
          hasFloat = true;
        }
      }
    }
    if (hasStr && (hasInt || hasBigInt || hasFloat)) return "mixed";
    if (hasStr) return "string";
    if (hasFloat) return "float";
    if (hasBigInt) return "bigint";
    return "int";
  }

  private classifyUnionEnumKind(t: TypeIR): RustEnum["kind"] | undefined {
    if (t.kind !== "union" || t.discriminator || !this.isClosedLiteralUnion(t)) return undefined;
    const members = t.variants
      .filter((v) => v.type.kind === "literal" && v.type.value !== null)
      .map((v) => {
        const lit = v.type as Extract<TypeRef, { kind: "literal" }>;
        return {
          value: lit.value as string | number,
          ...(lit.numericText ? { numericText: lit.numericText } : {}),
        };
      });
    return this.classifyEnumMembers(members);
  }

  private derivesOf(decorators: DecoratorData): string[] {
    return decoratorArgs(decorators, "Rust.derive")
      .map((args) => (typeof args[0] === "string" ? args[0].trim() : ""))
      .filter(Boolean);
  }

  private attrsOf(decorators: DecoratorData): string[] {
    return decoratorArgs(decorators, "Rust.attr")
      .map((args) => (typeof args[0] === "string" ? args[0].trim() : ""))
      .filter(Boolean);
  }

  private featureFor(t: TypeIR, key: "validation" | "enum-unknown" | "optional-presence" | "docs"): boolean {
    const meta = resolveMeta(declarationScopes(t.decorators, t.namespaceDecorators), "rust");
    return this.features.at(key, meta, t.kind);
  }

  private buildEnum(e: EnumIR, info: NamedInfo): void {
    const kind = this.classifyEnumMembers(e.members);
    const docsOn = this.featureFor(e, "docs");
    const unknown = kind === "string" && this.featureFor(e, "enum-unknown");
    const used = new Set<string>(unknown ? ["Unknown"] : []);
    const members: RustEnumMember[] = [];
    const seenWire = new Map<string, "string" | "num">();

    for (const m of e.members) {
      const text = typeof m.value === "string" ? m.value : (m.numericText ?? String(m.value));
      const wireKind = typeof m.value === "string" ? "string" : "num";
      const prev = seenWire.get(text);
      if (prev && prev !== wireKind) {
        throw new Unsupported(`conflicting string and numeric member '${text}'`);
      }
      seenWire.set(text, wireKind);

      const custom = decoratorArg(m.decorators, "Rust.name");
      const rawName = typeof custom === "string" && custom.trim() ? custom.trim() : m.name;
      const name = uniqueName(rustTypeName(rawName, "Variant"), used);
      const valueKind: RustEnumMember["valueKind"] =
        typeof m.value === "string" ? "string" : /^-?\d+$/.test(text) ? "int" : "float";
      members.push({
        name,
        value: m.value,
        ...(m.numericText ? { numericText: m.numericText } : {}),
        valueKind,
        ...(docsOn && m.docs ? { docs: m.docs } : {}),
        ...(m.deprecated !== undefined ? { deprecated: m.deprecated } : {}),
      });
    }

    this.enums.push({
      id: e.id,
      name: info.name,
      ...(info.subModule ? { subModule: info.subModule } : {}),
      ...(docsOn && e.docs ? { docs: e.docs } : {}),
      ...(e.deprecated !== undefined ? { deprecated: e.deprecated } : {}),
      derives: this.derivesOf(e.decorators),
      attrs: this.attrsOf(e.decorators),
      kind,
      unknown,
      members,
    });
  }

  private buildUnion(u: UnionIR, info: NamedInfo): void {
    const docsOn = this.featureFor(u, "docs");

    if (info.kind === "enum") {
      const nonNull = u.variants.filter((v) => v.type.kind === "literal" && v.type.value !== null);
      const membersRaw = nonNull.map((v) => {
        const lit = v.type as Extract<TypeRef, { kind: "literal" }>;
        return {
          name: v.name ?? String(lit.value),
          value: lit.value as string | number,
          ...(lit.numericText ? { numericText: lit.numericText } : {}),
          ...(v.docs ? { docs: v.docs } : {}),
          ...(v.deprecated !== undefined ? { deprecated: v.deprecated } : {}),
        };
      });
      const kind = this.classifyEnumMembers(membersRaw);
      const unknown = kind === "string" && this.featureFor(u, "enum-unknown");
      const used = new Set<string>(unknown ? ["Unknown"] : []);
      const members: RustEnumMember[] = [];
      for (const m of membersRaw) {
        const text = typeof m.value === "string" ? m.value : (m.numericText ?? String(m.value));
        const name = uniqueName(rustTypeName(m.name, "Variant"), used);
        const valueKind: RustEnumMember["valueKind"] =
          typeof m.value === "string" ? "string" : /^-?\d+$/.test(text) ? "int" : "float";
        members.push({
          name,
          value: m.value,
          ...(m.numericText ? { numericText: m.numericText } : {}),
          valueKind,
          ...(docsOn && m.docs ? { docs: m.docs } : {}),
          ...(m.deprecated !== undefined ? { deprecated: m.deprecated } : {}),
        });
      }
      this.enums.push({
        id: u.id,
        name: info.name,
        ...(info.subModule ? { subModule: info.subModule } : {}),
        ...(docsOn && u.docs ? { docs: u.docs } : {}),
        ...(u.deprecated !== undefined ? { deprecated: u.deprecated } : {}),
        derives: this.derivesOf(u.decorators),
        attrs: this.attrsOf(u.decorators),
        kind,
        unknown,
        members,
      });
      return;
    }

    if (info.kind === "open-enum") {
      const usedConst = new Set<string>();
      const usedMethod = new Set<string>(["as_str", "from_wire_text", "to_wire_text"]);
      const members: RustOpenEnum["members"] = [];
      for (const v of u.variants) {
        if (v.type.kind !== "literal" || typeof v.type.value !== "string") continue;
        const label = v.name ?? v.type.value;
        const constName = uniqueName(rustConstName(label, "VALUE"), usedConst);
        const methodName = uniqueName(rustFieldName(label, "value"), usedMethod);
        members.push({
          constName,
          methodName,
          value: v.type.value,
          ...(docsOn && v.docs ? { docs: v.docs } : {}),
          ...(v.deprecated !== undefined ? { deprecated: v.deprecated } : {}),
        });
      }
      this.openEnums.push({
        id: u.id,
        name: info.name,
        ...(info.subModule ? { subModule: info.subModule } : {}),
        ...(docsOn && u.docs ? { docs: u.docs } : {}),
        ...(u.deprecated !== undefined ? { deprecated: u.deprecated } : {}),
        derives: this.derivesOf(u.decorators),
        attrs: this.attrsOf(u.decorators),
        members,
      });
      return;
    }

    // Discriminated or untagged union
    const kind: RustUnion["kind"] = u.discriminator
      ? u.discriminator.envelope === "object"
        ? "discriminated-object"
        : "discriminated-none"
      : "untagged";
    const usedVariants = new Set<string>();
    const variants: RustUnionVariant[] = [];

    for (const v of u.variants) {
      if (!u.discriminator && v.type.kind === "literal" && v.type.value === null) continue;
      const mapped = this.mapper.map(v.type, `${u.id}.${v.name ?? "variant"}`);
      const vType = mapped.nullable ? `::std::option::Option<${mapped.rustType}>` : mapped.rustType;
      const rawName = v.name ?? this.variantLabel(v.type);
      const variantName = uniqueName(rustTypeName(rawName, "Variant"), usedVariants);
      const isLitOrEnum =
        v.type.kind === "literal" ||
        (v.type.kind === "named" &&
          (this.named.get(v.type.id)?.kind === "enum" || this.named.get(v.type.id)?.kind === "open-enum"));
      const validateExpr = this.mapper.nestedValidateExpr(v.type, "v", "path");
      variants.push({
        variantName,
        ...(u.discriminator && v.name ? { tag: v.name } : {}),
        type: vType,
        boxed: false,
        jsonKind: mapped.jsonKind,
        isLiteralOrEnum: isLitOrEnum,
        isBytes: mapped.isBytes,
        ...(mapped.wireEncoding ? { wireEncoding: mapped.wireEncoding } : {}),
        ...(validateExpr ? { validateExpr } : {}),
        ...(docsOn && v.docs ? { docs: v.docs } : {}),
      });
    }

    this.unions.push({
      id: u.id,
      name: info.name,
      ...(info.subModule ? { subModule: info.subModule } : {}),
      ...(docsOn && u.docs ? { docs: u.docs } : {}),
      ...(u.deprecated !== undefined ? { deprecated: u.deprecated } : {}),
      derives: this.derivesOf(u.decorators),
      attrs: this.attrsOf(u.decorators),
      kind,
      ...(u.discriminator
        ? {
            discriminatorProperty: u.discriminator.property,
            envelopeProperty: u.discriminator.envelopeProperty,
          }
        : {}),
      variants,
    });
  }

  private variantLabel(ref: TypeRef): string {
    if (ref.kind === "nullable") return this.variantLabel(ref.of);
    if (ref.kind === "named") return this.named.get(ref.id)?.name ?? ref.id;
    if (ref.kind === "scalar") return ref.custom?.name ?? ref.name;
    if (ref.kind === "array") return `${this.variantLabel(ref.of)}List`;
    if (ref.kind === "map") return `${this.variantLabel(ref.of)}Map`;
    if (ref.kind === "literal") return String(ref.value);
    return ref.kind;
  }

  private buildTuple(m: ModelIR, info: NamedInfo): void {
    const docsOn = this.featureFor(m, "docs");
    const validation = this.featureFor(m, "validation");
    const items: RustTuple["items"] = m.properties.map((p, idx) => {
      const mapped = this.mapper.map(p.type, `${m.id}.item${idx + 1}`);
      const type = mapped.nullable ? `::std::option::Option<${mapped.rustType}>` : mapped.rustType;
      const checks = validation ? this.mapper.checksFor(p.type, p.constraints, mapped) : [];
      const validateExpr = validation ? this.mapper.nestedValidateExpr(p.type, "v", "&item_path") : undefined;
      return {
        name: `item${idx + 1}`,
        type,
        boxed: false,
        ...(mapped.wireEncoding ? { wireEncoding: mapped.wireEncoding } : {}),
        isBytes: mapped.isBytes,
        checks,
        ...(validateExpr ? { validateExpr } : {}),
      };
    });
    this.tuples.push({
      id: m.id,
      name: info.name,
      ...(info.subModule ? { subModule: info.subModule } : {}),
      ...(docsOn && m.docs ? { docs: m.docs } : {}),
      ...(m.deprecated !== undefined ? { deprecated: m.deprecated } : {}),
      derives: this.derivesOf(m.decorators),
      attrs: this.attrsOf(m.decorators),
      items,
      validation,
    });
  }

  private buildDiscriminatedBase(m: ModelIR, info: NamedInfo): void {
    const docsOn = this.featureFor(m, "docs");
    const disc = m.discriminator!;
    const used = new Set<string>();
    const variants: RustDiscriminatedBase["variants"] = [];

    for (const [value, subId] of Object.entries(disc.mapping)) {
      const subInfo = this.named.get(subId);
      if (!subInfo) continue;
      const variantName = uniqueName(rustTypeName(subInfo.name, "Variant"), used);
      const typeName = subInfo.subModule ? `self::${subInfo.subModule}::${subInfo.name}` : `self::${subInfo.name}`;
      variants.push({
        variantName,
        value,
        typeName,
        boxed: false,
        isNestedBase: subInfo.kind === "discriminated-base",
      });
    }

    this.discriminatedBases.push({
      id: m.id,
      name: info.name,
      ...(info.subModule ? { subModule: info.subModule } : {}),
      ...(docsOn && m.docs ? { docs: m.docs } : {}),
      ...(m.deprecated !== undefined ? { deprecated: m.deprecated } : {}),
      derives: this.derivesOf(m.decorators),
      attrs: this.attrsOf(m.decorators),
      discriminatorProperty: disc.property,
      variants,
    });
  }

  private buildStruct(m: ModelIR, info: NamedInfo): void {
    const docsOn = this.featureFor(m, "docs");
    const validation = this.featureFor(m, "validation");
    const optPresence = this.featureFor(m, "optional-presence");

    // Collect full ancestor chain (base first → derived last)
    const chain: ModelIR[] = [];
    for (let cur: ModelIR | undefined = m; cur && !chain.includes(cur);) {
      chain.unshift(cur);
      const base: TypeIR | undefined = cur.baseId ? this.typesById.get(cur.baseId) : undefined;
      cur = base?.kind === "model" ? base : undefined;
    }

    // Collect fixed discriminator wire values from any discriminated ancestors
    const fixedDiscMap = new Map<string, string>();
    for (let i = 0; i < chain.length - 1; i++) {
      const ancestor = chain[i];
      if (!ancestor.discriminator) continue;
      const next = chain[i + 1];
      for (const [val, subId] of Object.entries(ancestor.discriminator.mapping)) {
        if (subId === next.id) {
          fixedDiscMap.set(ancestor.discriminator.property, val);
          break;
        }
      }
    }

    // Flatten properties (derived overrides base with same wireName)
    const propByWire = new Map<string, PropertyIR>();
    const propOrder: string[] = [];
    for (const c of chain) {
      for (const p of c.properties) {
        if (!propByWire.has(p.wireName)) propOrder.push(p.wireName);
        propByWire.set(p.wireName, p);
      }
    }

    // Additional properties from nearest model in chain
    let additionalRef: TypeRef | undefined;
    for (let i = chain.length - 1; i >= 0; i--) {
      if (chain[i].additionalProperties) {
        additionalRef = chain[i].additionalProperties;
        break;
      }
    }

    const usedFields = new Set<string>(["additional_properties", "extra_properties"]);
    const fields: RustField[] = [];
    for (const wireName of propOrder) {
      const p = propByWire.get(wireName)!;
      const ext = this.mapper.externalType(p.decorators);
      const mapped = this.mapper.map(p.type, `${m.id}.${p.name}`, ext);
      const customField = decoratorArg(p.decorators, "Rust.name");
      const baseField = typeof customField === "string" && customField.trim() ? customField.trim() : p.name;
      const name = uniqueName(rustFieldName(baseField, "field"), usedFields);
      const rawName = stripRaw(name);
      const optionalPresence = optPresence && p.optional && mapped.nullable;
      if (optionalPresence) this.usesOptionalPresence = true;

      let type: string;
      if (optionalPresence) {
        type = `self::runtime::OptionalValue<${mapped.rustType}>`;
      } else if (p.optional || mapped.nullable) {
        type = `::std::option::Option<${mapped.rustType}>`;
      } else {
        type = mapped.rustType;
      }

      const discVal = fixedDiscMap.get(wireName);
      const defaultExpr =
        discVal !== undefined && mapped.rustType === "::std::string::String"
          ? `::std::string::String::from(${JSON.stringify(discVal)})`
          : this.mapper.defaultExpr(p.type, p.default, mapped);

      const checks = validation && !ext ? this.mapper.checksFor(p.type, p.constraints, mapped) : [];
      const nestedValidateExpr =
        validation && !ext ? this.mapper.nestedValidateExpr(p.type, "v", "&field_path") : undefined;

      const innerRef = p.type.kind === "nullable" ? p.type.of : p.type;
      let literalValue: RustField["literalValue"];
      if (innerRef.kind === "literal") {
        if (innerRef.value === null) literalValue = { kind: "null", text: "null" };
        else if (typeof innerRef.value === "string") literalValue = { kind: "string", text: innerRef.value };
        else if (typeof innerRef.value === "boolean") literalValue = { kind: "boolean", text: String(innerRef.value) };
        else literalValue = { kind: "number", text: innerRef.numericText ?? String(innerRef.value) };
      }

      fields.push({
        name,
        rawName,
        wireName,
        type,
        innerType: mapped.rustType,
        boxed: false,
        optional: p.optional,
        nullable: mapped.nullable,
        optionalPresence,
        ...(mapped.wireEncoding ? { wireEncoding: mapped.wireEncoding } : {}),
        ...(defaultExpr !== undefined ? { defaultExpr } : {}),
        ...(literalValue ? { literalValue } : {}),
        checks,
        ...(nestedValidateExpr ? { validateNested: true, nestedValidateExpr } : {}),
        ...(docsOn && p.docs ? { docs: p.docs } : {}),
        ...(p.deprecated !== undefined ? { deprecated: p.deprecated } : {}),
        attrs: this.attrsOf(p.decorators),
        ...(discVal !== undefined ? { discriminatorDefault: discVal } : {}),
        isBytes: mapped.isBytes,
        hasFloat: mapped.hasFloat,
      });
    }

    let additionalProperties: RustStruct["additionalProperties"];
    if (additionalRef) {
      const mapped = this.mapper.map(additionalRef, `${m.id}.additionalProperties`);
      const valType = mapped.nullable ? `::std::option::Option<${mapped.rustType}>` : mapped.rustType;
      const checks = validation ? this.mapper.checksFor(additionalRef, undefined, mapped) : [];
      const valueValidateExpr = validation
        ? this.mapper.nestedValidateExpr(additionalRef, "v", "&entry_path")
        : undefined;
      additionalProperties = {
        type: valType,
        ...(valueValidateExpr ? { valueValidateExpr } : {}),
        checks,
        ...(mapped.wireEncoding ? { wireEncoding: mapped.wireEncoding } : {}),
        isBytes: mapped.isBytes,
      };
    }

    const fixedDiscriminators = [...fixedDiscMap.entries()]
      .filter(([wire]) => !propByWire.has(wire))
      .map(([wireName, value]) => ({ wireName, value }));

    const struct: RustStruct = {
      id: m.id,
      name: info.name,
      ...(info.subModule ? { subModule: info.subModule } : {}),
      ...(docsOn && m.docs ? { docs: m.docs } : {}),
      ...(m.deprecated !== undefined ? { deprecated: m.deprecated } : {}),
      derives: this.derivesOf(m.decorators),
      attrs: this.attrsOf(m.decorators),
      typeParameters: m.typeParameters ?? [],
      fields,
      ...(additionalProperties ? { additionalProperties } : {}),
      forbidExtra: !additionalProperties && this.extra === "forbid",
      allowExtra: !additionalProperties && this.extra === "allow",
      fixedDiscriminators,
      validation,
    };
    this.structs.push(struct);
    this.structById.set(m.id, struct);
  }

  /**
   * Detects value-size cycles among generated Rust types (ignoring heap-indirected `Vec` and `BTreeMap` edges)
   * using Tarjan's SCC algorithm, and wraps cyclic fields/variants/items in `::std::boxed::Box<...>`.
   */
  private breakRecursiveCycles(): void {
    const typeNameToId = new Map<string, string>();
    for (const [id, info] of this.named.entries()) {
      if (info.externalType) continue;
      const full = info.subModule ? `self::${info.subModule}::${info.name}` : `self::${info.name}`;
      typeNameToId.set(full, id);
    }

    const extractDirectTarget = (rustType: string): string | undefined => {
      let cur = rustType.trim();
      for (;;) {
        if (cur.startsWith("::std::option::Option<") && cur.endsWith(">")) {
          cur = cur.slice("::std::option::Option<".length, -1).trim();
        } else if (cur.startsWith("self::runtime::OptionalValue<") && cur.endsWith(">")) {
          cur = cur.slice("self::runtime::OptionalValue<".length, -1).trim();
        } else {
          break;
        }
      }
      if (
        cur.startsWith("::std::vec::Vec<") ||
        cur.startsWith("::std::collections::BTreeMap<") ||
        cur.startsWith("::std::boxed::Box<")
      ) {
        return undefined;
      }
      const base = cur.includes("<") ? cur.slice(0, cur.indexOf("<")) : cur;
      return typeNameToId.get(base);
    };

    const adj = new Map<string, Set<string>>();
    const addEdge = (from: string, to?: string) => {
      if (!to) return;
      let s = adj.get(from);
      if (!s) {
        s = new Set();
        adj.set(from, s);
      }
      s.add(to);
    };

    for (const s of this.structs) {
      for (const f of s.fields) addEdge(s.id, extractDirectTarget(f.innerType));
    }
    for (const b of this.discriminatedBases) {
      for (const v of b.variants) addEdge(b.id, extractDirectTarget(v.typeName));
    }
    for (const u of this.unions) {
      for (const v of u.variants) addEdge(u.id, extractDirectTarget(v.type));
    }
    for (const t of this.tuples) {
      for (const it of t.items) addEdge(t.id, extractDirectTarget(it.type));
    }

    // Tarjan's SCC
    let index = 0;
    const indices = new Map<string, number>();
    const lowlink = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const sccOf = new Map<string, number>();
    let sccCount = 0;

    const strongConnect = (v: string) => {
      indices.set(v, index);
      lowlink.set(v, index);
      index++;
      stack.push(v);
      onStack.add(v);
      for (const w of adj.get(v) ?? []) {
        if (!indices.has(w)) {
          strongConnect(w);
          lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
        } else if (onStack.has(w)) {
          lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
        }
      }
      if (lowlink.get(v) === indices.get(v)) {
        const id = sccCount++;
        for (;;) {
          const w = stack.pop()!;
          onStack.delete(w);
          sccOf.set(w, id);
          if (w === v) break;
        }
      }
    };

    for (const node of adj.keys()) {
      if (!indices.has(node)) strongConnect(node);
    }

    const inCycle = (from: string, to?: string): boolean => {
      if (!to) return false;
      if (from === to) return true;
      return sccOf.has(from) && sccOf.get(from) === sccOf.get(to);
    };

    for (const s of this.structs) {
      for (const f of s.fields) {
        if (inCycle(s.id, extractDirectTarget(f.innerType))) {
          f.boxed = true;
          const boxedInner = `::std::boxed::Box<${f.innerType}>`;
          if (f.optionalPresence) f.type = `self::runtime::OptionalValue<${boxedInner}>`;
          else if (f.optional || f.nullable) f.type = `::std::option::Option<${boxedInner}>`;
          else f.type = boxedInner;
        }
      }
    }
    for (const b of this.discriminatedBases) {
      for (const v of b.variants) {
        if (inCycle(b.id, extractDirectTarget(v.typeName))) {
          v.boxed = true;
        }
      }
    }
    for (const u of this.unions) {
      for (const v of u.variants) {
        if (inCycle(u.id, extractDirectTarget(v.type))) {
          v.boxed = true;
        }
      }
    }
    for (const t of this.tuples) {
      for (const it of t.items) {
        if (inCycle(t.id, extractDirectTarget(it.type))) {
          it.boxed = true;
        }
      }
    }
  }
}
