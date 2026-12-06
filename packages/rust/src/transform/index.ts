import { NoTarget, type Program } from "@typespec/compiler";
import { apiVersionConstants, type ApiIR, type ResolvedFeatures } from "@tspgen/core";
import {
  reportDiagnostic,
  type ExtraPolicy,
  type RustDateTimeMode,
  type RustEdition,
  type RustUuidMode,
} from "../lib.js";
import { moduleDir, validModule } from "../naming.js";
import { DeclarationBuilder } from "./declarations.js";
import type { RustIR } from "./model.js";
import { OperationBuilder } from "./operations.js";
import { XmlBuilder } from "./xml.js";

export type * from "./model.js";
export { isStreamKind, routeKey } from "./operations.js";
export { qualifySelf } from "./types.js";

export interface RustTransformOptions {
  module: string;
  edition: RustEdition;
  extra: ExtraPolicy;
  uuid: RustUuidMode;
  dateTime: RustDateTimeMode;
  allVersions?: string;
  features: ResolvedFeatures;
}

export function transformToRust(program: Program, api: ApiIR, options: RustTransformOptions): RustIR {
  const mod = options.module;
  if (!validModule(mod)) {
    reportDiagnostic(program, { code: "invalid-module", format: { name: mod }, target: NoTarget });
  }
  const docs = options.features.values.docs;
  const validation = options.features.values.validation;

  const decls = new DeclarationBuilder(program, api, options.extra, options.uuid, options.dateTime, options.features);
  decls.build();

  const xml = new XmlBuilder(decls);
  const ops = new OperationBuilder(
    program,
    decls.mapper,
    docs,
    validation,
    decls,
    xml,
    options.features.values["raw-streams"],
  );
  const services = ops.services(api);
  const allOps = services.flatMap((s) => s.groups.flatMap((g) => g.operations));

  const apiVersions = !options.features.values["api-version"]
    ? []
    : apiVersionConstants(api).map((v) => ({ name: v.name, value: v.value, serviceId: v.serviceId }));

  const uses = {
    xml: xml.models.length > 0,
    regex: decls.mapper.usesRegex,
    uuid: decls.mapper.usesUuid,
    chrono: decls.mapper.usesChrono,
    optionalPresence: decls.usesOptionalPresence,
    bigInt: decls.mapper.usesBigInt,
    decimal: decls.mapper.usesDecimal,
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
    sse: allOps.some((o) => o.stream === "sse"),
    jsonl: allOps.some((o) => o.stream === "jsonl" || o.body?.kind === "jsonl"),
    rawStream: allOps.some(
      (o) =>
        o.stream === "raw-bytes" ||
        o.stream === "raw-text" ||
        o.body?.kind === "raw-bytes" ||
        o.body?.kind === "raw-text",
    ),
  };

  return {
    api,
    moduleName: mod,
    moduleDir: moduleDir(mod),
    edition: options.edition,
    extra: options.extra,
    uuid: options.uuid,
    dateTime: options.dateTime,
    ...(options.allVersions !== undefined ? { allVersions: options.allVersions } : {}),
    docs,
    validation,
    enums: decls.enums,
    openEnums: decls.openEnums,
    discriminatedBases: decls.discriminatedBases,
    structs: decls.structs,
    unions: decls.unions,
    tuples: decls.tuples,
    forms: ops.forms,
    sseEventEnums: ops.sseEventEnums,
    responseBodyEnums: ops.responseBodyEnums,
    apiVersions,
    services,
    hasOperations: allOps.length > 0,
    xmlModels: xml.models,
    xmlPrefixes: xml.xmlPrefixes(),
    uses,
  };
}
