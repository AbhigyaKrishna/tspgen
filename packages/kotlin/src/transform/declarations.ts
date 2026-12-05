import { NoTarget, type Program } from "@typespec/compiler";
import {
  type ApiIR,
  type CustomScalarIR,
  type DecoratorData,
  type EnumIR,
  type ModelIR,
  type PropertyIR,
  type ParamIR,
  type OperationIR,
  type StreamIR,
  type TypeIR,
  type TypeRef,
  type UnionIR,
  metaScopes,
  metaStrings,
  reportDiagnostic as reportCoreDiagnostic,
  resolveMeta,
  type MetaScopes,
  type ResolvedFeatures,
} from "@abhigyakrishna/tspgen-core";
import { kotlinString } from "../kotlin-string.js";
import { reportDiagnostic, type EnumMemberNaming } from "../lib.js";
import { camel, identifier, typeName } from "../naming.js";
import { collectionChecks, constraintChecks, propertyChecks, type CheckContext } from "./checks.js";
import {
  countNamedUses,
  enumMemberName,
  needsGenericCodec,
  unionShapeOf,
  type UnionShape,
} from "./declaration-helpers.js";
import { decoratorArg, decoratorArgs } from "./decorators.js";
import { renderDefault } from "./defaults.js";
import { EncodingBuilder } from "./encodings.js";
import type {
  KtDataClass,
  KtDecl,
  KtProperty,
  KtSealedInterface,
  KtStream,
  KtTypeAlias,
  KtTypeUse,
  KtValueClass,
  ScalarStyle,
} from "./model.js";
import { mappedPackage } from "./packages.js";
import {
  fqnTypeUse,
  genericOf,
  JSON_ELEMENT,
  listOf,
  mapOf,
  nullable,
  scalarTypeUse,
  serializedIn,
  type DateTimeMapping,
  type DecimalMapping,
  type UuidMapping,
  UUID_TYPES,
} from "./type-map.js";
import { fillEnumDecl, fillUnionDecl, nestUnionVariants, type UnionContext } from "./unions.js";

export interface DeclarationOptions {
  modelsPackage: string;
  dateTime?: DateTimeMapping;
  decimal?: DecimalMapping;
  uuid?: UuidMapping;
  /** nested: variant models only a sealed union uses are declared inside it. */
  unionVariants?: "nested" | "top-level";
  enumMemberNaming: EnumMemberNaming;
  packages?: Record<string, string>;
  versionSegment?: string;
  validation?: boolean;
  features?: ResolvedFeatures;
  scalarStyle?: ScalarStyle;
}

const SCALAR_STYLES: readonly ScalarStyle[] = ["inline", "typealias", "value-class"];

/** Builds Kotlin declarations for every IR type and resolves TypeRefs to Kotlin type uses. */
export class DeclarationBuilder {
  private readonly decls = new Map<string, KtDecl>();
  /** Variant data classes moved inside their sealed union, by IR id. */
  private readonly nested = new Map<string, { parent: KtSealedInterface; decl: KtDataClass }>();
  private readonly mapped = new Map<string, KtTypeUse>();
  /** Template instances mapped with @Kotlin.type: rendered as `<fqn><args>`. */
  private readonly generic = new Map<string, { fqn: string; args: TypeRef[] }>();
  private readonly types: Map<string, TypeIR>;
  /**
   * Per data-class decl id, the source PropertyIR by wire name — recorded in `fillModel` and
   * consulted only after sealed unions have removed discriminator properties, so validation
   * checks are never emitted for properties no longer on the class.
   */
  private readonly modelProps = new Map<string, Map<string, PropertyIR>>();
  /** Ids of multipart models (with parts, or request bodies): plain (non-@Serializable) classes, as they hold files. */
  private readonly multipartModels: Set<string>;
  private usesFile = false;
  private usesSseMessage = false;
  private usesULongAsString = false;
  private usesModelCheck = false;
  private usesPresence = false;
  readonly numberSerializers = new Set<string>();
  readonly encodings: EncodingBuilder;

  get presenceUsed(): boolean {
    return this.usesPresence;
  }
  /** Value-class scalars used with a property's own `@encode(string)`: their generated `<Name>AsStringSerializer`. */
  private readonly usedValueClassAsString = new Map<string, { name: string; fqn: string; wraps: "Long" | "ULong" }>();

  constructor(
    private readonly program: Program,
    private readonly api: ApiIR,
    private readonly options: DeclarationOptions,
  ) {
    this.encodings = new EncodingBuilder(options.modelsPackage);
    this.types = new Map(api.types.map((t) => [t.id, t]));
    this.multipartModels = new Set([
      ...api.types.flatMap((t) => (t.kind === "model" && t.multipart ? [t.id] : [])),
      ...api.services.flatMap((s) =>
        s.groups.flatMap((g) =>
          g.operations.flatMap((op) =>
            op.body?.kind === "multipart" && op.body.type.kind === "named" ? [op.body.type.id] : [],
          ),
        ),
      ),
    ]);
  }

  /** FQN of the generated `HttpFile` class (models package). */
  get httpFileFqn(): string {
    return `${this.options.modelsPackage}.HttpFile`;
  }

  /** Whether any type use so far mapped `Http.File` to `HttpFile`. */
  get fileUsed(): boolean {
    return this.usesFile;
  }

