import { NoTarget, type Program } from "@typespec/compiler";
import {
  apiVersionConstants,
  constantCase,
  declarationScopes,
  resolveMeta,
  type ApiIR,
  type DocInfo,
  type ModelIR,
  type PropertyIR,
  type TypeIR,
  type TypeRef,
} from "@abhigyakrishna/tspgen-core";
import { goDocs } from "../docs.js";
import { reportDiagnostic } from "../lib.js";
import { goName, validJSONTagName, validModule, validPackage } from "../naming.js";
import { resolveGoOptions, type GoOptions } from "../options.js";
import { atLeastGo, MINIMUM_GO_VERSION, supportedGoVersion } from "../version.js";
import { unsupported } from "./diagnostics.js";
import type { GoDecl, GoEnum, GoField, GoIR, GoStruct, GoUnionTag } from "./model.js";
import { apiTypeUsage, goType, goTypeName, isEnumUnion, pointer, typeIndex } from "./type-map.js";
import { discriminatorTags, isDiscriminated, unionDeclaration } from "./unions.js";
import { usesBytesText, xmlModels } from "./xml.js";

const MODEL_RUNTIME_NAMES = [
  "ValidationError",
  "PropertyConstraints",
  "DecodeJSON",
  "EncodeJSON",
  "DecodeParameter",
  "EncodeParameter",
  "EncodeParameterValues",
  "DecodeParameterValues",
  "SplitHeaderValues",
  "ValidateValue",
  "ApplyDefaults",
  "CheckProperty",
];

/** Runtime declarations of features.optional-presence. */
const OPTIONAL_RUNTIME_NAMES = ["Optional", "OptionalOf", "OptionalNull"];
/** `omitzero` JSON tags (absent `Optional[T]` fields) need Go 1.24. */
const OPTIONAL_PRESENCE_GO_VERSION = "1.24";

type ReserveName = ((name: string, owner: string) => void) & { owner?: (name: string) => string | undefined };
type EnumSource = Extract<TypeIR, { kind: "enum" | "union" }>;

/** Whether the models package declares a type. */
function isDeclared(source: TypeIR): boolean {
  // @events unions only type SSE streams, which Go targets reject as operations.
  if (source.kind === "union" && source.events) return false;
  // Multipart body models become per-operation form structs in the HTTP packages.
  if (source.kind === "model" && source.multipart) return false;
  // A std `Record<T>` base only contributes its map: derived structs flatten it into `AdditionalProperties`.
  return !(source.kind === "model" && source.namespace.join(".") === "TypeSpec" && source.id.startsWith("Record<"));
}

/**
 * Types of different namespaces that share a Go name (after `type-names`) get the shortest namespace prefix telling
 * them apart (`PetsItem`, `ToysItem`). Other names stay; names no prefix can tell apart are reported as duplicates.
 */
function qualifyTypeNames(api: ApiIR, options: GoOptions): GoOptions {
  const declared = [...api.types.filter(isDeclared), ...(options.scalarStyle === "alias" ? api.customScalars : [])];
  const groups = new Map<string, typeof declared>();
  for (const type of declared) {
    const name = goTypeName(type, options);
    groups.set(name, [...(groups.get(name) ?? []), type]);
  }
  const taken = new Set(groups.keys());
  const typeNames = { ...options.typeNames };
  for (const [name, group] of [...groups].toSorted(([first], [second]) => (first < second ? -1 : 1))) {
    const movable = group.filter((type) => !Object.hasOwn(options.typeNames, type.id) && type.namespace.length > 0);
    if (group.length < 2 || !movable.length) continue;
    const depth = Math.max(...movable.map((type) => type.namespace.length));
    for (let length = 1; length <= depth; length++) {
      const names = movable.map((type) => `${goName(type.namespace.slice(-length).join(" "), options.naming)}${name}`);
      if (new Set(names).size < names.length || names.some((item) => taken.has(item))) continue;
      movable.forEach((type, index) => {
        typeNames[type.id] = names[index]!;
      });
      for (const item of names) taken.add(item);
      break;
    }
  }
  return { ...options, typeNames };
}

