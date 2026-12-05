import { NoTarget, type Program } from "@typespec/compiler";
import {
  declarationScopes,
  resolveMeta,
  type ApiIR,
  type DecoratorData,
  type EnumIR,
  type FeatureNodeKind,
  type ModelIR,
  type PropertyIR,
  type ResolvedFeatures,
  type TypeRef,
  type UnionIR,
} from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic, type ExtraPolicy, type PyLibraries } from "../lib.js";
import { className, identifier, memberName, NameScope, pascal, pyLiteral, pyString, snake } from "../naming.js";
import type { PyAlias, PyClass, PyEnum, PyField, PyTypeVar } from "./model.js";
import { TypeMapper, type TypeNames } from "./types.js";

/** Attributes of pydantic's BaseModel a field must not shadow. */
const RESERVED_FIELDS = new Set([
  "model_config",
  "model_fields",
  "model_computed_fields",
  "model_extra",
  "model_fields_set",
  "model_construct",
  "model_copy",
  "model_dump",
  "model_dump_json",
  "model_json_schema",
  "model_parametrized_name",
  "model_post_init",
  "model_rebuild",
  "model_validate",
  "model_validate_json",
  "model_validate_strings",
  "dict",
  "json",
  "copy",
  "parse_obj",
  "parse_raw",
  "parse_file",
  "from_orm",
  "construct",
  "schema",
  "schema_json",
  "validate",
  "update_forward_refs",
  "fields",
  "self",
  "str",
  "int",
  "float",
  "bool",
  "bytes",
  "list",
  "tuple",
  "object",
]);

export function fieldName(name: string): string {
  return identifier(snake(name), RESERVED_FIELDS);
}

export interface DeclarationsOptions {
  extra: ExtraPolicy;
  docs: boolean;
  features?: ResolvedFeatures;
  libraries?: PyLibraries;
}

export interface Declarations {
  typeVars: PyTypeVar[];
  enums: PyEnum[];
  classes: PyClass[];
  aliases: PyAlias[];
  mapper: TypeMapper;
  builder: DeclarationBuilder;
}

/** Builds the models module: enums, classes (bases first), then unions as aliases. */
export class DeclarationBuilder implements TypeNames {
  private readonly names = new Map<string, string>();
  private readonly owners = new Map<string, string>();
  private readonly polymorphic = new Map<string, string>();
  private readonly typeVars = new Map<string, string>();
  private readonly models = new Map<string, ModelIR>();
  private readonly reported = new Set<string>();
  readonly mapper = new TypeMapper(this);

  constructor(
    private readonly program: Program,
    private readonly api: ApiIR,
    private readonly options: DeclarationsOptions,
  ) {}

  private readonly types = new Map<string, ModelIR | EnumIR | UnionIR>();

  /** Whether a value of `ref` travels as plain text in a parameter (scalars, enums, literals and their unions). */
  textual(ref: TypeRef): boolean {
    switch (ref.kind) {
      case "scalar":
      case "literal":
        return true;
      case "nullable":
        return this.textual(ref.of);
      case "named": {
        const type = this.types.get(ref.id);
        if (!type) return false;
        if (type.kind === "enum") return true;
        if (type.kind === "union") return !type.discriminator && type.variants.every((v) => this.textual(v.type));
        return false;
      }
      case "array":
      case "file":
      case "map":
      case "typeParam":
      case "unknown":
        return false;
    }
  }

  /** Claims a generated class name (forms), reporting clashes. */
  claimName(name: string, id: string): string {
    return this.claim(name, id);
  }

  /** Class name of a TypeSpec type not generated as a model (multipart bodies), from its declared name. */
  declaredName(id: string): string | undefined {
    const type = this.types.get(id);
    return type?.name && !this.names.has(id) ? className(type.name) : undefined;
  }

  /** Whether `name` is already a declaration name. */
  taken(name: string): boolean {
    return this.owners.has(name);
  }

  get libraries(): PyLibraries | undefined {
    return this.options.libraries;
  }

  reference(id: string): string | undefined {
    return this.polymorphic.get(id) ?? this.names.get(id);
  }

  typeVar(name: string): string {
    return this.typeVars.get(name) ?? name;
  }