  /** FQN of the generated `SseMessage` class (models package): the element of untyped event streams. */
  get sseMessageFqn(): string {
    return `${this.options.modelsPackage}.SseMessage`;
  }

  /** Whether some operation streams untyped server-sent events (so `SseMessage` is generated). */
  get sseMessageUsed(): boolean {
    return this.usesSseMessage;
  }

  /** FQN of the generated `ModelCheckException` class (models package): what the generated checks throw. */
  get modelCheckExceptionFqn(): string {
    return `${this.options.modelsPackage}.ModelCheckException`;
  }

  /** Whether some generated check (or an @meta check naming it) throws `ModelCheckException`. */
  get modelCheckUsed(): boolean {
    return this.usesModelCheck;
  }

  /** Whether some type use is a string-encoded ULong (ModelSerializers.kt then declares ULongAsStringSerializer). */
  get ulongAsStringUsed(): boolean {
    return this.usesULongAsString;
  }

  /** Value-class scalars whose `<Name>AsStringSerializer` ModelSerializers.kt must declare (see `valueClassAsString`). */
  get valueClassAsStringSerializers(): { name: string; fqn: string; wraps: "Long" | "ULong" }[] {
    return [...this.usedValueClassAsString.values()];
  }

  /** The Kotlin side of a response stream whose body type is `ref`: its events declaration, else `SseMessage`. */
  stream(stream: StreamIR, ref: TypeRef): KtStream {
    const decl = stream.events && ref.kind === "named" ? this.decls.get(ref.id) : undefined;
    if (decl?.kind === "events") return { type: this.typeUse(ref), events: decl };
    this.usesSseMessage = true;
    return { type: { text: "SseMessage", imports: [this.sseMessageFqn], nullable: false } };
  }

  /** Kotlin name of property `name` declared on model `modelId`, as its data class declares it. */
  /** Whether a model property may be null in Kotlin (optional or nullable); true when the property is unknown. */
  propertyNullable(modelId: string | undefined, name: string): boolean {
    const model = modelId ? this.types.get(modelId) : undefined;
    const prop = model?.kind === "model" ? model.properties.find((p) => p.name === name) : undefined;
    return prop ? prop.optional || prop.type.kind === "nullable" : true;
  }

  /**
   * The fully qualified OptionalValue class when the property is generated as `OptionalValue<T>`
   * (features.strict-optionals, or optional-presence on a nullable property), else undefined.
   */
  propertyPresence(modelId: string | undefined, name: string): string | undefined {
    const model = modelId ? this.types.get(modelId) : undefined;
    const prop = model?.kind === "model" ? model.properties.find((p) => p.name === name) : undefined;
    if (!prop?.optional) return undefined;
    const features = this.options.features?.values;
    const presence =
      Boolean(features?.["strict-optionals"]) ||
      (prop.type.kind === "nullable" && Boolean(features?.["optional-presence"]));
    return presence ? `${this.options.modelsPackage}.OptionalValue` : undefined;
  }

  propertyName(modelId: string, name: string): string {
    const model = this.types.get(modelId);
    const prop = model?.kind === "model" ? model.properties.find((p) => p.name === name) : undefined;
    return prop ? this.kotlinName(prop) : identifier(camel(name));
  }

  private kotlinName(p: PropertyIR): string {
    return identifier(decoratorArg(p.decorators, "Kotlin.name") ?? camel(p.name));
  }

  parameterChecks(parameter: Pick<ParamIR, "name" | "type" | "constraints">, type: KtTypeUse, name: string): string[] {
    const source: PropertyIR = { ...parameter, wireName: parameter.name, optional: false, decorators: {} };
    const property: KtProperty = { name, wireName: parameter.name, type, override: false, annotations: [], meta: {} };
    const checks = this.checks(source, property, parameter.name);
    if (checks.length) this.usesModelCheck = true;
    return checks;
  }

  build(): KtDecl[] {
    for (const t of this.api.types) {
      const fqn = decoratorArg(t.decorators, "Kotlin.type");
      if (!fqn) continue;
      if (t.kind === "model" && t.templateArgs?.length) this.generic.set(t.id, { fqn, args: t.templateArgs });
      else this.mapped.set(t.id, fqnTypeUse(fqn));
    }
    const own = this.api.types.filter((t) => !this.mapped.has(t.id) && !this.generic.has(t.id));
    const homonyms = this.homonyms(own);
    for (const t of own) this.decls.set(t.id, this.shell(t, homonyms.get(t.id)));
    // User scalars declared as typealiases / value classes, before any type use refers to them.
    for (const scalar of this.api.customScalars) {
      if (decoratorArg(scalar.decorators, "Kotlin.type")) continue;
      const decl = this.scalarDecl(scalar);
      if (decl) this.decls.set(scalar.id, decl);
    }
    // Enums (and enum-like unions) first so model defaults can reference members; sealed unions
    // last so they can adjust their variant data classes.
    for (const t of own) if (t.kind === "enum") this.fillEnum(t);
    for (const t of own) if (t.kind === "union" && this.unionShape(t) !== "sealed-interface") this.fillUnion(t);
    for (const t of own) if (t.kind === "model") this.prepareModel(t);
    for (const t of own) if (t.kind === "model") this.fillModel(t);
    for (const t of own) if (t.kind === "union" && this.unionShape(t) === "sealed-interface") this.fillUnion(t);
    if (this.options.unionVariants !== "top-level") {
      const uses = countNamedUses(this.api);
      for (const t of own)
        if (t.kind === "union" && this.unionShape(t) === "sealed-interface") this.nestVariants(t, uses);
    }
    this.fillDefaults();
    this.fillChecks();
    this.checkDuplicates();
    return [...this.decls.values()];
  }

