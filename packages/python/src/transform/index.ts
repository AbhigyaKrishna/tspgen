import { apiVersionConstants, type ApiIR, type ResolvedFeatures } from "@abhigyakrishna/tspgen-core";
import { NoTarget, type Program } from "@typespec/compiler";
import { reportDiagnostic, type ExtraPolicy, type PyLibraries } from "../lib.js";
import { validPackage } from "../naming.js";
import { DeclarationBuilder } from "./declarations.js";
import type { PyIR } from "./model.js";
import { OperationBuilder } from "./operations.js";

export * from "./model.js";
export { DeclarationBuilder, fieldName } from "./declarations.js";
export { MODELS, OperationBuilder } from "./operations.js";
export { TypeMapper, constraintMetadata, scalarText } from "./types.js";

export interface PyTransformOptions {
  package: string;
  extra: ExtraPolicy;
  features: ResolvedFeatures<string>;
  libraries?: PyLibraries;
}

export function transformToPython(program: Program, api: ApiIR, options: PyTransformOptions): PyIR {
  if (!validPackage(options.package)) {
    reportDiagnostic(program, { code: "invalid-package", format: { name: options.package }, target: NoTarget });
  }
  const docs = options.features.values.docs !== false;
  const declarations = new DeclarationBuilder(program, api, { extra: options.extra, docs, features: options.features, libraries: options.libraries }).build();
  const builder = new OperationBuilder(program, declarations.mapper, docs, declarations.builder);
  const services = builder.services(api);
  return {
    api,
    packageName: options.package,
    packagePath: options.package.split(".").join("/"),
    extra: options.extra,
    docs,
    typeVars: declarations.typeVars,
    enums: declarations.enums,
    classes: declarations.classes,
    aliases: declarations.aliases,
    apiVersions: options.features.values["api-version"] === false ? [] : apiVersionConstants(api),
    services,
    forms: builder.forms,
    hasOperations: services.some((s) => s.groups.some((g) => g.operations.length > 0)),
  };
}
