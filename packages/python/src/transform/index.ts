import { apiVersionConstants, type ApiIR, type ResolvedFeatures } from "@abhigyakrishna/tspgen-core";
import { NoTarget, type Program } from "@typespec/compiler";
import { reportDiagnostic, type ExtraPolicy, type PyLibraries } from "../lib.js";
import { snake, validPackage } from "../naming.js";
import { DeclarationBuilder } from "./declarations.js";
import type { PyIR, PyPaging } from "./model.js";
import { OperationBuilder, routeKey } from "./operations.js";
import { XmlBuilder } from "./xml.js";

export * from "./model.js";
export { DeclarationBuilder, fieldName } from "./declarations.js";
export { MODELS, OperationBuilder } from "./operations.js";
export { XmlBuilder } from "./xml.js";
export { TypeMapper, constraintMetadata, scalarText } from "./types.js";

export interface PyTransformOptions {
  package: string;
  /** The version of this build when every version is generated. */
  allVersions?: string;
  extra: ExtraPolicy;
  features: ResolvedFeatures<string>;
  libraries?: PyLibraries;
}

/** Versions generated side by side, by their name in Python packages. */
const versionNames = new WeakMap<Program, Map<string, string>>();

function checkVersionName(program: Program, version: string): void {
  const names = versionNames.get(program) ?? new Map<string, string>();
  versionNames.set(program, names);
  const name = snake(version);
  const first = names.get(name) ?? version;
  names.set(name, first);
  if (first !== version) reportDiagnostic(program, { code: "duplicate-version", format: { first, second: version, name }, target: NoTarget });
}

function headerPaging(p: PyPaging): boolean {
  return [p.nextLink, p.prevLink, p.firstLink, p.lastLink, p.token?.response].some((f) => f !== undefined && !Array.isArray(f));
}

export function transformToPython(program: Program, api: ApiIR, options: PyTransformOptions): PyIR {
  if (!validPackage(options.package)) {
    reportDiagnostic(program, { code: "invalid-package", format: { name: options.package }, target: NoTarget });
  }
  if (options.allVersions !== undefined) checkVersionName(program, options.allVersions);
  const docs = options.features.values.docs !== false;
  const declarations = new DeclarationBuilder(program, api, { extra: options.extra, docs, features: options.features, libraries: options.libraries }).build();
  const builder = new OperationBuilder(program, declarations.mapper, docs, declarations.builder, new XmlBuilder(api));
  const services = builder.services(api);
  const operations = services.flatMap((s) => s.groups.flatMap((g) => g.operations));
  return {
    api,
    packageName: options.package,
    ...(options.allVersions !== undefined ? { allVersions: options.allVersions } : {}),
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
    hasOperations: operations.length > 0,
    xmlModels: builder.xml.models,
    xmlPrefixes: builder.xml.prefixes,
    uses: {
      xml: operations.some((op) => op.body?.kind === "xml" || op.responses.some((r) => r.body?.kind === "xml")),
      replyPaging: operations.some((op) => op.paging && (op.reply || headerPaging(op.paging))),
      pageLinks: operations.some((op) => op.paging && (op.paging.prevLink ?? op.paging.firstLink ?? op.paging.lastLink)),
      accept: operations.some((op) => op.accept !== undefined),
      shared: services.some((s) => {
        const keys = s.groups.flatMap((g) => g.operations.map(routeKey));
        return new Set(keys).size < keys.length;
      }),
      pathExpansion: operations.some((op) => op.params.some((p) => p.location === "path" && (p.array || p.json))),
      mergePatch: operations.some((op) => op.body?.kind === "json" && /^application\/merge-patch\+json/i.test(op.body.contentType)),
    },
  };
}
