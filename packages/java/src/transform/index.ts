import { NoTarget, type Program } from "@typespec/compiler";
import { apiVersionConstants, type ApiIR, type ResolvedFeatures } from "@abhigyakrishna/tspgen-core";
import {
  reportDiagnostic,
  type ExtraPolicy,
  type JavaSerializer,
  type JavaUuidMode,
  type JavaVersion,
} from "../lib.js";
import { packagePath, validPackage } from "../naming.js";
import { DeclarationBuilder } from "./declarations.js";
import type { JavaIR } from "./model.js";
import { OperationBuilder } from "./operations.js";
import { XmlBuilder } from "./xml.js";

export type * from "./model.js";
export { isStreamKind, routeKey } from "./operations.js";

export interface JavaTransformOptions {
  package: string;
  javaVersion: JavaVersion;
  serializer: JavaSerializer;
  extra: ExtraPolicy;
  uuid: JavaUuidMode;
  allVersions?: string;
  features: ResolvedFeatures;
}

export function transformToJava(program: Program, api: ApiIR, options: JavaTransformOptions): JavaIR {
  const pkg = options.package;
  if (!validPackage(pkg)) {
    reportDiagnostic(program, { code: "invalid-package", format: { name: pkg }, target: NoTarget });
  }
  const runtimePackage = `${pkg}.runtime`;
  const docs = options.features.values.docs;
  const validation = options.features.values.validation;

  const decls = new DeclarationBuilder(
    program,
    api,
    pkg,
    runtimePackage,
    options.allVersions,
    options.extra,
    options.uuid,
    options.features,
  );
  decls.build();

  const xml = new XmlBuilder(decls);
  const ops = new OperationBuilder(program, decls.mapper, docs, validation, pkg, runtimePackage, decls, xml);
  const services = ops.services(api);
  const allOps = services.flatMap((s) => s.groups.flatMap((g) => g.operations));

  const apiVersions = !options.features.values["api-version"]
    ? []
    : apiVersionConstants(api).map((v) => ({ name: v.name, value: v.value, serviceId: v.serviceId }));

  const uses = {
    xml: xml.models.length > 0,
    optionalPresence: decls.usesOptionalPresence,
    replyPaging: allOps.some(
      (o) =>
        o.paging && (o.reply || o.paging.nextLink?.kind === "header" || o.paging.token?.response.kind === "header"),
    ),
    pageLinks: allOps.some((o) => Boolean(o.paging?.prevLink ?? o.paging?.firstLink ?? o.paging?.lastLink)),
    accept: allOps.some((o) => o.accept !== undefined),
    shared: allOps.some(
      (o) => o.accept !== undefined && allOps.filter((x) => x.verb === o.verb && x.path === o.path).length > 1,
    ),
    pathExpansion: allOps.some((o) => o.pieces.some((p) => p.kind === "param" && (Boolean(p.operator) || p.exploded))),
    mergePatch: allOps.some((o) => o.body?.mergePatch),
    webSocket: allOps.some((o) => o.webSocket),
  };

  return {
    api,
    packageName: pkg,
    packagePath: packagePath(pkg),
    runtimePackage,
    runtimePath: packagePath(runtimePackage),
    javaVersion: options.javaVersion,
    serializer: options.serializer,
    extra: options.extra,
    uuid: options.uuid,
    ...(options.allVersions !== undefined ? { allVersions: options.allVersions } : {}),
    docs,
    validation,
    enums: decls.enums,
    openEnums: decls.openEnums,
    interfaces: decls.interfaces,
    classes: decls.classes,
    unions: decls.unions,
    tuples: decls.tuples,
    forms: ops.forms,
    apiVersions,
    services,
    hasOperations: allOps.length > 0,
    xmlModels: xml.models,
    xmlPrefixes: xml.xmlPrefixes(),
    uses,
  };
}