  typeUse(ref: TypeRef): KtTypeUse {
    switch (ref.kind) {
      case "named": {
        const generic = this.generic.get(ref.id);
        if (generic)
          return genericOf(
            fqnTypeUse(generic.fqn),
            generic.args.map((arg) => this.typeUse(arg)),
          );
        const base = this.namedTypeUse(ref.id);
        return ref.args?.length && base !== JSON_ELEMENT
          ? genericOf(
              base,
              ref.args.map((arg) => this.typeUse(arg)),
            )
          : base;
      }
      case "typeParam":
        return { text: ref.name, imports: [], nullable: false };
      case "array":
        return this.encodings.array(listOf(this.typeUse(ref.of)), ref.delimiter);
      case "map":
        return mapOf(this.typeUse(ref.of));
      case "scalar": {
        const fqn = decoratorArg(ref.custom?.decorators, "Kotlin.type");
        if (fqn) return fqnTypeUse(fqn);
        const std = this.stdScalarUse(ref.name, ref.custom?.format);
        const base = this.encodings.typeUse(
          ref.encoding === "string" ? this.stringEncoded(std) : std,
          ref.name,
          ref.wireEncoding,
        );
        const decl = ref.custom ? this.decls.get(ref.custom.id) : undefined;
        if (decl?.kind === "typealias") {
          const needs = serializedIn(base);
          return {
            ...base,
            text: decl.name,
            imports: [decl.fqn],
            underlying: base,
            ...(needs.length ? { needs } : {}),
          };
        }
        if (decl?.kind === "value-class") {
          // A value class has one wire encoding, fixed by the scalar's own @encode (`stringEncoded` above, on
          // `decl.value`). A use's own @encode(string) then wraps it in a generated `<Name>AsStringSerializer` —
          // same class, same wire, just annotated at this use (see `valueClassAsString`).
          if (ref.encoding === "string" && !decl.value.serializer) {
            const wrapped = this.valueClassAsString(decl);
            if (wrapped) return wrapped;
          }
          const wrapped: KtTypeUse = {
            text: decl.name,
            imports: [decl.fqn],
            nullable: false,
            underlying: base,
            wrapper: "value-class",
          };
          return base.serializer !== decl.value.serializer ? this.encodings.wrap(wrapped, base) : wrapped;
        }
        return base;
      }
      case "literal":
        if (ref.value === null)
          return { text: "JsonNull", imports: ["kotlinx.serialization.json.JsonNull"], nullable: false };
        return this.literalType(ref);
      case "nullable":
        return nullable(this.typeUse(ref.of));
      case "file":
        this.usesFile = true;
        return { text: "HttpFile", imports: [this.httpFileFqn], nullable: false, file: true };
      case "unknown":
        return JSON_ELEMENT;
    }
  }

  /** A std scalar's type use; a java.time / java.math class is written qualified when a generated type takes its name. */
  private literalType(ref: Extract<TypeRef, { kind: "literal" }>): KtTypeUse {
    if (typeof ref.value === "string") return scalarTypeUse("string");
    if (typeof ref.value === "boolean") return scalarTypeUse("boolean");
    if (ref.numericText && !/^-?\d+$/.test(ref.numericText)) return this.exactNumberUse("numeric");
    const value = ref.numericText ? BigInt(ref.numericText) : undefined;
    if (value !== undefined && (value < -(1n << 63n) || value >= 1n << 63n)) return this.exactNumberUse("integer");
    if (typeof ref.value === "number" && Number.isInteger(ref.value)) {
      return scalarTypeUse(ref.value >= -2147483648 && ref.value <= 2147483647 ? "int32" : "int64");
    }
    return scalarTypeUse("float64");
  }

  /** `ownName`: the declaration being built from this scalar (not yet registered for `hasName`). */
  private stdScalarUse(name: string, format?: string, ownName?: string): KtTypeUse {
    const uuid = this.options.uuid;
    if (name === "string" && format === "uuid" && (uuid === "java" || uuid === "kotlin")) {
      const [text, fqn] = UUID_TYPES[uuid];
      // java.util.UUID has no kotlinx serializer: `needs` asks for the generated UUIDSerializer (see serializedIn).
      const extra = { uuid, ...(uuid === "java" ? { needs: [fqn] } : {}) } as const;
      return this.hasName(text) || text === ownName
        ? { text: fqn, imports: [], nullable: false, ...extra }
        : { text, imports: [fqn], nullable: false, ...extra };
    }
    if (this.options.features?.values["precise-numbers"] && (name === "decimal" || name === "decimal128")) {
      if (this.options.decimal === "string") {
        this.numberSerializers.add("DecimalTextSerializer");
        return {
          text: "String",
          imports: [],
          nullable: false,
          serializer: "DecimalTextSerializer",
          serialImports: ["kotlinx.serialization.Serializable", `${this.options.modelsPackage}.DecimalTextSerializer`],
        };
      }
      return this.exactNumberUse("numeric");
    }
    if (this.options.features?.values["precise-numbers"] && (name === "integer" || name === "numeric")) {
      return this.exactNumberUse(name);
    }
    const scalar = scalarTypeUse(name, this.options.dateTime, this.options.decimal);
    const fqn = scalar.imports.find((i) => i.startsWith("java.time.") || i.startsWith("java.math."));
    return fqn && this.hasName(scalar.text) ? { text: fqn, imports: [], nullable: false } : scalar;
  }

