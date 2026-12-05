import { resolve } from "node:path";
import type { Target } from "@abhigyakrishna/tspgen-core";
import type { TsIR } from "@abhigyakrishna/tspgen-typescript";
import { nextjsHelpers } from "./helpers.js";
import {
  nextClientFeatures,
  nextClientMovedOptions,
  nextClientOptionsSchema,
  type NextClientOptions,
} from "./options.js";
import { planNextFiles } from "./plan.js";

export const nextClientTarget: Target<TsIR> = {
  name: "@abhigyakrishna/tspgen-ts-nextjs-client",
  kind: "client",
  language: "typescript",
  templates: resolve(import.meta.dirname, "../templates"),
  helpers: { nextjs: nextjsHelpers },
  optionsSchema: nextClientOptionsSchema,
  features: nextClientFeatures,
  movedOptions: nextClientMovedOptions,
  files: (ir, ctx) => planNextFiles(ir, ctx.options as unknown as NextClientOptions, ctx),
};

export default nextClientTarget;

export { nextjsHelpers, type Field } from "./helpers.js";
export { planFlatFiles, type FlatErrorClass, type FlatMethod } from "./flat.js";
export { names } from "./names.js";
export {
  nextClientFeatures,
  nextClientMovedOptions,
  nextClientOptionsSchema,
  type NextClientFeatures,
  type NextClientOptions,
} from "./options.js";
export { planNextFiles, type NextOpExtras } from "./plan.js";
export { $lib } from "./lib.js";