  unsupported(id: string, reason: string): void {
    const key = `${id}:${reason}`;
    if (this.reported.has(key)) return;
    this.reported.add(key);
    reportDiagnostic(this.program, { code: "unsupported-type", format: { id, reason }, target: NoTarget });
  }

  private claim(name: string, id: string): string {
    const first = this.owners.get(name);
    if (first !== undefined && first !== id) {
      reportDiagnostic(this.program, { code: "duplicate-name", format: { name, first, second: id }, target: NoTarget });
    }
    this.owners.set(name, id);
    return name;
  }

  private docs(text: string | undefined, enabled = this.options.docs): { docs?: string } {
    return enabled && text ? { docs: text } : {};
  }

  /** A feature's value for one declaration, honouring `@meta` overrides. */
  feature(
    key: string,
    decl: { decorators: DecoratorData; namespaceDecorators?: DecoratorData[] },
    kind: FeatureNodeKind,
  ): boolean {
    const features = this.options.features;
    if (!features) return key === "docs" ? this.options.docs : false;
    return features.at(key, resolveMeta(declarationScopes(decl.decorators, decl.namespaceDecorators), "python"), kind);
  }

  build(): Declarations {
    const types = this.api.types.filter(
      (t) =>
        !(t.kind === "model" && t.multipart) && !(t.kind === "union" && (Boolean(t.events) || Boolean(t.jsonLines))),
    );
    for (const type of this.api.types) this.types.set(type.id, type);
    const qualified = qualifiedNames(types);
    for (const type of types) {
      this.names.set(type.id, this.claim(qualified.get(type.id) ?? className(type.name), type.id));
      if (type.kind === "model") this.models.set(type.id, type);
    }
    for (const model of this.models.values()) {
      const variants = Object.values(model.discriminator?.mapping ?? {}).filter((id) => this.models.has(id));
      if (variants.length)
        this.polymorphic.set(model.id, this.claim(`Any${this.names.get(model.id)}`, `${model.id} (variants)`));
    }
    const params = [...new Set([...this.models.values()].flatMap((m) => m.typeParameters ?? []))];
    const typeVars: PyTypeVar[] = params.map((param) => {
      let name = className(param);
      while (this.owners.has(name)) name = `${name}_`;
      this.typeVars.set(param, name);
      return { name, param };
    });

    const enums = types.filter((t): t is EnumIR => t.kind === "enum").map((e) => this.enumDecl(e));
    const classes = [...this.models.values()].filter((m) => !m.tuple).map((m) => this.classDecl(m));
    const unions = types.filter((t): t is UnionIR => t.kind === "union");
    const aliases: PyAlias[] = [];
    for (const model of this.models.values()) {
      const alias = this.polymorphicAlias(model);
      if (alias) aliases.push(alias);
    }
    for (const union of unions) aliases.push(this.unionAlias(union, classes));
    for (const model of this.models.values()) {
      if (!model.tuple) continue;
      const docs = this.feature("docs", model, "model");
      aliases.push({
        id: model.id,
        name: this.names.get(model.id)!,
        ...this.docs(model.docs, docs),
        value: `tuple[${model.properties.map((p) => this.mapper.text(p.type, "", p.constraints)).join(", ") || "()"}]`,
      });
    }
    return {
      typeVars,
      enums,
      classes: orderClasses(classes),
      aliases: orderAliases(lazyAliases(aliases)),
      mapper: this.mapper,
      builder: this,
    };
  }

  private enumDecl(e: EnumIR): PyEnum {
    const values = e.members.map((m) => m.value);
    const base = values.every((v) => typeof v === "string")
      ? "str"
      : values.every((v) => typeof v === "number" && Number.isInteger(v))
        ? "int"
        : values.every((v) => typeof v === "number")
          ? "float"
          : "";
    const scope = new NameScope(["_missing_", "_generate_next_value_"]);
    const docs = this.feature("docs", e, "enum");
    return {
      id: e.id,
      name: this.names.get(e.id)!,
      ...this.docs(e.docs, docs),
      ...(this.feature("enum-unknown", e, "enum") ? { unknown: true } : {}),
      base,
      members: e.members.map((m) => ({
        name: scope.claim(memberName(m.name)),
        value: typeof m.value === "number" && m.numericText ? m.numericText : pyLiteral(m.value),
        ...this.docs(m.docs, docs),
      })),
    };
  }

