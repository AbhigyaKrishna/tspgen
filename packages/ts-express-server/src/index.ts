import { resolve } from "node:path";
import type { Target } from "@abhigyakrishna/tspgen-core";
import type { TsIR } from "@abhigyakrishna/tspgen-typescript";
import { expressServerFeatures, expressServerOptionsSchema, type ExpressServerOptions } from "./options.js";
import { planExpressFiles } from "./plan.js";

export const expressServerTarget: Target<TsIR> = {
  name: "@abhigyakrishna/tspgen-ts-express-server",
  kind: "server",
  language: "typescript",
  templates: resolve(import.meta.dirname, "../templates"),
  optionsSchema: expressServerOptionsSchema,
  features: expressServerFeatures,
  files: (ir, ctx) => planExpressFiles(ir, ctx.options as unknown as ExpressServerOptions, ctx),
};

export default expressServerTarget;

export { names } from "./names.js";
export {
  expressServerFeatures,
  expressServerOptionsSchema,
  type ExpressServerFeatures,
  type ExpressServerOptions,
} from "./options.js";
export { compareRoutes, expressRoute, type ExpressRoute } from "./paths.js";
export { paramKind, planExpressFiles, RUNTIME, WEBSOCKET, type ExpressGroup } from "./plan.js";
export { $lib } from "./lib.js";
