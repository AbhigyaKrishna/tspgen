import type { Target } from "@abhigyakrishna/tspgen-core";
import { goServerFeatures, goServerOptionsSchema, planServerFiles, type GoIR } from "@abhigyakrishna/tspgen-go";
import { resolve } from "node:path";
import { serveMuxTransport } from "./transport.js";

export const goNethttpServerTarget: Target<GoIR> = {
  name: "@abhigyakrishna/tspgen-go-nethttp-server",
  kind: "server",
  language: "go",
  templates: resolve(import.meta.dirname, "../templates"),
  optionsSchema: goServerOptionsSchema,
  features: goServerFeatures,
  files: (ir, ctx) => planServerFiles(ir, ctx, serveMuxTransport),
};

export { serveMuxTransport };
export default goNethttpServerTarget;
