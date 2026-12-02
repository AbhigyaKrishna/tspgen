import { apiVersionConstants, type ApiIR, type ResolvedFeatures } from "@abhigyakrishna/tspgen-core";
import { NoTarget, type Program } from "@typespec/compiler";
import { reportDiagnostic, type EnumMemberNaming } from "../lib.js";
import { DeclarationBuilder } from "./declarations.js";
import type { KotlinIR, KtDecl, KtService, KtTypeUse, ScalarStyle } from "./model.js";
import { SERIALIZED_CLASSES, serializedIn, type DateTimeMapping, type DecimalMapping, type UuidMapping } from "./type-map.js";
import { ApiBuilder } from "./operations.js";

export * from "./model.js";
export { mappedPackage } from "./packages.js";

export interface KotlinTransformOptions {
  package: string;
  enumMemberNaming: EnumMemberNaming;
  /** TypeSpec namespace → Kotlin package (longest prefix wins). */
  packages?: Record<string, string>;
  errors?: "typed" | "thrown";
  validation?: boolean;
  dateTime?: DateTimeMapping;
  decimal?: DecimalMapping;
  /** String scalars with @format("uuid"): String (default), java.util.UUID or kotlin.uuid.Uuid. */
  uuid?: UuidMapping;
  unionVariants?: "nested" | "top-level";
  /** Generate the API version constants (default true). */
  apiVersion?: boolean;
  /** Resolved language features (declaration-level overrides). */
  features?: ResolvedFeatures<string>;
  scalarStyle?: ScalarStyle;
}

export function resolveKotlinOptions(
  options: Record<string, unknown>,
  features?: ResolvedFeatures<string>,
): KotlinTransformOptions {
  const naming = options.naming as { "enum-members"?: EnumMemberNaming } | undefined;
  return {
    package: typeof options.package === "string" ? options.package : "generated",
    enumMemberNaming: naming?.["enum-members"] ?? "UPPER_SNAKE",
    packages: Object.fromEntries(
      ((options.packages as { namespace: string; package: string }[] | undefined) ?? []).map((m) => [m.namespace, m.package]),
    ),
    errors: options.errors === "thrown" ? "thrown" : "typed",
    validation: features?.values.validation !== false,
    dateTime: options["date-time"] === "kotlin.time" ? "kotlin.time" : "java.time",
    decimal: options.decimal === "string" ? "string" : "big-decimal",
    uuid: options.uuid === "java" || options.uuid === "kotlin" ? options.uuid : "string",
    unionVariants: options["union-variants"] === "top-level" ? "top-level" : "nested",
    apiVersion: features?.values["api-version"] !== false,
    scalarStyle: (["typealias", "value-class"] as const).find((s) => s === options["scalar-style"]) ?? "inline",
    ...(features ? { features } : {}),
  };
}

export function transformToKotlin(program: Program, api: ApiIR, options: KotlinTransformOptions): KotlinIR {
  const modelsPackage = `${options.package}.models`;
  const apiPackage = `${options.package}.api`;
  const builder = new DeclarationBuilder(program, api, {
    modelsPackage,
    enumMemberNaming: options.enumMemberNaming,
    packages: options.packages,
    validation: options.validation,
    dateTime: options.dateTime,
    decimal: options.decimal,
    uuid: options.uuid,
    unionVariants: options.unionVariants,
    scalarStyle: options.scalarStyle,
    ...(options.features ? { features: options.features } : {}),
  });
  const declarations = builder.build();
  const apiBuilder = new ApiBuilder(builder, apiPackage, { errors: options.errors, packages: options.packages });
  const services = apiBuilder.services(api, options.package);
  const serializers = usedSerializers(declarations, services);
  if (builder.fileUsed) {
    for (const d of declarations) {
      if (d.fqn === builder.httpFileFqn) {
        reportDiagnostic(program, { code: "http-file-conflict", format: { id: d.id, fqn: d.fqn }, target: NoTarget });
      }
    }
  }
  if (builder.modelCheckUsed) {
    for (const d of declarations) {
      if (d.fqn === builder.modelCheckExceptionFqn) {
        reportDiagnostic(program, { code: "model-check-exception-conflict", format: { id: d.id, fqn: d.fqn }, target: NoTarget });
      }
    }
  }
  if (builder.sseMessageUsed) {
    for (const d of declarations) {
      if (d.fqn === builder.sseMessageFqn) {
        reportDiagnostic(program, { code: "sse-message-conflict", format: { id: d.id, fqn: d.fqn }, target: NoTarget });
      }
    }
  }
  if (builder.presenceUsed) {
    const reserved = new Set([`${modelsPackage}.OptionalValue`, `${modelsPackage}.OptionalValueSerializer`]);
    for (const declaration of declarations) {
      if (reserved.has(declaration.fqn)) reportDiagnostic(program, {
        code: "duplicate-type-name", format: { fqn: declaration.fqn, first: declaration.id, second: "$runtime.OptionalValue" }, target: NoTarget,
      });
    }
  }
  return {
    basePackage: options.package,
    modelsPackage,
    apiPackage,
    declarations,
    apiDeclarations: apiBuilder.declarations(),
    services,
    api,
    serializers,
    ...(builder.encodings.serializers.size ? { encodingSerializers: [...builder.encodings.serializers.values()] } : {}),
    ...(builder.numberSerializers.size ? { numberSerializers: [...builder.numberSerializers] } : {}),
    ...(builder.presenceUsed ? { optionalValue: `${modelsPackage}.OptionalValue` } : {}),
    apiVersions: options.apiVersion === false ? [] : apiVersionConstants(api),
    ...(builder.fileUsed ? { httpFile: builder.httpFileFqn } : {}),
    ...(builder.sseMessageUsed ? { sseMessage: builder.sseMessageFqn } : {}),
    ...(builder.modelCheckUsed ? { modelCheckException: builder.modelCheckExceptionFqn } : {}),
    ...(serializers.length > 0 ? { serializersModule: `${modelsPackage}.modelSerializersModule` } : {}),
    ...(builder.ulongAsStringUsed ? { ulongAsString: true } : {}),
    ...(builder.valueClassAsStringSerializers.length > 0
      ? { valueClassAsString: builder.valueClassAsStringSerializers }
      : {}),
  };
}

function usedSerializers(declarations: KtDecl[], services: KtService[]): string[] {
  const types: KtTypeUse[] = [];
  const addDecl = (d: KtDecl): void => {
    if (d.kind === "data-class" || d.kind === "sealed-interface") types.push(...d.properties.map((p) => p.type));
    if (d.kind === "data-class" && d.additional) types.push(d.additional.type);
    if (d.kind === "sealed-interface") d.variants.forEach(addDecl);
    // Event payloads are encoded with the models' Json: a java.time payload needs its serializer.
    if (d.kind === "events") types.push(...d.events.flatMap((e) => (e.data ? [e.data] : [])));
    if (d.kind === "value-class") types.push(d.value);
    if (d.kind === "untagged-union") types.push(...d.variants.map((v) => v.type));
  };
  declarations.forEach(addDecl);
  for (const op of services.flatMap((s) => s.groups.flatMap((g) => g.operations))) {
    types.push(...op.params.map((p) => p.type), ...(op.body ? [op.body.type] : []));
    for (const r of op.responses) types.push(...(r.body ? [r.body] : []), ...r.headers.map((h) => h.type));
  }
  const used = new Set(types.flatMap(serializedIn));
  return SERIALIZED_CLASSES.filter((fqn) => used.has(fqn));
}