  private exactNumberUse(name: "integer" | "numeric"): KtTypeUse {
    const type = name === "integer" ? "BigInteger" : "BigDecimal";
    const serializer = name === "integer" ? "BigIntegerSerializer" : "NumericSerializer";
    this.numberSerializers.add(serializer);
    return {
      text: this.hasName(type) ? `java.math.${type}` : type,
      imports: [`java.math.${type}`],
      nullable: false,
      serializer,
      serialImports: [`${this.options.modelsPackage}.${serializer}`, "kotlinx.serialization.Serializable"],
    };
  }

  /**
   * `@encode(string)`: Long (int64, integer, safeint) with kotlinx's LongAsStringSerializer, ULong with the generated
   * ULongAsStringSerializer. Exact decimal codecs preserve the explicit string wire kind.
   */
  private stringEncoded(type: KtTypeUse): KtTypeUse {
    if (type.serializer === "DecimalTextSerializer") {
      this.numberSerializers.add("DecimalTextAsStringSerializer");
      return {
        ...type,
        serializer: "DecimalTextAsStringSerializer",
        serialImports: [
          "kotlinx.serialization.Serializable",
          `${this.options.modelsPackage}.DecimalTextAsStringSerializer`,
        ],
      };
    }
    if (type.serializer === "NumericSerializer") {
      this.numberSerializers.add("BigDecimalAsStringSerializer");
      return {
        ...type,
        serializer: "BigDecimalAsStringSerializer",
        serialImports: [
          "kotlinx.serialization.Serializable",
          `${this.options.modelsPackage}.BigDecimalAsStringSerializer`,
        ],
      };
    }
    if (type.text === "BigInteger" || type.text === "java.math.BigInteger") {
      this.numberSerializers.add("BigIntegerAsStringSerializer");
      return {
        ...type,
        serializer: "BigIntegerAsStringSerializer",
        serialImports: [
          "kotlinx.serialization.Serializable",
          `${this.options.modelsPackage}.BigIntegerAsStringSerializer`,
        ],
      };
    }
    if (type.text === "Long") {
      return {
        ...type,
        serializer: "LongAsStringSerializer",
        serialImports: ["kotlinx.serialization.Serializable", "kotlinx.serialization.builtins.LongAsStringSerializer"],
      };
    }
    if (type.text === "ULong") {
      this.usesULongAsString = true;
      return {
        ...type,
        serializer: "ULongAsStringSerializer",
        serialImports: ["kotlinx.serialization.Serializable", `${this.options.modelsPackage}.ULongAsStringSerializer`],
      };
    }
    return type;
  }

  /**
   * `scalar-style: value-class`, a use's own `@encode(string)` (the scalar itself is not already string-encoded):
   * `<Name>AsStringSerializer`, generated once per scalar in ModelSerializers.kt, wraps `LongAsStringSerializer` /
   * the generated `ULongAsStringSerializer` around `decl.value` — `Long`/`ULong` only, since decimal-based value
   * classes (`String`/`BigDecimal`) already write a JSON string and need no serializer at the use site.
   */
  private valueClassAsString(decl: KtValueClass): KtTypeUse | undefined {
    const wraps = decl.value.text === "Long" ? "Long" : decl.value.text === "ULong" ? "ULong" : undefined;
    if (!wraps) return undefined;
    const serializerName = `${decl.name}AsStringSerializer`;
    if (!this.usedValueClassAsString.has(decl.id)) {
      this.usedValueClassAsString.set(decl.id, { name: serializerName, fqn: decl.fqn, wraps });
      if (wraps === "ULong") this.usesULongAsString = true;
    }
    return {
      text: decl.name,
      imports: [decl.fqn],
      nullable: false,
      underlying: decl.value,
      wrapper: "value-class",
      serializer: serializerName,
      serialImports: ["kotlinx.serialization.Serializable", `${this.options.modelsPackage}.${serializerName}`],
    };
  }

  /** A named type without its type arguments: mapped, nested in a sealed union, or its own declaration. */
  private namedTypeUse(id: string): KtTypeUse {
    const mapped = this.mapped.get(id);
    if (mapped) return mapped;
    const nested = this.nested.get(id);
    if (nested)
      return {
        text: `${nested.parent.name}.${nested.decl.name}`,
        imports: [nested.parent.fqn],
        nullable: false,
        structuredParam: true,
      };
    const decl = this.decls.get(id);
    if (!decl) return JSON_ELEMENT;
    return {
      text: decl.name,
      imports: [decl.fqn],
      nullable: false,
      ...(["data-class", "sealed-interface", "untagged-union"].includes(decl.kind) ? { structuredParam: true } : {}),
      ...(decl.kind === "enum" && decl.jsonValues ? { enumWire: true } : {}),
      ...(decl.kind === "value-class" && decl.constants
        ? { underlying: decl.value, wrapper: "value-class" as const }
        : {}),
    };
  }

