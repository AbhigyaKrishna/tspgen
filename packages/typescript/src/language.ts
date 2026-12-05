import { resolve } from "node:path";
import type { LanguageModule } from "@abhigyakrishna/tspgen-core";
import { tsHelpers } from "./helpers.js";
import { TYPESCRIPT_EMITTER, typescriptFeatures, typescriptMovedOptions } from "./lib.js";
import { resolveTsOptions, transformToTs } from "./transform/index.js";
import type { TsIR } from "./transform/model.js";

export const typescriptLanguage: LanguageModule<TsIR> = {
  name: "typescript",
  emitter: TYPESCRIPT_EMITTER,
  templates: resolve(import.meta.dirname, "../templates"),
  helpers: tsHelpers,
  features: typescriptFeatures,
  movedOptions: typescriptMovedOptions,
  ir: {
    tuples: true,
    wireEncodings: true,
    exactLiterals: true,
    fileResponses: true,
    multipartResponses: true,
    jsonLines: true,
    streamingResponses: true,
    rawStreams: true,
    payloadVisibility: true,
    xml: true,
    uniqueGroups: true,
  },
  transform: (api, ctx) => transformToTs(ctx.program, api, resolveTsOptions(ctx.options, ctx.features)),
  format: (_path, content) =>
    `${content
      .replaceAll(/[ \t]+$/gm, "")
      .replaceAll(/\n{3,}/g, "\n\n")
      .trim()}\n`,
};
