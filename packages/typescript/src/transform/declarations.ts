import { NoTarget, type Program } from "@typespec/compiler";
import {
  declarationScopes,
  decoratorArg,
  metaBoolean,
  metaObjects,
  metaScopes,
  metaStrings,
  reportDiagnostic as reportCoreDiagnostic,
  resolveMeta,
  type MetaData,
  type ApiIR,
  type DecoratorData,
  type EnumIR,
  type ModelIR,
  type PropertyIR,
  ExactNumericDefault,
  type ResolvedFeatures,
  type StreamIR,
  type TypeIR,
  type TypeRef,
  type UnionIR,
} from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic } from "../lib.js";
import { memberName, propertyKey, RESERVED_WORDS, typeName } from "../naming.js";
import { constrain } from "./constraints.js";
import type {
  EnumStyle,
  TsDecl,
  TsEnumMember,
  TsEvent,
  TsInterface,
  TsProperty,
  TsStream,
  TsTypeUse,
} from "./model.js";
import {
  arrayOf,
  dateUse,
  declUse,
  externalUse,
  FILE,
  genericDeclUse,
  genericOf,
  literalUse,
  nullable,
  objectUse,
  recordOf,
  scalarUse,
  simple,
  tupleOf,
  typeParamUse,
  unionOf,
  UNKNOWN,
  wireScalarUse,
  formatUse,
  bigCodecOf,
  bigUse,
  BIG_CODECS,
  DATE_CODECS,
  type BigCodec,
  type BigNumbers,
  type DateWire,
} from "./type-map.js";

/** JSON of a collected default; exact numbers (beyond a JavaScript number) as their decimal text. */
function defaultJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (v instanceof ExactNumericDefault ? v.text : v));
}