function declarationNames(program: Program): ReserveName {
  const owners = new Map(MODEL_RUNTIME_NAMES.map((name) => [name, "generated models runtime"]));
  const reserve: ReserveName = (name, owner) => {
    const first = owners.get(name);
    if (first) {
      reportDiagnostic(program, { code: "duplicate-name", format: { name, first, second: owner }, target: NoTarget });
      return;
    }
    owners.set(name, owner);
  };
  reserve.owner = (name) => owners.get(name);
  return reserve;
}

function modelAncestors(model: ModelIR, types: Map<string, TypeIR>): ModelIR[] {
  const ancestors: ModelIR[] = [];
  const visited = new Set<string>();
  let current: ModelIR | undefined = model;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    ancestors.unshift(current);
    const base: TypeIR | undefined = current.baseId ? types.get(current.baseId) : undefined;
    current = base?.kind === "model" ? base : undefined;
  }
  return ancestors;
}

/** The `AdditionalProperties` map for the nearest model in the chain that has additional properties. */
function additionalField(model: ModelIR, api: ApiIR, program: Program, options: GoOptions): GoStruct["additional"] {
  const source = modelAncestors(model, typeIndex(api))
    .toReversed()
    .find((item) => item.additionalProperties);
  if (!source?.additionalProperties) return undefined;
  const ref: TypeRef = { kind: "map", of: source.additionalProperties };
  return { type: goType(ref, api, "", program, `${model.id} additional properties`, options), ref };
}

function modelField(
  property: PropertyIR,
  api: ApiIR,
  program: Program,
  owner: string,
  options: GoOptions,
  xml: boolean,
): GoField {
  const id = `${owner}.${property.name}`;
  if (!validJSONTagName(property.wireName)) {
    unsupported(program, id, `encoding/json cannot use ${JSON.stringify(property.wireName)} as a struct tag name`);
  }
  if (property.optional && property.type.kind === "nullable" && options.optionalPresence) {
    const inner = goType(property.type.of, api, "", program, id, options);
    return {
      ...modelFieldInfo(property, options, xml),
      type: { text: `Optional[${inner.text}]`, pointer: false, imports: inner.imports ?? [] },
      presence: true,
    };
  }
  const resolvedType = goType(property.type, api, "", program, id, options);
  const preservesAbsence = property.optional && options.optionalFields === "pointers";
  return {
    ...modelFieldInfo(property, options, xml),
    type: preservesAbsence ? pointer(resolvedType) : resolvedType,
  };
}

/** `{ docs }` with deprecation folded in (see `goDocs`), or nothing. */
function withDocs(info: DocInfo): { docs?: string } {
  const docs = goDocs(info);
  return docs ? { docs } : {};
}

function modelFieldInfo(property: PropertyIR, options: GoOptions, xml: boolean): Omit<GoField, "type"> {
  return {
    ...(xml && property.xml ? { xml: property.xml } : {}),
    name: goName(property.name, options.naming),
    wireName: property.wireName,
    optional: property.optional,
    ref: property.type,
    ...(property.constraints ? { constraints: property.constraints } : {}),
    ...(property.default !== undefined ? { default: property.default } : {}),
    ...withDocs(property),
  };
}

function modelFields(
  model: ModelIR,
  api: ApiIR,
  program: Program,
  options: GoOptions,
  validation: boolean,
  tags: GoUnionTag[],
  additional: boolean,
  xml: boolean,
): GoField[] {
  const properties = new Map<string, PropertyIR>();
  for (const ancestor of modelAncestors(model, typeIndex(api))) {
    for (const property of ancestor.properties) properties.set(property.name, property);
  }
  // Discriminators are written by the tagged codec, not stored.
  const fields = [...properties.values()]
    .filter((property) => !tags.some((tag) => tag.name === property.name || tag.property === property.wireName))
    .map((property) => modelField(property, api, program, model.id, options, xml));
  const owners = new Map<string, string>();
  if (validation) owners.set("Validate", `${model.id} validation method`);
  if (tags.length || additional)
    for (const method of ["MarshalJSON", "UnmarshalJSON"]) owners.set(method, `${model.id} JSON codec`);
  if (additional) owners.set("AdditionalProperties", `${model.id} additional properties`);
  for (const field of fields) {
    const first = owners.get(field.name);
    const owner = `${model.id}.${field.wireName}`;
    if (first) {
      reportDiagnostic(program, {
        code: "duplicate-name",
        format: { name: field.name, first, second: owner },
        target: NoTarget,
      });
    } else {
      owners.set(field.name, owner);
    }
  }
  return fields;
}