  /** Field of a model property; `literalDefault` gives a lone literal type a default (discriminator values). */
  private field(p: PropertyIR, name: string, literalDefault: boolean, docs = this.options.docs): PyField {
    const nullable = this.mapper.nullable(p.type);
    let annotation = this.mapper.text(p.type, "", p.constraints);
    if (p.optional && !nullable) annotation = `${annotation} | None`;
    const kwargs: string[] = [];
    let shorthand: string | undefined;
    if (p.default !== undefined) {
      const value = pyLiteral(this.wireDefault(p.type, p.default));
      if (Array.isArray(p.default) || (typeof p.default === "object" && p.default !== null && !("text" in p.default))) {
        kwargs.push(`default_factory=lambda: ${value}`);
      } else {
        kwargs.push(`default=${value}`);
      }
      kwargs.push("validate_default=True");
    } else if (p.optional) {
      kwargs.push("default=None");
      shorthand = "None";
    } else if (literalDefault && p.type.kind === "literal" && p.type.value !== null) {
      kwargs.push(`default=${pyLiteral(p.type.value)}`);
      shorthand = pyLiteral(p.type.value);
    }
    if (p.wireName !== name) kwargs.push(`alias=${pyString(p.wireName)}`);
    if (docs && p.docs) kwargs.push(`description=${pyString(p.docs)}`);
    if (p.deprecated !== undefined && docs) kwargs.push(`deprecated=${pyString(p.deprecated || "deprecated")}`);
    const assign =
      kwargs.length === 0
        ? ""
        : shorthand !== undefined && kwargs.length === 1
          ? ` = ${shorthand}`
          : ` = _p.Field(${kwargs.join(", ")})`;
    return {
      name,
      wireName: p.wireName,
      annotation,
      assign,
      ...this.docs(p.docs, docs),
      optional: p.optional,
      nullable,
    };
  }

  /**
   * A default in its wire shape: TypeSpec writes an enveloped (`@discriminated` object envelope) union's default as
   * the variant's value, so it is wrapped in the envelope of the first model variant declaring all its keys.
   */
  private wireDefault(ref: TypeRef, value: unknown): unknown {
    const inner = ref.kind === "nullable" ? ref.of : ref;
    if (inner.kind !== "named" || typeof value !== "object" || value === null || Array.isArray(value)) return value;
    const union = this.types.get(inner.id);
    if (union?.kind !== "union" || union.discriminator?.envelope !== "object") return value;
    const keys = Object.keys(value);
    const variant = union.variants.find((v) => {
      const model = v.type.kind === "named" ? this.types.get(v.type.id) : undefined;
      return model?.kind === "model" && keys.every((k) => model.properties.some((p) => p.wireName === k));
    });
    if (!variant?.name) return value;
    return { [union.discriminator.property]: variant.name, [union.discriminator.envelopeProperty || "value"]: value };
  }

  private classDecl(m: ModelIR): PyClass {
    const name = this.names.get(m.id)!;
    const docs = this.feature("docs", m, "model");
    const base = m.baseId ? this.models.get(m.baseId) : undefined;
    const bases = [base ? this.names.get(base.id)! : "_rt.Model"];
    const vars = (m.typeParameters ?? []).map((p) => this.typeVar(p));
    if (vars.length) bases.push(`_t.Generic[${vars.join(", ")}]`);
    const discriminator = base?.discriminator?.property;
    const lineage: ModelIR[] = [];
    for (
      let at: ModelIR | undefined = m;
      at && !lineage.includes(at);
      at = at.baseId ? this.models.get(at.baseId) : undefined
    )
      lineage.push(at);
    const exact = m.properties.filter((p) => fieldName(p.name) === p.wireName);
    const scope = new NameScope(
      lineage.flatMap((x) => x.properties.map((p) => p.wireName)).filter((w) => !exact.some((p) => p.wireName === w)),
    );
    const names = new Map(exact.map((p) => [p, scope.claim(p.wireName)]));
    for (const p of m.properties) if (!names.has(p)) names.set(p, scope.claim(fieldName(p.name)));
    const fields = m.properties.map((p) =>
      this.field(p, names.get(p)!, p.name === discriminator || p.wireName === discriminator, docs),
    );
    const config: string[] = [];
    let extra: string | undefined;
    if (m.additionalProperties) {
      config.push('extra="allow"');
      extra = this.mapper.text(m.additionalProperties);
    } else if (!base && this.options.extra !== "ignore") {
      config.push(`extra=${pyString(this.options.extra)}`);
    }
    return {
      id: m.id,
      name,
      ...this.docs(m.docs, docs),
      ...(m.deprecated !== undefined && docs ? { deprecated: m.deprecated } : {}),
      bases,
      fields,
      config,
      ...(extra ? { extra } : {}),
    };
  }