/** Whether a collected default is plain JSON a schema can return as is (no exact-number placeholders). */
function plainDefault(value: unknown): boolean {
  if (value instanceof ExactNumericDefault) return false;
  if (
    typeof value === "number" &&
    (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
  )
    return false;
  if (Array.isArray(value)) return value.every(plainDefault);
  if (value !== null && typeof value === "object") return Object.values(value).every(plainDefault);
  return ["string", "number", "boolean"].includes(typeof value) || value === null;
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** `@TS.type(name, module?)` override, if applied. */
export function typeOverride(decorators: DecoratorData | undefined): TsTypeUse | undefined {
  const args = decorators?.["TS.type"]?.at(-1);
  if (!args || typeof args[0] !== "string") return undefined;
  return externalUse(args[0], typeof args[1] === "string" ? args[1] : undefined, true);
}

export interface DeclarationOptions {
  layout?: "per-type" | "single-file";
  /** Schema generation controls warnings for constraints that cannot be checked. */
  zod?: boolean;
  effect?: boolean;
  enumStyle?: EnumStyle;
  declaration?: "interface" | "type";
  features?: ResolvedFeatures;
  dateType?: "string" | "date";
  /** `big-numbers`: int64 & co. as `bigint`/exact text, decoded from (and encoded to) exact JSON numbers. */
  bigNumbers?: BigNumbers;
  /** `features.defaults`: schemas fill missing optional properties with their declared defaults. */
  defaults?: boolean;
  /** `features.format-checks`: schemas check `@format("uuid")`/`@format("email")` strings and `url`. */
  formatChecks?: boolean;
}

const ENUM_STYLES: readonly EnumStyle[] = ["union-const", "union", "enum", "const-array"];

/** Builds TS declarations for every IR type and resolves TypeRefs to TS type uses. */
export class DeclarationBuilder {
  private readonly decls = new Map<string, TsDecl>();
  private readonly declNames = new Set<string>();
  /** Declaration names by type id (see `nameDeclarations`). */
  private names = new Map<string, string>();
  private readonly mapped = new Map<string, TsTypeUse>();
  /** Template instances mapped with @TS.type: rendered as `<name><args>`. */
  private readonly generic = new Map<string, { base: TsTypeUse; args: TypeRef[] }>();
  private readonly types: Map<string, TypeIR>;
  private sseMessageDecl: TsInterface | undefined;
  /** Ids of declarations whose zod schema contains a codec (see `computeCodecs`). */
  private readonly codecIds = new Set<string>();
  private readonly datesUsed = new Set<string>();
  private readonly bigUsed = new Set<BigCodec>();

  constructor(
    private readonly program: Program,
    private readonly api: ApiIR,
    private readonly options: DeclarationOptions = {},
  ) {
    this.types = new Map(api.types.map((t) => [t.id, t]));
  }

  build(): TsDecl[] {
    for (const t of this.api.types) {
      const override = typeOverride(t.decorators);
      if (!override) continue;
      if (t.kind === "model" && t.templateArgs?.length)
        this.generic.set(t.id, { base: override, args: t.templateArgs });
      else this.mapped.set(t.id, override);
    }
    const own = this.api.types.filter((t) => !this.mapped.has(t.id) && !this.generic.has(t.id));
    this.names = this.nameDeclarations(own);
    for (const t of own) {
      const decl = this.shell(t);
      this.decls.set(t.id, decl);
      this.declNames.add(decl.name);
    }
    this.computeCodecs(own);
    for (const t of own) if (t.kind === "enum") this.fillEnum(t);
    for (const t of own) if (t.kind === "model") this.fillModel(t);
    for (const t of own) if (t.kind === "union") this.fillUnion(t);
    this.checkDuplicates();
    return [...this.decls.values()];
  }

  /** Validated `@TS.name` override (must be a valid TS identifier, rejecting path traversal / injection), else `fallback`. */
  resolveName(decorators: DecoratorData | undefined, fallback: string, where: string): string {
    const raw = decoratorArg(decorators, "TS.name");
    if (raw === undefined) return fallback;
    if (!IDENTIFIER.test(raw)) {
      reportDiagnostic(this.program, {
        code: "invalid-name",
        format: { name: raw, where, fallback },
        target: NoTarget,
      });
      return fallback;
    }
    return raw;
  }

  /** `SseMessage`, the element of untyped event streams, once some operation streams them. */
  get sseMessage(): TsInterface | undefined {
    return this.sseMessageDecl;
  }

  /** The file declaring `dateTimeCodec`: models/codecs.ts, or types.ts in the single-file layout. */
  get codecsFile(): string {
    return this.options.layout === "single-file" ? "types" : "models/codecs";
  }

  /** Whether some type use so far is a `Date` (so `dateTimeCodec` is generated). */
  get codecsUsed(): boolean {
    return this.datesUsed.size > 0 || this.bigUsed.size > 0;
  }

  /** Whether some type use so far is a `big-numbers` codec (JSON is then parsed/serialized with `parseJson`/`stringifyJson`). */
  get bigNumbersUsed(): boolean {
    return this.bigUsed.size > 0;
  }

  /** The date codecs used so far, in declaration order. */
  get codecs(): string[] {
    return [
      ...Object.values(DATE_CODECS).filter((c) => this.datesUsed.has(c)),
      ...BIG_CODECS.filter((c) => this.bigUsed.has(c)),
    ];
  }

  /** The TypeScript side of a response stream whose body type is `ref`: its events union, else `SseMessage`. */
  stream(stream: StreamIR, ref: TypeRef): TsStream {
    const id = stream.events && ref.kind === "named" ? ref.id : undefined;
    const union = id ? this.types.get(id) : undefined;
    if (id && union?.kind === "union" && union.events && this.decls.has(id)) {
      return {
        type: this.typeUse(ref),
        events: union.events.map((e): TsEvent => {
          const json = /[/+]json(;|$)/.test(e.contentType);
          const payload = this.typeUse(e.payload);
          const data = json
            ? "json"
            : payload.text === "number"
              ? "number"
              : payload.text === "boolean"
                ? "boolean"
                : "text";
          const literal = e.payload.kind === "literal" ? e.payload.value : undefined;
          return {
            event: e.name,
            data,
            ...(literal !== undefined
              ? { literal: json ? JSON.stringify(literal) : String(literal), value: literal }
              : {}),
            terminal: e.terminal,
          };
        }),
      };
    }
    this.sseMessageDecl ??= {
      kind: "interface",
      declaration: this.options.declaration ?? "interface",
      id: "$sse.SseMessage",
      name: "SseMessage",
      file: this.options.layout === "single-file" ? "types" : "models/SseMessage",
      namespace: [],
      docs: "One server-sent event of an untyped event stream.",
      meta: {},
      jsdoc: [],
      extends: [],
      properties: [
        {
          key: "event",
          wireName: "event",
          type: scalarUse("string"),
          optional: true,
          docs: 'The `event:` name; absent for the default "message" type.',
          meta: {},
          readonly: false,
          jsdoc: [],
        },
        {
          key: "data",
          wireName: "data",
          type: scalarUse("string"),
          optional: false,
          docs: 'The `data:` lines, joined with "\\n".',
          meta: {},
          readonly: false,
          jsdoc: [],
        },
        {
          key: "id",
          wireName: "id",
          type: scalarUse("string"),
          optional: true,
          docs: "The last `id:`.",
          meta: {},
          readonly: false,
          jsdoc: [],
        },
        {
          key: "retry",
          wireName: "retry",
          type: scalarUse("int64"),
          optional: true,
          docs: "The event's `retry:` reconnection delay in milliseconds.",
          meta: {},
          readonly: false,
          jsdoc: [],
        },
      ],
    };
    return { type: declUse("SseMessage", this.sseMessageDecl.file) };
  }

  /** Wire name (the TS object key) of property `name` of model `modelId`; `name` when unknown. */
  propertyWireName(modelId: string, name: string): string {
    const model = this.types.get(modelId);
    return (model?.kind === "model" ? model.properties.find((p) => p.name === name)?.wireName : undefined) ?? name;
  }

  /** Whether a model property may be absent or null (optional or nullable); true when the property is unknown. */
  propertyNullable(modelId: string | undefined, name: string): boolean {
    const model = modelId ? this.types.get(modelId) : undefined;
    const prop = model?.kind === "model" ? model.properties.find((p) => p.name === name) : undefined;
    return prop ? prop.optional || prop.type.kind === "nullable" : true;
  }

  /** Whether values of `ref` are JSON objects/arrays rather than scalars (records, models, tuples, object unions). */
  isStructured(ref: TypeRef, seen = new Set<string>()): boolean {
    switch (ref.kind) {
      case "map":
        return true;
      case "nullable":
        return this.isStructured(ref.of, seen);
      case "array":
        return ref.delimiter === undefined && this.isStructured(ref.of, seen);
      case "named": {
        if (seen.has(ref.id) || this.mapped.has(ref.id) || this.generic.has(ref.id)) return false;
        const type = this.types.get(ref.id);
        if (type?.kind === "model") return true;
        if (type?.kind === "union") {
          seen.add(ref.id);
          return type.variants.some((v) => this.isStructured(v.type, seen));
        }
        return false;
      }
      case "file":
      case "literal":
      case "scalar":
      case "typeParam":
      case "unknown":
        return false;
    }
  }

  hasName(name: string): boolean {
    return this.declNames.has(name);
  }

  /** Declarations whose schema decodes: they contain a `Date`, directly or through other declarations. */
  private computeCodecs(own: TypeIR[]): void {
    if (this.options.dateType !== "date" && !this.bigMode) return;
    const refs = (t: TypeIR): TypeRef[] => {
      switch (t.kind) {
        case "model":
          return [
            ...this.chain(t).flatMap((m) => m.properties.filter((p) => !typeOverride(p.decorators)).map((p) => p.type)),
            ...this.chain(t).flatMap((m) => (m.additionalProperties ? [m.additionalProperties] : [])),
            ...Object.values(t.discriminator?.mapping ?? {}).map((id): TypeRef => ({ kind: "named", id })),
          ];
        case "union":
          return t.variants.map((v) => v.type);
        case "enum":
          return [];
      }
    };
    const entries = own.map((t) => ({ id: t.id, refs: refs(t) }));
    for (let changed = true; changed;) {
      changed = false;
      for (const entry of entries) {
        if (this.codecIds.has(entry.id) || !entry.refs.some((r) => this.refHasCodec(r))) continue;
        this.codecIds.add(entry.id);
        changed = true;
      }
    }
  }

  private refHasCodec(ref: TypeRef): boolean {
    switch (ref.kind) {
      case "scalar":
        if (typeOverride(ref.custom?.decorators)) return false;
        return (this.options.dateType === "date" && ref.name === "utcDateTime") || this.bigCodec(ref) !== undefined;
      case "array":
        return !ref.delimiter && this.refHasCodec(ref.of);
      case "map":
      case "nullable":
        return this.refHasCodec(ref.of);
      case "named":
        if (this.mapped.has(ref.id) || this.generic.has(ref.id)) return false;
        return this.codecIds.has(ref.id) || (ref.args ?? []).some((arg) => this.refHasCodec(arg));
      case "file":
      case "literal":
      case "typeParam":
      case "unknown":
        return false;
    }
  }

  private get bigMode(): boolean {
    return this.options.bigNumbers === "bigint" || this.options.bigNumbers === "string";
  }

  /** The `big-numbers` codec of a scalar reference, if any. */
  private bigCodec(ref: Extract<TypeRef, { kind: "scalar" }>): BigCodec | undefined {
    const wire = ref.wireEncoding;
    if (wire && wire.name !== "string") return undefined;
    return bigCodecOf(ref.name, this.options.bigNumbers, ref.encoding === "string" || wire?.name === "string");
  }

  /**
   * Whether a value of `ref` may itself be an exact JSON number (a big-number scalar, or a union/alias of one), so its
   * containing object or array restores the number's source text for it (see `TsTypeUse.exact`).
   */
  private refIsExact(ref: TypeRef, seen = new Set<string>()): boolean {
    switch (ref.kind) {
      case "scalar":
        return (
          !typeOverride(ref.custom?.decorators) &&
          this.bigCodec(ref) !== undefined &&
          this.bigCodec(ref) !== "bigIntString"
        );
      case "nullable":
        return this.refIsExact(ref.of, seen);
      case "named": {
        if (!this.bigMode || seen.has(ref.id) || this.mapped.has(ref.id) || this.generic.has(ref.id)) return false;
        const type = this.types.get(ref.id);
        if (type?.kind !== "union" || type.events) return false;
        seen.add(ref.id);
        return type.variants.some((v) => this.refIsExact(v.type, seen));
      }
      case "array":
      case "file":
      case "literal":
      case "map":
      case "typeParam":
      case "unknown":
        return false;
    }
  }

  typeUse(ref: TypeRef): TsTypeUse {
    switch (ref.kind) {
      case "named": {
        const generic = this.generic.get(ref.id);
        if (generic)
          return genericOf(
            generic.base,
            generic.args.map((arg) => this.typeUse(arg)),
          );
        const args = ref.args?.map((arg) => this.typeUse(arg)) ?? [];
        const mapped = this.mapped.get(ref.id);
        if (mapped) return args.length > 0 ? genericOf(mapped, args) : mapped;
        const decl = this.decls.get(ref.id);
        if (!decl) return UNKNOWN;
        const codec = this.codecIds.has(ref.id);
        if (args.length === 0 && this.refIsExact(ref)) return { ...declUse(decl.name, decl.file, codec), exact: true };
        return args.length > 0
          ? genericDeclUse(decl.name, decl.file, args, codec)
          : declUse(decl.name, decl.file, codec);
      }
      case "typeParam":
        return typeParamUse(ref.name);
      case "array":
        // A delimited array (`@encode(ArrayEncoding.pipeDelimited)` …) is one JSON string on the wire.
        if (ref.delimiter !== undefined) return simple("string", "z.string()", "Schema.String");
        return arrayOf(this.itemUse(ref.of));
      case "map":
        return recordOf(this.typeUse(ref.of));
      case "scalar": {
        const override = typeOverride(ref.custom?.decorators);
        if (override) return override;
        const wire = ref.wireEncoding;
        if (this.options.dateType === "date" && ref.name === "utcDateTime") {
          const form: DateWire = wire?.name === "rfc7231" || wire?.name === "unixTimestamp" ? wire.name : "rfc3339";
          this.datesUsed.add(DATE_CODECS[form]);
          return dateUse(this.codecsFile, form);
        }
        const big = this.bigCodec(ref);
        if (big) {
          this.bigUsed.add(big);
          return bigUse(big, this.codecsFile, ref.name.startsWith("uint"));
        }
        if (wire) {
          const encoded = wireScalarUse(ref.name, wire);
          if (encoded) return encoded;
        }
        if (this.options.formatChecks && !ref.encoding) {
          const checked = formatUse(ref.name === "string" ? ref.custom?.format : ref.name);
          if (checked) return checked;
        }
        return scalarUse(ref.name, ref.encoding);
      }
      case "literal":
        return literalUse(ref.value);
      case "nullable":
        return nullable(this.typeUse(ref.of));
      case "file":
        return FILE;
      case "unknown":
        return UNKNOWN;
    }
  }

  /**
   * The name of every declaration: `@TS.name`, else its TypeSpec name. Types still sharing a name (Cat in two
   * namespaces) take as many of their namespaces, innermost first, as tell them apart; `@TS.name` is never changed.
   */
  private nameDeclarations(own: TypeIR[]): Map<string, string> {
    const names = new Map(own.map((t) => [t.id, this.resolveName(t.decorators, typeName(t.name), t.id)]));
    const explicit = (t: TypeIR) => decoratorArg(t.decorators, "TS.name") === names.get(t.id);
    const sharing = new Map<string, TypeIR[]>();
    for (const t of own) sharing.set(names.get(t.id)!, [...(sharing.get(names.get(t.id)!) ?? []), t]);
    const taken = new Set(names.values());
    for (const types of sharing.values()) {
      const open = types.length > 1 ? types.filter((t) => !explicit(t)) : [];
      const depth = Math.max(0, ...open.map((t) => t.namespace.length));
      for (let k = 1; k <= depth; k++) {
        const qualified = open.map((t) => typeName([...t.namespace.slice(-k), t.name].join("_")));
        if (new Set(qualified).size < qualified.length || qualified.some((n) => taken.has(n))) continue;
        open.forEach((t, i) => names.set(t.id, qualified[i]));
        for (const n of qualified) taken.add(n);
        break;
      }
    }
    return names;
  }

  private shell(t: TypeIR): TsDecl {
    const name = this.names.get(t.id)!;
    const safeFile = name.replaceAll(/[/\\]+/g, "_").replaceAll("..", "_");
    const scopes = metaScopes(t.decorators);
    const meta = resolveMeta(scopes, "typescript");
    const base = {
      id: t.id,
      name,
      file: this.options.layout === "single-file" ? "types" : `models/${safeFile}`,
      namespace: t.namespace,
      ...(t.docs ? { docs: t.docs } : {}),
      ...(t.deprecated ? { deprecated: t.deprecated } : {}),
      meta: scopes,
      jsdoc: metaStrings(this.program, meta, "jsdoc", t.id),
    };
    if (t.kind === "enum" || (t.kind === "union" && !t.events && this.isStringLiteralUnion(t))) {
      const [values] = metaStrings(this.program, meta, "values", t.id);
      const validValues =
        values && IDENTIFIER.test(values) && values !== name && !RESERVED_WORDS.has(values) ? values : undefined;
      if (values && !validValues) {
        reportCoreDiagnostic(this.program, {
          code: "invalid-meta",
          format: {
            key: "values",
            where: t.id,
            expected: "an identifier different from the enum name or a reserved word",
          },
          target: NoTarget,
        });
      }
      const style = this.enumStyle(meta, t.id);
      const tuple = validValues ?? (style === "const-array" ? `${name}Values` : undefined);
      const featureMeta = resolveMeta(declarationScopes(t.decorators, t.namespaceDecorators), "typescript");
      const open = style !== "enum" && (this.options.features?.at("enum-unknown", featureMeta, t.kind) ?? false);
      return {
        ...base,
        kind: "enum",
        members: [],
        style,
        ...(tuple ? { values: tuple } : {}),
        ...(open ? { open: true } : {}),
      };
    }
    if (t.kind === "model" && !t.tuple && !(t.discriminator && Object.keys(t.discriminator.mapping).length > 0)) {
      return {
        ...base,
        kind: "interface",
        declaration: this.options.declaration ?? "interface",
        properties: [],
        extends: this.extendsOf(meta, t.id),
        ...(t.typeParameters?.length ? { typeParameters: t.typeParameters } : {}),
      };
    }
    return { ...base, kind: "alias", type: UNKNOWN };
  }

  private extendsOf(meta: MetaData, where: string): TsTypeUse[] {
    return metaObjects(this.program, meta, "supertypes", where).flatMap((entry) =>
      typeof entry.name === "string"
        ? [externalUse(entry.name, typeof entry.from === "string" ? entry.from : undefined)]
        : [],
    );
  }

  /** The enum's style: its `enumStyle` meta when valid (else invalid-meta), otherwise the option. */
  private enumStyle(meta: MetaData, where: string): EnumStyle {
    const fallback = this.options.enumStyle ?? "union-const";
    const value = meta.enumStyle;
    if (value === undefined) return fallback;
    const style = ENUM_STYLES.find((s) => s === value);
    if (style) return style;
    reportCoreDiagnostic(this.program, {
      code: "invalid-meta",
      format: { key: "enumStyle", where, expected: 'one of "union-const", "union", "enum", "const-array"' },
      target: NoTarget,
    });
    return fallback;
  }

  private isStringLiteralUnion(u: UnionIR): boolean {
    return u.variants.every((v) => v.type.kind === "literal" && typeof v.type.value === "string");
  }

  private dedupeMemberNames(members: TsEnumMember[]): TsEnumMember[] {
    const used = new Set<string>();
    return members.map((m) => {
      let name = m.name;
      if (used.has(name)) {
        let suffix = 2;
        while (used.has(`${m.name}${suffix}`)) suffix++;
        name = `${m.name}${suffix}`;
      }
      used.add(name);
      return name === m.name ? m : { ...m, name };
    });
  }

  private fillEnum(e: EnumIR): void {
    const decl = this.decls.get(e.id)!;
    if (decl.kind !== "enum") return;
    decl.members = this.dedupeMemberNames(
      e.members.map((m): TsEnumMember => ({
        name: this.resolveName(m.decorators, memberName(m.name), `${e.id}.${m.name}`),
        value: m.value,
        ...(m.docs ? { docs: m.docs } : {}),
        ...(m.deprecated ? { deprecated: m.deprecated } : {}),
        meta: metaScopes(m.decorators),
      })),
    );
  }

  private fillModel(model: ModelIR): void {
    const decl = this.decls.get(model.id)!;
    // Reported for every model kind (interfaces and the alias models @discriminator bases become), not just
    // interfaces: the meta is invalid regardless of what the model compiles to.
    if (resolveMeta(decl.meta, "typescript").readonly !== undefined) {
      reportCoreDiagnostic(this.program, {
        code: "invalid-meta",
        format: { key: "readonly", where: model.id, expected: "moved to features: #{ readonly } in 0.2.0" },
        target: NoTarget,
      });
    }
    if (decl.kind === "alias" && model.tuple) {
      decl.type = tupleOf(model.properties.map((p) => this.typeUse(p.type)));
      return;
    }
    if (decl.kind === "alias") {
      const ids = [...new Set(Object.values(model.discriminator!.mapping))];
      decl.type = unionOf(ids.map((id) => this.typeUse({ kind: "named", id })));
      return;
    }
    if (decl.kind !== "interface") return;
    const byName = new Map<string, PropertyIR>();
    for (const m of this.chain(model)) for (const p of m.properties) byName.set(p.name, p);
    const featureMeta = resolveMeta(declarationScopes(model.decorators, model.namespaceDecorators), "typescript");
    const readonly = this.options.features?.at("readonly", featureMeta, "model") ?? false;
    decl.properties = [...byName.values()].map((p) => this.property(p, readonly, model.id));
    const additional = this.chain(model)
      .toReversed()
      .find((m) => m.additionalProperties)?.additionalProperties;
    if (additional) decl.additional = this.itemUse(additional);
    for (const base of this.chain(model).slice(0, -1)) {
      if (!base.discriminator) continue;
      const value = Object.entries(base.discriminator.mapping).find(([, id]) => id === model.id)?.[0];
      if (value !== undefined) this.inject(model.id, base.discriminator.property, value);
    }
  }

  private fillUnion(u: UnionIR): void {
    const decl = this.decls.get(u.id)!;
    if (u.events && decl.kind === "alias") {
      decl.type = this.eventsUse(u);
      return;
    }
    if (decl.kind === "enum") {
      decl.members = this.dedupeMemberNames(
        u.variants.map((v) => {
          const value = v.type.kind === "literal" ? String(v.type.value) : "";
          return {
            name: memberName(v.name ?? value),
            value,
            ...(v.docs ? { docs: v.docs } : {}),
            ...(v.deprecated ? { deprecated: v.deprecated } : {}),
            meta: {},
          };
        }),
      );
      return;
    }
    if (decl.kind !== "alias") return;
    // TypeScript cannot document union members: their metadata is listed on the union.
    const documented = u.variants.filter((v) => Boolean(v.docs) || Boolean(v.deprecated));
    if (documented.length > 0) {
      decl.jsdoc = [
        ...decl.jsdoc,
        ...documented.map(
          (v) =>
            `- \`${v.name ?? `variant ${u.variants.indexOf(v) + 1}`}\`: ${[v.docs, v.deprecated ? `(deprecated: ${v.deprecated})` : ""].filter(Boolean).join(" ")}`,
        ),
      ];
    }
    const types = u.variants.map((v) => v.type);
    const literals = types.filter((t) => t.kind === "literal" && typeof t.value === "string");
    const strings = types.filter((t) => t.kind === "scalar" && t.name === "string");
    if (literals.length > 0 && literals.length + strings.length === types.length) {
      decl.type = simple(
        `${literals.map((t) => this.typeUse(t).text).join(" | ")} | (string & {})`,
        "z.string()",
        "Schema.String",
      );
      return;
    }
    const disc = u.discriminator;
    if (disc?.envelope === "object") {
      decl.type = unionOf(
        u.variants.map((v, i) =>
          objectUse([
            { key: propertyKey(disc.property), type: literalUse(v.name ?? String(i)), optional: false },
            { key: propertyKey(disc.envelopeProperty), type: this.typeUse(v.type), optional: false },
          ]),
        ),
      );
      return;
    }
    if (disc) {
      for (const v of u.variants) if (v.name && v.type.kind === "named") this.inject(v.type.id, disc.property, v.name);
    }
    decl.type = unionOf(types.map((t) => this.typeUse(t)));
  }

  /**
   * An `@events` union: `{ event: "<name>"; data: <payload> }` per event, one per line; a discriminated zod union
   * unless event names repeat (unnamed variants are all "message").
   */
  private eventsUse(u: UnionIR): TsTypeUse {
    const variants = (u.events ?? []).map((e) =>
      objectUse(
        [
          { key: "event", type: literalUse(e.name), optional: false },
          { key: "data", type: this.typeUse(e.payload), optional: false },
        ],
        false,
      ),
    );
    if (variants.length === 0) return simple("never", "z.never()", "Schema.Never");
    const union = unionOf(variants);
    const names = (u.events ?? []).map((e) => e.name);
    return {
      ...union,
      text: variants.map((v) => `\n  | ${v.text}`).join(""),
      schema:
        new Set(names).size === names.length
          ? `z.discriminatedUnion("event", [${variants.map((v) => v.schema).join(", ")}])`
          : union.schema,
    };
  }

  /** Ensure a variant interface declares the discriminator as a literal property. */
  private inject(modelId: string, property: string, value: string): void {
    const decl = this.decls.get(modelId);
    if (decl?.kind !== "interface") return;
    const existing = decl.properties.find((p) => p.wireName === property);
    if (existing) {
      existing.type = literalUse(value);
      return;
    }
    decl.properties.unshift({
      key: propertyKey(property),
      wireName: property,
      type: literalUse(value),
      optional: false,
      meta: {},
      readonly: false,
      jsdoc: [],
    });
  }

  /** The model and its base models, outermost first. */
  chainOf(model: ModelIR): ModelIR[] {
    return this.chain(model);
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

  private property(p: PropertyIR, modelReadonly: boolean, owner: string): TsProperty {
    const scopes = metaScopes(p.decorators);
    const meta = resolveMeta(scopes, "typescript");
    const where = `${owner}.${p.name}`;
    return {
      key: propertyKey(p.wireName),
      wireName: p.wireName,
      type: constrain(
        typeOverride(p.decorators) ?? this.typeUse(p.type),
        p.constraints,
        metaBoolean(this.program, meta, "notBlank", where) === true,
        (pattern) => this.invalidPattern(pattern, where),
        () => this.unsupportedBounds(where),
      ),
      optional: p.optional,
      readonly: metaBoolean(this.program, meta, "readonly", where) ?? modelReadonly,
      jsdoc: metaStrings(this.program, meta, "jsdoc", where),
      meta: scopes,
      ...(p.docs ? { docs: p.docs } : {}),
      ...(p.deprecated ? { deprecated: p.deprecated } : {}),
      ...(p.default !== undefined ? { defaultDoc: defaultJson(p.default) } : {}),
      ...this.defaultValue(p),
    };
  }

  /**
   * `features.defaults`: the default a property's schemas fill in when the key is missing. Skipped for
   * `@TS.type` overrides, decoding (date) schemas and exact numbers a JavaScript number cannot hold.
   */
  private defaultValue(p: PropertyIR): { defaultValue?: string } {
    if (!this.options.defaults || p.default === undefined || typeOverride(p.decorators)) return {};
    if (
      !plainDefault(p.default) ||
      this.refHasCodec(p.type) ||
      (p.type.kind === "scalar" && p.type.name === "utcDateTime" && this.options.dateType === "date")
    )
      return {};
    const json = JSON.stringify(p.default);
    // Primitives `as const`, so a default of an enum or literal type keeps its literal type.
    if (typeof p.default !== "object" || p.default === null) return { defaultValue: `${json} as const` };
    // Objects and arrays: TypeSpec checked the value against the type; the cast keeps literal members typed.
    if (!this.objectDefaultable(p.type)) return {};
    return { defaultValue: `${json} as ${this.typeUse(p.type).text}` };
  }

  /**
   * Whether an object/array default (collected in its logical form) is also the TypeScript value: models, records and
   * arrays of them; not unions (envelopes and discriminated hierarchies have a different wire shape).
   */
  private objectDefaultable(ref: TypeRef, seen = new Set<string>()): boolean {
    switch (ref.kind) {
      case "array":
        return ref.delimiter === undefined && this.objectDefaultable(ref.of, seen);
      case "map":
        return this.objectDefaultable(ref.of, seen);
      case "nullable":
        return this.objectDefaultable(ref.of, seen);
      case "named": {
        if (seen.has(ref.id)) return true;
        const type = this.types.get(ref.id);
        if (!type || this.mapped.has(ref.id) || this.generic.has(ref.id)) return false;
        if (type.kind === "enum") return true;
        if (type.kind === "union") return this.isStringLiteralUnion(type);
        if (type.discriminator || type.typeParameters?.length || ref.args?.length) return false;
        seen.add(ref.id);
        return this.chain(type).every(
          (m) => !m.discriminator && m.properties.every((x) => this.objectDefaultable(x.type, seen)),
        );
      }
      case "file":
      case "literal":
      case "scalar":
      case "typeParam":
      case "unknown":
        return true;
    }
  }

  /** An array item: a constrained custom scalar keeps its own constraints (`Slug[]`). */
  private itemUse(ref: TypeRef): TsTypeUse {
    const use = this.typeUse(ref);
    const custom = ref.kind === "scalar" ? ref.custom : undefined;
    if (!custom?.constraints || typeOverride(custom.decorators)) return use;
    return constrain(
      use,
      custom.constraints,
      false,
      (pattern) => this.invalidPattern(pattern, custom.id),
      () => this.unsupportedBounds(custom.id),
    );
  }

  /** Warns that a `@pattern` is not a JavaScript regular expression (so runtime schemas do not check it). */
  invalidPattern(pattern: string, where: string): void {
    if (!this.options.zod && !this.options.effect) return;
    reportDiagnostic(this.program, { code: "invalid-pattern", format: { pattern, where }, target: NoTarget });
  }

  /** Warns that `@minValue`/`@maxValue` on a decimal (always represented as a string) is not checked. */
  unsupportedBounds(where: string): void {
    if (!this.options.zod && !this.options.effect) return;
    reportDiagnostic(this.program, { code: "unsupported-bounds", format: { where }, target: NoTarget });
  }

  private checkDuplicates(): void {
    const seen = new Map<string, string>(this.options.effect ? [["Schema", "the Effect Schema import"]] : []);
    for (const decl of this.decls.values()) {
      const names = decl.kind === "enum" && decl.values ? [decl.name, decl.values] : [decl.name];
      if (this.options.effect) names.push(`${decl.name}EffectSchema`);
      for (const name of names) {
        const first = seen.get(name);
        if (first) {
          reportDiagnostic(this.program, {
            code: "duplicate-type-name",
            format: { name, first, second: decl.id },
            target: NoTarget,
          });
        } else {
          seen.set(name, decl.id);
        }
      }
    }
  }
}
