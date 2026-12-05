import { resolve } from "node:path";
import type { LanguageModule } from "@abhigyakrishna/tspgen-core";
import { kotlinHelpers } from "./helpers.js";
import { KOTLIN_EMITTER, kotlinFeatures, kotlinMovedOptions } from "./lib.js";
import { resolveKotlinOptions, transformToKotlin } from "./transform/index.js";
import type { KotlinIR } from "./transform/model.js";

export const kotlinLanguage: LanguageModule<KotlinIR> = {
  name: "kotlin",
  emitter: KOTLIN_EMITTER,
  templates: resolve(import.meta.dirname, "../templates"),
  helpers: kotlinHelpers,
  features: kotlinFeatures,
  movedOptions: kotlinMovedOptions,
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
  transform: (api, ctx) => transformToKotlin(ctx.program, api, resolveKotlinOptions(ctx.options, ctx.features)),
  format: (_path, content) =>
    `${content
      .replaceAll(/[ \t]+$/gm, "")
      .replaceAll(/\n{3,}/g, "\n\n")
      .trim()}\n`,
};