  private polymorphicAlias(model: ModelIR): PyAlias | undefined {
    const alias = this.polymorphic.get(model.id);
    if (!alias) return undefined;
    const property = model.discriminator!.property;
    const variants = Object.values(model.discriminator!.mapping).filter((id) => this.models.has(id));
    const tagged = variants.every((id) => {
      const own = this.models.get(id)!.properties.find((p) => p.name === property || p.wireName === property);
      return own?.type.kind === "literal";
    });
    const prop = model.properties.find((p) => p.name === property || p.wireName === property);
    const names = variants.map((id) => this.reference(id)!);
    return {
      id: `${model.id} (variants)`,
      name: alias,
      ...this.docs(`Any ${this.names.get(model.id)} variant, chosen by its \`${property}\` property.`),
      value: unionText(names, tagged && prop ? fieldName(prop.name) : undefined),
    };
  }

  private unionAlias(u: UnionIR, classes: PyClass[]): PyAlias {
    const name = this.names.get(u.id)!;
    const d = u.discriminator;
    if (!d) {
      const members = [...new Set(u.variants.map((v) => this.mapper.text(v.type)))];
      const value =
        members.length === 1
          ? members[0]
          : members.includes("None")
            ? `${unionText(members.filter((m) => m !== "None"))} | None`
            : unionText(members);
      return { id: u.id, name, ...this.docs(u.docs), value };
    }
    // Discriminated unions: one wrapper class per variant carries the discriminator (and, enveloped, the value).
    const wrappers: string[] = [];
    const key = fieldName(d.property);
    for (const variant of u.variants) {
      const tag = variant.name ?? "";
      const wrapper = this.claim(className(`${className(u.name) === name ? u.name : name} ${tag}`), `${u.id}.${tag}`);
      const tagField: PyField = {
        name: key,
        wireName: d.property,
        annotation: `_t.Literal[${pyString(tag)}]`,
        assign:
          key === d.property
            ? ` = ${pyString(tag)}`
            : ` = _p.Field(default=${pyString(tag)}, alias=${pyString(d.property)})`,
        optional: false,
        nullable: false,
      };
      const ref = variant.type;
      const model = ref.kind === "named" ? this.models.get(ref.id) : undefined;
      if (d.envelope === "object" || !model) {
        const valueKey = fieldName(d.envelopeProperty || "value");
        const valueField: PyField = {
          name: valueKey === key ? `${valueKey}_` : valueKey,
          wireName: d.envelopeProperty || "value",
          annotation: this.mapper.text(ref),
          assign:
            valueKey === (d.envelopeProperty || "value") && valueKey !== key
              ? ""
              : ` = _p.Field(alias=${pyString(d.envelopeProperty || "value")})`,
          optional: false,
          nullable: false,
        };
        classes.push({
          id: `${u.id}.${tag}`,
          name: wrapper,
          bases: ["_rt.Model"],
          fields: [tagField, valueField],
          config: [],
        });
      } else {
        classes.push({
          id: `${u.id}.${tag}`,
          name: wrapper,
          bases: [this.names.get(model.id)!],
          fields: [tagField],
          config: [],
          ...this.docs(variant.docs),
        });
      }
      wrappers.push(wrapper);
    }
    return { id: u.id, name, ...this.docs(u.docs), value: unionText(wrappers, key) };
  }
}

/**
 * Names of types whose class name is another's too, by type id: prefixed with as many of their closest namespaces as
 * tell them apart. Types no namespace tells apart are left out (`duplicate-name` reports them).
 */