  /** True if a model-level declaration already uses this simple name. */
  hasName(name: string): boolean {
    return [...this.decls.values()].some((d) => d.name === name);
  }

  /** Annotation lines: @Deprecated, @Kotlin.annotate and `annotations` from kotlin-scoped @meta. */
  annotations(
    item: { decorators: DecoratorData; deprecated?: string },
    where: string,
    scopes: MetaScopes = metaScopes(item.decorators),
  ): string[] {
    const list: string[] = [];
    if (item.deprecated !== undefined) list.push(`@Deprecated(${kotlinString(item.deprecated)})`);
    list.push(...decoratorArgs(item.decorators, "Kotlin.annotate"));
    list.push(...metaStrings(this.program, resolveMeta(scopes, "kotlin"), "annotations", where));
    // Merged scopes concatenate arrays, so an annotation inherited from several levels repeats.
    return [...new Set(list)];
  }

  operationDocs(operation: OperationIR, scopes: MetaScopes): string | undefined {
    if (this.options.features && !this.options.features.at("docs", resolveMeta(scopes, "kotlin"), "operation"))
      return undefined;
    const parameters = operation.params.flatMap((parameter) => {
      const text = [
        parameter.docs,
        parameter.deprecated !== undefined ? `Deprecated: ${parameter.deprecated}` : undefined,
      ]
        .filter(Boolean)
        .join(" ");
      return text ? [`@param ${identifier(camel(parameter.name))} ${text}`] : [];
    });
    if (operation.body) {
      const text = [
        operation.body.docs,
        operation.body.deprecated !== undefined ? `Deprecated: ${operation.body.deprecated}` : undefined,
      ]
        .filter(Boolean)
        .join(" ");
      if (text) parameters.push(`@param ${identifier(camel(operation.body.name ?? "body"))} ${text}`);
    }
    return [operation.docs, ...parameters].filter(Boolean).join("\n") || undefined;
  }