function modelDeclaration(
  model: ModelIR,
  api: ApiIR,
  program: Program,
  options: GoOptions,
  reserve: ReserveName,
  tags: GoUnionTag[],
  xml: boolean,
): GoStruct {
  const name = goTypeName(model, options);
  const meta = resolveMeta(declarationScopes(model.decorators, model.namespaceDecorators), "go");
  const validation = options.features?.at("validation", meta, "model") ?? options.validation;
  const validator = options.features?.at("validator", meta, "model") ?? options.validator;
  const tuple = model.tuple === true;
  // Tuple items have no defaults, so tuples get no `New<Name>` constructor (it could clash with union constructors).
  const defaults = !tuple && (options.features?.at("defaults", meta, "model") ?? options.defaults);
  const additional = additionalField(model, api, program, options);
  const fields = modelFields(model, api, program, options, validation, tags, additional !== undefined, xml);
  // Tuple items have no property decorators: a constrained custom scalar item carries its own constraints.
  if (tuple) {
    for (const field of fields) {
      const ref = field.ref.kind === "nullable" ? field.ref.of : field.ref;
      if (!field.constraints && ref.kind === "scalar" && ref.custom?.constraints)
        field.constraints = ref.custom.constraints;
    }
  }
  return {
    kind: "struct",
    id: model.id,
    name,
    namespace: model.namespace.join("."),
    fields,
    tags,
    ...(additional ? { additional } : {}),
    typeParameters: model.typeParameters?.map((parameter) => goName(parameter, options.naming)) ?? [],
    tuple,
    validation,
    validator,
    defaults,
    ...withDocs(model),
  };
}

function enumMembers(source: EnumSource, options: GoOptions): GoEnum["members"] {
  if (source.kind === "enum") {
    return source.members.map((member) => ({
      name: goName(member.name, options.naming),
      value: member.value,
      ...withDocs(member),
    }));
  }
  return source.variants
    .filter((variant) => variant.type.kind === "literal")
    .map((variant, index) => ({
      name: goName(variant.name ?? String(index), options.naming),
      value: (variant.type as Extract<TypeRef, { kind: "literal" }>).value as string | number,
      ...withDocs(variant),
    }));
}

function enumBase(members: GoEnum["members"]): GoEnum["base"] {
  if (typeof members[0]?.value === "string") return "string";
  return members.every((member) => Number.isInteger(member.value)) ? "int64" : "float64";
}

function enumDeclaration(source: EnumSource, program: Program, options: GoOptions, reserve: ReserveName): GoEnum {
  const name = goTypeName(source, options);
  const members = enumMembers(source, options);
  for (const member of members) {
    if (options.naming["enum-members"] === "UPPER_SNAKE") member.name = constantCase(member.name);
    reserve(`${name}${member.name}`, `${source.id}.${member.name}`);
  }
  if (!members.length) unsupported(program, source.id, "empty enums are not supported");
  // Mixed members keep their text in a string type; the codec writes numeric members as JSON numbers.
  const mixed = members.some((member) => typeof member.value !== typeof members[0]?.value);
  if (mixed) {
    const kinds = new Map<string, string>();
    for (const member of members) {
      const text = String(member.value);
      const kind = typeof member.value;
      if (kinds.has(text) && kinds.get(text) !== kind) {
        unsupported(program, source.id, `mixed enum values ${JSON.stringify(text)} and ${text} share the same text`);
      }
      kinds.set(text, kind);
    }
  }
  const base = mixed ? "string" : enumBase(members);
  const meta = resolveMeta(declarationScopes(source.decorators, source.namespaceDecorators), "go");
  const open = source.kind === "union" && source.variants.some((variant) => variant.type.kind === "scalar");
  const unknown =
    !open && base === "string" && (options.features?.at("enum-unknown", meta, source.kind) ?? options.enumUnknown);
  if (unknown) reserve(`${name}UNKNOWN`, `${source.id} unknown sentinel`);
  return {
    kind: "enum",
    id: source.id,
    name,
    namespace: source.namespace.join("."),
    base,
    members,
    open,
    unknown,
    mixed,
    ...withDocs(source),
  };
}

