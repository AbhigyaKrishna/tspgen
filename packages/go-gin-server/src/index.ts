import type { Target } from "@abhigyakrishna/tspgen-core";
import { goServerFeatures, goServerOptionsSchema, planServerFiles, type GoIR } from "@abhigyakrishna/tspgen-go";
import { resolve } from "node:path";
import { ginTransport } from "./transport.js";

export const goGinServerTarget: Target<GoIR> = {
  name: "@abhigyakrishna/tspgen-go-gin-server",
  kind: "server",
  language: "go",
  templates: resolve(import.meta.dirname, "../templates"),
  optionsSchema: goServerOptionsSchema,
  features: goServerFeatures,
  files: (ir, ctx) => planServerFiles(ir, ctx, ginTransport),
};

export { ginTransport };
export default goGinServerTarget;
