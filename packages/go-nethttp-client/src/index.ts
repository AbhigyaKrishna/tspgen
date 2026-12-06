import { resolve } from "node:path";
import type { Target } from "@tspgen/core";
import type { GoIR } from "@tspgen/go";
import { goClientFeatures, goClientOptionsSchema } from "./options.js";
import { planClientFiles } from "./plan.js";

export const goNethttpClientTarget: Target<GoIR> = {
  name: "@tspgen/go-nethttp-client",
  kind: "client",
  language: "go",
  templates: resolve(import.meta.dirname, "../templates"),
  optionsSchema: goClientOptionsSchema,
  features: goClientFeatures,
  files: planClientFiles,
};

export { goClientFeatures, goClientOptionsSchema, type GoClientOptions } from "./options.js";
export default goNethttpClientTarget;