function scalarAliases(api: ApiIR, program: Program, options: GoOptions, reserve: ReserveName): GoDecl[] {
  if (options.scalarStyle !== "alias") return [];
  return api.customScalars.map((scalar) => {
    const name = goTypeName(scalar, options);
    reserve(name, scalar.id);
    const ref: TypeRef = {
      kind: "scalar",
      name: scalar.root,
      ...(scalar.encoding ? { encoding: scalar.encoding } : {}),
      ...(scalar.wireEncoding ? { wireEncoding: scalar.wireEncoding } : {}),
    };
    const type = goType(ref, api, "", program, scalar.id, options);
    return {
      kind: "alias",
      id: scalar.id,
      name,
      namespace: scalar.namespace.join("."),
      type,
      ...withDocs(scalar),
    };
  });
}

function validateModelsConfiguration(program: Program, packageName: string, module: string, options: GoOptions): void {
  if (!validPackage(packageName)) {
    reportDiagnostic(program, { code: "invalid-package", format: { name: packageName }, target: NoTarget });
  }
  if (!validModule(module)) {
    reportDiagnostic(program, { code: "invalid-module", format: { name: module }, target: NoTarget });
  }
  if (!supportedGoVersion(options.goVersion, MINIMUM_GO_VERSION)) {
    unsupported(program, "go-version", `Go ${MINIMUM_GO_VERSION} or newer is required`);
  }
  if (options.optionalPresence && !atLeastGo(options.goVersion, OPTIONAL_PRESENCE_GO_VERSION)) {
    unsupported(
      program,
      "features.optional-presence",
      `Optional[T] fields need encoding/json omitzero: set go-version to ${OPTIONAL_PRESENCE_GO_VERSION} or newer`,
    );
  }
}

export function transformToGo(
  program: Program,
  api: ApiIR,
  packageName: string,
  module: string,
  configured: GoOptions = resolveGoOptions({}),
): GoIR {
  const options = qualifyTypeNames(api, configured);
  validateModelsConfiguration(program, packageName, module, options);
  const reserve = declarationNames(program);
  const usage = apiTypeUsage(api, options);
  const scalars = usage.stringScalars;
  for (const scalar of scalars) reserve(scalar.name, "generated models runtime");
  const wires = usage.wireTypes;
  for (const name of wires) reserve(name, "generated models runtime");
  if (options.optionalPresence) for (const name of OPTIONAL_RUNTIME_NAMES) reserve(name, "generated models runtime");
  if (options.features?.values["api-version"] !== false) {
    for (const version of apiVersionConstants(api)) reserve(version.name, "generated API version constant");
  }
  const declarations: GoDecl[] = [];
  const xml = xmlModels(api);
  if (xml.size) for (const name of ["EncodeXML", "DecodeXML"]) reserve(name, "generated models runtime");
  const tags = discriminatorTags(api, program);
  for (const source of api.types) {
    if (!isDeclared(source)) continue;
    reserve(goTypeName(source, options), source.id);
    if (source.kind === "model" && isDiscriminated(source)) {
      declarations.push(unionDeclaration(source, api, program, options, reserve));
    } else if (source.kind === "model") {
      declarations.push(
        modelDeclaration(source, api, program, options, reserve, tags.get(source.id) ?? [], xml.has(source.id)),
      );
    } else if (source.kind === "enum" || isEnumUnion(source)) {
      declarations.push(enumDeclaration(source, program, options, reserve));
    } else {
      declarations.push(unionDeclaration(source, api, program, options, reserve));
    }
  }
  // Model constructors come last: an anonymous variant model (`UObj` of union `U`'s `obj`) shares its name with the
  // union's variant constructor (`NewUObj`), which keeps it; the model is then built with `&UObj{}` and ApplyDefaults.
  for (const decl of declarations) {
    if (decl.kind !== "struct" || !decl.defaults) continue;
    const constructor = `New${decl.name}`;
    if (reserve.owner?.(constructor)?.endsWith(" constructor") && decl.id.startsWith("$anon"))
      decl.hasConstructor = false;
    else reserve(constructor, `${decl.id} constructor`);
  }
  declarations.push(...scalarAliases(api, program, options, reserve));
  return {
    api,
    packageName,
    module,
    declarations,
    options,
    stringScalars: scalars,
    libraries: usage.libraryImports,
    wireTypes: wires,
    xml: xml.size > 0,
    bytesText: usesBytesText(api),
  };
}
