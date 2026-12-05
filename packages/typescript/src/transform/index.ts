import { NoTarget, type Program } from "@typespec/compiler";
import {
  apiVersionConstants,
  reportDiagnostic as reportCoreDiagnostic,
  reportUnsupportedFeature,
  type ApiIR,
  type ApiVersionConstant,
  type ResolvedFeatures,
} from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic } from "../lib.js";
import { DeclarationBuilder } from "./declarations.js";
import type { EnumStyle, TsDecl, TsIR } from "./model.js";
import { ApiBuilder } from "./operations.js";
import { XmlBuilder } from "./xml.js";

export type * from "./model.js";

export interface TsTransformOptions {
  zod: boolean;
  effect?: boolean;
  importExtension: "" | ".js";
  layout?: "per-type" | "single-file";
  errors?: "typed" | "thrown";
  /** Generate the API version constants (default true). */
  apiVersion?: boolean;
  /** Generate models/index.ts (default true). */
  barrel?: boolean;
  enumStyle?: EnumStyle;
  declaration?: "interface" | "type";
  /** Resolved language features (declaration-level overrides). */
  features?: ResolvedFeatures;
  dateType?: "string" | "date";
  /** `big-numbers` option. */
  bigNumbers?: "number" | "bigint" | "string";
  /** `features.defaults`. */
  defaults?: boolean;
  /** `features.format-checks`: schemas check uuid/email/url string formats. */
  formatChecks?: boolean;
}

export function resolveTsOptions(options: Record<string, unknown>, features?: ResolvedFeatures): TsTransformOptions {
  return {
    zod: features?.values.zod === true,
    effect: features?.values.effect === true,
    importExtension: options["import-extension"] === ".js" ? ".js" : "",
    layout: options.layout === "single-file" ? "single-file" : "per-type",
    errors: options.errors === "thrown" ? "thrown" : "typed",
    apiVersion: features?.values["api-version"] !== false,
    barrel: features?.values.barrel !== false,
    enumStyle: (["union", "enum", "const-array"] as const).find((s) => s === options["enum-style"]) ?? "union-const",
    declaration: options.declaration === "type" ? "type" : "interface",
    dateType: options["date-type"] === "date" ? "date" : "string",
    bigNumbers:
      options["big-numbers"] === "bigint" ? "bigint" : options["big-numbers"] === "string" ? "string" : "number",
    defaults: features?.values.defaults === true,
    formatChecks: features?.values["format-checks"] === true,
    ...(features ? { features } : {}),
  };
}

export function transformToTs(program: Program, api: ApiIR, options: TsTransformOptions): TsIR {
  const layout = options.layout ?? "per-type";
  if (options.dateType === "date" && !options.zod) {
    reportCoreDiagnostic(program, {
      code: "unsupported-feature",
      messageId: "option",
      format: { key: "date-type: date", reason: "without features.zod; dates stay strings" },
      target: NoTarget,
    });
  }
  const dateType = options.dateType === "date" && options.zod ? "date" : "string";
  const schemas = options.zod || options.effect === true;
  if (options.bigNumbers && options.bigNumbers !== "number" && !schemas) {
    reportCoreDiagnostic(program, {
      code: "unsupported-feature",
      messageId: "option",
      format: {
        key: `big-numbers: ${options.bigNumbers}`,
        reason: "without features.zod or features.effect; int64 & co. stay numbers",
      },
      target: NoTarget,
    });
  }
  const bigNumbers = schemas ? (options.bigNumbers ?? "number") : "number";
  if (options.features && !schemas)
    reportUnsupportedFeature(program, options.features, "format-checks", "features.zod and features.effect off");
  const builder = new DeclarationBuilder(program, api, {
    layout,
    zod: options.zod,
    effect: options.effect === true,
    enumStyle: options.enumStyle ?? "union-const",
    declaration: options.declaration ?? "interface",
    dateType,
    bigNumbers,
    defaults: options.defaults === true,
    formatChecks: options.formatChecks === true && schemas,
    ...(options.features ? { features: options.features } : {}),
  });
  const declarations = builder.build();
  const xmlBuilder = new XmlBuilder(program, api, builder);
  const apiBuilder = new ApiBuilder(builder, { errors: options.errors ?? "typed" }, xmlBuilder);
  const services = apiBuilder.services(api);
  const sseMessage = builder.sseMessage;
  if (sseMessage) {
    const clash = declarations.find((d) => d.name === sseMessage.name);
    if (clash) reportDiagnostic(program, { code: "sse-message-conflict", format: { id: clash.id }, target: NoTarget });
    else declarations.push(sseMessage);
  }
  const xml = xmlBuilder.result;
  return {
    declarations,
    ...(xml ? { xml: { file: layout === "single-file" ? "xml-codec" : "models/xml-codec", ...xml } } : {}),
    ...(sseMessage ? { sseMessage } : {}),
    errorClasses: apiBuilder.errors(),
    results: apiBuilder.results,
    services,
    apiActive: apiBuilder.active,
    zod: options.zod,
    effect: options.effect === true,
    importExtension: options.importExtension,
    layout,
    dateType,
    bigNumbers,
    ...(builder.bigNumbersUsed ? { exactJson: true } : {}),
    ...(builder.codecsUsed ? { codecsFile: builder.codecsFile, codecs: builder.codecs } : {}),
    barrel: options.barrel !== false,
    apiVersions: options.apiVersion === false ? [] : versionConstants(program, api, declarations),
    api,
  };
}

/**
 * The version constants, without those named like a generated declaration: an `export *` that re-exports both
 * (the models barrel; the flat client's index.ts, which re-exports models/api-version instead when
 * features.barrel is false) would silently shadow the model's own export (and clash in types.ts), so the
 * clash is reported instead.
 */
function versionConstants(program: Program, api: ApiIR, declarations: TsDecl[]): ApiVersionConstant[] {
  const exported = new Map<string, TsDecl>();
  for (const d of declarations) {
    exported.set(d.name, d);
    if (d.kind === "enum" && d.values) exported.set(d.values, d);
  }
  return apiVersionConstants(api).filter((constant) => {
    const decl = exported.get(constant.name);
    if (!decl) return true;
    reportDiagnostic(program, {
      code: "api-version-name-clash",
      format: { name: constant.name, id: decl.id },
      target: NoTarget,
    });
    return false;
  });
}
