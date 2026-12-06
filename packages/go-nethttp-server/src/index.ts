import { resolve } from "node:path";
import type { Target } from "@tspgen/core";
import { goServerFeatures, goServerOptionsSchema, planServerFiles, type GoIR } from "@tspgen/go";
import { serveMuxTransport } from "./transport.js";

export const goNethttpServerTarget: Target<GoIR> = {
  name: "@tspgen/go-nethttp-server",
  kind: "server",
  language: "go",
  templates: resolve(import.meta.dirname, "../templates"),
  optionsSchema: goServerOptionsSchema,
  features: goServerFeatures,
  files: (ir, ctx) => planServerFiles(ir, ctx, serveMuxTransport),
};

export { serveMuxTransport };
export default goNethttpServerTarget;
