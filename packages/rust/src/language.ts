import { resolve } from "node:path";
import type { LanguageModule } from "@tspgen/core";
import { rustClientHelpers, rustHelpers, rustServerHelpers } from "./helpers.js";
import {
  RUST_EMITTER,
  rustFeatures,
  type ExtraPolicy,
  type RustDateTimeMode,
  type RustEdition,
  type RustUuidMode,
} from "./lib.js";
import { versionedModule } from "./naming.js";
import { transformToRust, type RustIR } from "./transform/index.js";

/** Normalizes trailing whitespace and excess blank lines in `.rs` files. */
export function formatRust(path: string, content: string): string {
  if (!path.endsWith(".rs")) return content;
  const normalized = content
    .replaceAll(/[ \t]+$/gm, "")
    .replaceAll(/\n{3,}/g, "\n\n")
    .replace(/^\n+/, "")
    .trimEnd();
  return normalized ? `${normalized}\n` : "";
}

export const rustLanguage: LanguageModule<RustIR> = {
  name: "rust",
  emitter: RUST_EMITTER,
  features: rustFeatures,
  ir: {
    tuples: true,
    exactLiterals: true,
    wireEncodings: true,
    fileResponses: true,
    multipartResponses: true,
    jsonLines: true,
    streamingResponses: true,
    rawStreams: true,
    payloadVisibility: true,
    xml: true,
    uniqueGroups: true,
  },
  templates: resolve(import.meta.dirname, "../templates"),
  helpers: { r: rustHelpers, rServer: rustServerHelpers, rClient: rustClientHelpers },
  transform: (api, ctx) => {
    const edition: RustEdition = ctx.options.edition === "2024" ? "2024" : "2021";
    const extra: ExtraPolicy =
      ctx.options.extra === "allow" || ctx.options.extra === "forbid" ? ctx.options.extra : "ignore";
    const uuid: RustUuidMode = ctx.options.uuid === "uuid" ? "uuid" : "string";
    const dateTime: RustDateTimeMode = ctx.options["date-time"] === "chrono" ? "chrono" : "string";
    const allVersions = typeof ctx.options["all-versions"] === "string" ? ctx.options["all-versions"] : undefined;
    const mod = versionedModule(typeof ctx.options.module === "string" ? ctx.options.module : "models", allVersions);
    return transformToRust(ctx.program, api, {
      module: mod,
      edition,
      extra,
      uuid,
      dateTime,
      ...(allVersions !== undefined ? { allVersions } : {}),
      features: ctx.features,
    });
  },
  format: formatRust,
};