  /**
   * Names of types another namespace declares under the same name and package: prefixed with their namespace, unless
   * theirs is the outermost.
   */
  private homonyms(types: readonly TypeIR[]): Map<string, string> {
    const groups = new Map<string, TypeIR[]>();
    for (const t of types) {
      const key = `${this.declaredPackage(t.decorators) ?? mappedPackage(this.options.packages, t.namespace) ?? this.options.modelsPackage}.${decoratorArg(t.decorators, "Kotlin.name") ?? typeName(t.name)}`;
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    const names = new Map<string, string>();
    for (const group of groups.values()) {
      const depths = group.map((t) => t.namespace.length);
      const outermost = Math.min(...depths);
      const kept = depths.filter((d) => d === outermost).length === 1 ? depths.indexOf(outermost) : -1;
      if (group.length < 2 || new Set(group.map((t) => t.namespace.join("."))).size < group.length) continue;
      for (const [i, t] of group.entries()) {
        if (i !== kept && !decoratorArg(t.decorators, "Kotlin.name"))
          names.set(t.id, typeName(`${t.namespace.at(-1)}_${t.name}`));
      }
    }
    return names;
  }

  /** The wire values of an enum, a literal or a union of literals; empty for other types. */
  private enumValues(ref: TypeRef): string[] {
    if (ref.kind === "literal") return [ref.numericText ?? JSON.stringify(ref.value)];
    const type = ref.kind === "named" ? this.types.get(ref.id) : undefined;
    if (type?.kind === "enum") return type.members.map((m) => m.numericText ?? JSON.stringify(m.value));
    return type?.kind === "union" && !type.discriminator ? type.variants.flatMap((v) => this.enumValues(v.type)) : [];
  }

  private declaredPackage(decorators: TypeIR["decorators"]): string | undefined {
    const pkg = decoratorArg(decorators, "Kotlin.packageName");
    return pkg && this.options.versionSegment ? `${pkg}.${this.options.versionSegment}` : pkg;
  }

  private shell(t: TypeIR, homonym?: string): KtDecl {
    const name = homonym ?? decoratorArg(t.decorators, "Kotlin.name") ?? typeName(t.name);
    const pkg =
      this.declaredPackage(t.decorators) ??
      mappedPackage(this.options.packages, t.namespace) ??
      this.options.modelsPackage;
    const scopes = metaScopes(t.decorators);
    const meta = resolveMeta(scopes, "kotlin");
    const implementsMeta = metaStrings(this.program, meta, "implements", t.id);
    const base = {
      id: t.id,
      name,
      package: pkg,
      fqn: `${pkg}.${name}`,
      ...(t.docs ? { docs: t.docs } : {}),
      annotations: this.annotations(t, t.id, scopes),
      meta: scopes,
      imports: metaStrings(this.program, meta, "imports", t.id),
    };
    switch (t.kind) {
      case "model":
        return t.discriminator
          ? {
              ...base,
              kind: "sealed-interface",
              discriminator: t.discriminator.property,
              properties: [],
              implements: [...implementsMeta],
              variants: [],
            }
          : {
              ...base,
              kind: "data-class",
              properties: [],
              implements: [...implementsMeta],
              checks: [],
              ...(this.multipartModels.has(t.id) ? { plain: true } : {}),
              ...(t.typeParameters?.length ? { typeParameters: t.typeParameters } : {}),
            };
      case "enum":
        return t.members.every((m) => typeof m.value === "string") || this.options.features?.values["numeric-enums"]
          ? { ...base, kind: "enum", members: [] }
          : { ...base, kind: "typealias", target: JSON_ELEMENT };
      case "union":
        if (t.events) return { ...base, kind: "events", events: [] };
        switch (this.unionShape(t)) {
          case "enum":
            return { ...base, kind: "enum", members: [] };
          case "sealed-interface":
            return {
              ...base,
              kind: "sealed-interface",
              discriminator: t.discriminator!.property,
              properties: [],
              implements: [...implementsMeta],
              variants: [],
            };
          case "untagged":
            return { ...base, kind: "untagged-union", variants: [] };
          case "open-enum":
            return { ...base, kind: "value-class", value: scalarTypeUse("string"), checks: [], constants: [] };
          case "json":
          case "string-alias":
            return { ...base, kind: "typealias", target: JSON_ELEMENT };
        }
    }
  }

  /** A user scalar's style: its `scalarStyle` meta when valid (else invalid-meta), otherwise the option. */
  private scalarStyle(s: CustomScalarIR): ScalarStyle {
    const fallback = this.options.scalarStyle ?? "inline";
    const value = resolveMeta(metaScopes(s.decorators), "kotlin").scalarStyle;
    if (value === undefined) return fallback;
    const style = SCALAR_STYLES.find((x) => x === value);
    if (style) return style;
    reportCoreDiagnostic(this.program, {
      code: "invalid-meta",
      format: { key: "scalarStyle", where: s.id, expected: 'one of "inline", "typealias", "value-class"' },
      target: NoTarget,
    });
    return fallback;
  }

  /** The typealias / value class of a user scalar; undefined when inlined. */
  private scalarDecl(s: CustomScalarIR): KtTypeAlias | KtValueClass | undefined {
    const style = this.scalarStyle(s);
    if (style === "inline") return undefined;
    const name = decoratorArg(s.decorators, "Kotlin.name") ?? typeName(s.name);
    const pkg =
      this.declaredPackage(s.decorators) ??
      mappedPackage(this.options.packages, s.namespace) ??
      this.options.modelsPackage;
    const scopes = metaScopes(s.decorators);
    const std = this.stdScalarUse(s.root, s.format, name);
    const value = this.encodings.typeUse(
      s.encoding === "string" ? this.stringEncoded(std) : std,
      s.root,
      s.wireEncoding,
    );
    const base = {
      id: s.id,
      name,
      package: pkg,
      fqn: `${pkg}.${name}`,
      ...(s.docs && this.options.features?.values.docs !== false ? { docs: s.docs } : {}),
      annotations: this.annotations(s, s.id, scopes),
      meta: scopes,
      imports: metaStrings(this.program, resolveMeta(scopes, "kotlin"), "imports", s.id),
    };
    if (style === "typealias") return { ...base, kind: "typealias", target: value };
    const c = this.options.validation ? s.constraints : undefined;
    const checks = c ? constraintChecks("value", name, c, value, false) : [];
    this.throwsModelCheck(base, checks);
    return { ...base, kind: "value-class", value, checks };
  }

  private unionShape(u: UnionIR): UnionShape {
    return unionShapeOf(u, this.types, this.options.features);
  }

  private memberName(name: string): string {
    return enumMemberName(name, this.options.enumMemberNaming);
  }

  private unionContext(): UnionContext {
    return {
      program: this.program,
      types: this.types,
      decls: this.decls,
      nested: this.nested,
      enumMemberNaming: this.options.enumMemberNaming,
      features: this.options.features,
      unionShape: (u) => this.unionShape(u),
      typeUse: (ref) => this.typeUse(ref),
      enumValues: (ref) => this.enumValues(ref),
      chain: (model) => this.chain(model),
      annotations: (item, where) => this.annotations(item, where),
    };
  }

  private fillEnum(e: EnumIR): void {
    fillEnumDecl(this.unionContext(), e);
  }

  private fillUnion(u: UnionIR): void {
    fillUnionDecl(this.unionContext(), u);
  }

  private nestVariants(u: UnionIR, uses: Map<string, number>): void {
    nestUnionVariants(this.unionContext(), u, uses);
  }

  private fillModel(model: ModelIR): void {
    const decl = this.decls.get(model.id)!;
    if (decl.kind === "sealed-interface") {
      decl.properties = model.properties
        .filter((p) => !this.chain(model).some((m) => m.discriminator?.property === p.name))
        .map((p) => this.property(p, false, model.id));
      if (this.nestedDiscriminators(model)) {
        decl.cases = this.discriminatorCases(model);
        for (const base of this.chain(model).slice(0, -1)) {
          const parent = this.decls.get(base.id);
          if (parent?.kind === "sealed-interface") decl.implements.push(parent.fqn);
        }
      }
      return;
    }
    if (decl.kind !== "data-class") return;
    const chain = this.chain(model);
    const discriminators = new Set(chain.flatMap((m) => (m.discriminator ? [m.discriminator.property] : [])));
    const sealedBases = chain
      .slice(0, -1)
      .filter((m) => m.discriminator && this.decls.get(m.id)?.kind === "sealed-interface");
    const abstractNames = new Set(sealedBases.flatMap((m) => m.properties.map((p) => p.name)));
    const byName = new Map<string, PropertyIR>();
    for (const m of chain) for (const p of m.properties) if (!discriminators.has(p.name)) byName.set(p.name, p);
    const props = [...byName.values()];
    decl.properties = props.map((p) => this.property(p, abstractNames.has(p.name), model.id));
    if (this.nestedDiscriminators(model)) {
      this.modelProps.set(model.id, new Map(props.map((p) => [p.wireName, p])));
      decl.properties.unshift(...this.discriminatorProperties(chain, model.id));
      for (const base of sealedBases) decl.implements.push(this.decls.get(base.id)!.fqn);
      return;
    }
    if (
      decl.properties.some((property) => {
        const type = property.presence ?? property.type;
        return needsGenericCodec(type);
      })
    )
      decl.jsonCodec = true;
    this.modelProps.set(model.id, new Map(props.map((p) => [p.wireName, p])));
    this.fillSealedParents(model, decl, sealedBases);
  }

  private prepareModel(model: ModelIR): void {
    const declaration = this.decls.get(model.id);
    if (declaration?.kind !== "data-class") return;
    const chain = this.chain(model);
    const additional = chain.findLast((item) => item.additionalProperties)?.additionalProperties;
    if (additional) {
      const names = new Set(
        chain.flatMap((item) => item.properties.map((property) => this.kotlinName(property).replaceAll("`", ""))),
      );
      let name = "additionalProperties";
      while (names.has(name)) name += "_";
      declaration.additional = { name, type: mapOf(this.typeUse(additional)) };
    }
    if (model.tuple) declaration.tuple = true;
  }

  /** Defaults name final constructors, after sealed variants have acquired their nested names. */
  private fillDefaults(): void {
    for (const [id, properties] of this.modelProps) {
      const declaration = this.decls.get(id) ?? this.nested.get(id)?.decl;
      if (declaration?.kind !== "data-class") continue;
      declaration.properties = declaration.properties.map((property) => {
        const source = properties.get(property.wireName);
        return source?.default === undefined ? property : this.property(source, property.override, id);
      });
    }
  }

  /**
   * Fills `checks` on every data class, after sealed unions have removed discriminator
   * properties (`fillUnion` runs after `fillModel` for sealed interfaces) — so a check for a
   * property no longer on the class is never emitted. Property order first, then @meta lines.
   */
  private fillChecks(): void {
    for (const [id, byWireName] of this.modelProps) {
      const decl = this.decls.get(id) ?? this.nested.get(id)?.decl;
      if (decl?.kind !== "data-class") continue;
      const generated = decl.properties.flatMap((prop) => {
        const p = byWireName.get(prop.wireName);
        return p ? this.checks(p, prop, `${id}.${p.name}`) : [];
      });
      if (decl.additional && this.options.validation !== false) {
        const model = this.types.get(id);
        const ref =
          model?.kind === "model"
            ? this.chain(model).findLast((item) => item.additionalProperties)?.additionalProperties
            : undefined;
        if (ref)
          generated.push(
            ...collectionChecks(
              this.checkContext(),
              { kind: "map", of: ref },
              decl.additional.type,
              decl.additional.name,
              decl.additional.name,
            ),
          );
      }
      const meta = metaStrings(this.program, resolveMeta(decl.meta, "kotlin"), "checks", id);
      this.throwsModelCheck(decl, [...generated, ...meta.filter((line) => /\bModelCheckException\b/.test(line))]);
      decl.checks = [...generated, ...meta];
    }
  }

  /** Records that `decl`'s `checks` (generated ones, or @meta ones naming it) throw `ModelCheckException`. */
  private throwsModelCheck(decl: { imports: string[] }, checks: readonly string[]): void {
    if (checks.length === 0) return;
    this.usesModelCheck = true;
    decl.imports.push(this.modelCheckExceptionFqn);
  }

  private fillSealedParents(model: ModelIR, decl: KtDataClass, sealedBases: ModelIR[]): void {
    for (const base of sealedBases) {
      decl.implements.push(this.decls.get(base.id)!.fqn);
      const value = Object.entries(base.discriminator!.mapping).find(([, id]) => id === model.id)?.[0];
      if (value !== undefined) decl.serialName = value;
      decl.discriminator = base.discriminator!.property;
    }
  }

  /** Whether `model`'s hierarchy has discriminators on several levels, which kotlinx cannot express by itself. */
  private nestedDiscriminators(model: ModelIR): boolean {
    const root = this.chain(model)[0];
    for (const t of this.types.values()) {
      if (t.kind !== "model" || !t.discriminator) continue;
      const chain = this.chain(t);
      if (
        chain[0] === root &&
        new Set(chain.flatMap((m) => (m.discriminator ? [m.discriminator.property] : []))).size > 1
      )
        return true;
    }
    return false;
  }

  private discriminatorCases(model: ModelIR): { value: string; type: string }[] {
    return [...this.types.values()].flatMap((t) => {
      if (t.kind !== "model" || t === model || !this.chain(t).includes(model)) return [];
      const own = t.properties.find((p) => p.name === model.discriminator!.property)?.type;
      const decl = this.decls.get(t.id);
      return own?.kind === "literal" && decl ? [{ value: String(own.value), type: decl.name }] : [];
    });
  }

  private discriminatorProperties(chain: ModelIR[], owner: string): KtProperty[] {
    const names = new Set(chain.flatMap((m) => (m.discriminator ? [m.discriminator.property] : [])));
    return [...names].flatMap((name) => {
      const source = chain.flatMap((m) => m.properties).findLast((p) => p.name === name && p.type.kind === "literal");
      if (!source) return [];
      const prop = this.property(source, false, owner);
      const value = this.defaultLiteral(
        (source.type as Extract<TypeRef, { kind: "literal" }>).value,
        source.type,
        prop.type,
      );
      return [{ ...prop, default: value, encodeDefault: true }];
    });
  }

  private chain(model: ModelIR): ModelIR[] {
    const chain: ModelIR[] = [];
    let current: ModelIR | undefined = model;
    while (current) {
      chain.unshift(current);
      const base: TypeIR | undefined = current.baseId ? this.types.get(current.baseId) : undefined;
      current = base?.kind === "model" ? base : undefined;
    }
    return chain;
  }

  private property(p: PropertyIR, override: boolean, owner: string): KtProperty {
    const name = this.kotlinName(p);
    const fqn = decoratorArg(p.decorators, "Kotlin.type");
    let type = fqn ? fqnTypeUse(fqn) : this.typeUse(p.type);
    const defaultValue = p.default !== undefined ? this.defaultLiteral(p.default, p.type, type) : undefined;
    if (p.optional && defaultValue === undefined) type = nullable(type);
    const prop: KtProperty = {
      name,
      wireName: p.wireName,
      type,
      override,
      ...(p.docs ? { docs: p.docs } : {}),
      annotations: this.annotations(p, `${owner}.${p.name}`),
      meta: metaScopes(p.decorators),
    };
    if (name.replaceAll("`", "") !== p.wireName && !this.multipartModels.has(owner)) prop.serialName = p.wireName;
    // Multipart request classes are not @Serializable: no serializer annotations there.
    if (!this.multipartModels.has(owner)) {
      if (type.serializer) prop.annotations = [`@Serializable(with = ${type.serializer}::class)`, ...prop.annotations];
      if (type.serialText) prop.serialType = type.serialText;
      if (type.serialImports?.length) prop.serialImports = type.serialImports;
    }
    if (defaultValue !== undefined) {
      prop.default = defaultValue;
      if (!p.optional && !this.multipartModels.has(owner)) prop.encodeDefault = true;
    } else if (p.optional) prop.default = "null";
    const presence =
      Boolean(this.options.features?.values["strict-optionals"]) ||
      (p.type.kind === "nullable" && Boolean(this.options.features?.values["optional-presence"]));
    if (p.optional && !this.multipartModels.has(owner) && presence) {
      this.usesPresence = true;
      const present = fqn ? fqnTypeUse(fqn) : this.typeUse(p.type);
      prop.presence = present;
      const inner =
        present.serialText ??
        (present.serializer ? `@Serializable(with = ${present.serializer}::class) ${present.text}` : present.text);
      prop.annotations = prop.annotations.filter((a) => a !== `@Serializable(with = ${type.serializer}::class)`);
      prop.serialType = `OptionalValue<${inner}>`;
      prop.type = {
        text: `OptionalValue<${present.text}>`,
        imports: [...present.imports, `${this.options.modelsPackage}.OptionalValue`],
        nullable: false,
        ...(present.needs ? { needs: present.needs } : {}),
      };
      prop.default = "OptionalValue.Absent";
      prop.annotations.push("@EncodeDefault(EncodeDefault.Mode.NEVER)");
    }
    return prop;
  }

  private checkContext(): CheckContext {
    return {
      program: this.program,
      validation: this.options.validation,
      typeUse: (ref) => this.typeUse(ref),
      defaultLiteral: (value, ref, type) => this.defaultLiteral(value, ref, type),
    };
  }

  private checks(p: PropertyIR, prop: KtProperty, where: string): string[] {
    return propertyChecks(this.checkContext(), p, prop, where);
  }

  private defaultLiteral(value: unknown, ref: TypeRef, type: KtTypeUse): string | undefined {
    return renderDefault(value, ref, type, {
      declaration: (id) => this.decls.get(id) ?? this.nested.get(id)?.decl,
      source: (id) => this.types.get(id),
      typeUse: (reference) => this.typeUse(reference),
      propertyName: (id, name) => this.propertyName(id, name),
      enumMemberName: (name) => this.memberName(name),
      ...(this.options.features?.values["optional-presence"] || this.options.features?.values["strict-optionals"]
        ? { optionalValue: `${this.options.modelsPackage}.OptionalValue` }
        : {}),
      ...(this.options.features?.values["strict-optionals"] ? { strictOptionals: true } : {}),
    });
  }

  private checkDuplicates(): void {
    const seen = new Map<string, string>();
    for (const decl of this.decls.values()) {
      const first = seen.get(decl.fqn);
      if (first) {
        reportDiagnostic(this.program, {
          code: "duplicate-type-name",
          format: { fqn: decl.fqn, first, second: decl.id },
          target: NoTarget,
        });
      } else {
        seen.set(decl.fqn, decl.id);
      }
    }
  }
}