function qualifiedNames(types: { id: string; name: string }[]): Map<string, string> {
  const groups = new Map<string, { id: string; name: string }[]>();
  for (const type of types) {
    const name = className(type.name);
    groups.set(name, [...(groups.get(name) ?? []), type]);
  }
  const used = new Set(groups.keys());
  const out = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const namespaces = group.map((t) => t.id.replace(/<.*$/, "").split(".").slice(0, -1));
    for (let depth = 1; depth <= Math.max(...namespaces.map((n) => n.length)); depth++) {
      const names = group.map((t, i) =>
        className([...namespaces[i].slice(-depth), t.name].map((part) => pascal(part)).join("")),
      );
      // A type of the global namespace keeps its own name.
      const free = names.every((name, i) => namespaces[i].length === 0 || !used.has(name));
      if (!free || new Set(names).size < names.length) continue;
      names.forEach((name, i) => {
        used.add(name);
        out.set(group[i].id, name);
      });
      break;
    }
  }
  return out;
}

/** `_t.Union[...]`; with a discriminator field, an Annotated tagged union. */
function unionText(members: string[], discriminator?: string): string {
  if (members.length === 0) return "_t.Any";
  if (members.length === 1) return members[0];
  const union = `_t.Union[${members.join(", ")}]`;
  return discriminator ? `_t.Annotated[${union}, _p.Discriminator(${pyString(discriminator)})]` : union;
}

/** Topological order: a class after the classes its bases name. */
function orderClasses(classes: PyClass[]): PyClass[] {
  const byName = new Map(classes.map((c) => [c.name, c]));
  const done = new Set<string>();
  const out: PyClass[] = [];
  const visit = (c: PyClass, stack: Set<string>) => {
    if (done.has(c.name) || stack.has(c.name)) return;
    stack.add(c.name);
    for (const base of c.bases) {
      for (const [, ref] of base.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g)) {
        const dep = byName.get(ref);
        if (dep && dep !== c) visit(dep, stack);
      }
    }
    done.add(c.name);
    out.push(c);
  };
  for (const c of classes) visit(c, new Set());
  return out;
}

const TOKENS = /"(?:[^"\\]|\\.)*"|(?<![\w.])[A-Za-z_][A-Za-z0-9_]*\b/g;

function aliasRefs(value: string, byName: Map<string, PyAlias>): string[] {
  return [...value.matchAll(TOKENS)].map((m) => m[0]).filter((t) => byName.has(t));
}

/** Aliases in a reference cycle become lazy `TypeAliasType`s naming the aliases of their cycle as forward references. */
function lazyAliases(aliases: PyAlias[]): PyAlias[] {
  const byName = new Map(aliases.map((a) => [a.name, a]));
  const reach = (from: string): Set<string> => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
      for (const ref of aliasRefs(byName.get(stack.pop()!)!.value, byName)) {
        if (!seen.has(ref)) {
          seen.add(ref);
          stack.push(ref);
        }
      }
    }
    return seen;
  };
  const reachable = new Map(aliases.map((a) => [a.name, reach(a.name)]));
  return aliases.map((a) => {
    const mine = reachable.get(a.name)!;
    if (!mine.has(a.name)) return a;
    const cycle = new Set([...mine].filter((n) => reachable.get(n)!.has(a.name)));
    const value = a.value.replaceAll(TOKENS, (t) => (cycle.has(t) ? pyString(t) : t));
    return { ...a, value: `_te.TypeAliasType(${pyString(a.name)}, ${value})` };
  });
}

/** Aliases evaluate eagerly: one after the aliases it names. */
function orderAliases(aliases: PyAlias[]): PyAlias[] {
  const byName = new Map(aliases.map((a) => [a.name, a]));
  const done = new Set<string>();
  const out: PyAlias[] = [];
  const visit = (a: PyAlias, stack: Set<string>) => {
    if (done.has(a.name) || stack.has(a.name)) return;
    stack.add(a.name);
    for (const ref of aliasRefs(a.value, byName)) {
      const dep = byName.get(ref);
      if (dep && dep !== a) visit(dep, stack);
    }
    done.add(a.name);
    out.push(a);
  };
  for (const a of aliases) visit(a, new Set());
  return out;
}

export type { TypeRef };
