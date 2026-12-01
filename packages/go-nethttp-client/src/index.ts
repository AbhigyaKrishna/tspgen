import type { Target } from "@abhigyakrishna/tspgen-core";
import type { GoIR } from "@abhigyakrishna/tspgen-go";
import { goClientFeatures, goClientOptionsSchema } from "./options.js";
import { resolve } from "node:path";
import { planClientFiles } from "./plan.js";

export const goNethttpClientTarget: Target<GoIR> = {
  name: "@abhigyakrishna/tspgen-go-nethttp-client",
  kind: "client",
  language: "go",
  templates: resolve(import.meta.dirname, "../templates"),
  optionsSchema: goClientOptionsSchema,
  features: goClientFeatures,
  files: planClientFiles,
};

export { goClientFeatures, goClientOptionsSchema, type GoClientOptions } from "./options.js";
export default goNethttpClientTarget;
