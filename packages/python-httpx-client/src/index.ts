import { apiVersionOptionSchema, defineFeatures, type ApiVersionOption, type Target } from "@abhigyakrishna/tspgen-core";
import { apiVersionOf, packageFiles, packageOptionSchema, targetImports, targetPackage, type PyIR } from "@abhigyakrishna/tspgen-python";
import { resolve } from "node:path";
import { clientHelpers, clientNames } from "./helpers.js";

export interface HttpxClientOptions {
  package?: string;
  "api-version"?: ApiVersionOption;
  "max-response-size"?: number;
}

export const httpxClientOptionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    package: packageOptionSchema("client"),
    "api-version": apiVersionOptionSchema,
    "max-response-size": {
      type: "integer",
      minimum: 0,
      maximum: 2147483647,
      default: 0,
      description: "Maximum buffered response body size in bytes (0: unlimited). Streamed successes are not buffered. Larger bodies raise ApiError with the HTTP status.",
    },
  },
} as const;

export const httpxClientFeatures = defineFeatures({
  opentelemetry: {
    default: false,
    description: "Trace requests with OpenTelemetry (opentelemetry-instrumentation-httpx) when no http_client is supplied.",
  },
  http2: {
    default: false,
    description: "Create the default httpx clients with HTTP/2 enabled (needs the h2 package: httpx[http2]); a supplied http_client is used as is.",
  },
});

export const httpxClientTarget: Target<PyIR> = {
  name: "@abhigyakrishna/tspgen-python-httpx-client",
  kind: "client",
  language: "python",
  templates: resolve(import.meta.dirname, "../templates"),
  helpers: { httpx: clientHelpers },
  optionsSchema: httpxClientOptionsSchema,
  features: httpxClientFeatures,
  files: (ir, ctx) => {
    const options = ctx.options as HttpxClientOptions;
    const pkg = targetPackage(ir, options.package, "client");
    const services = ir.services.map((s) => ({ service: s, ...clientNames(s, ir.services.length) }));
    const exports = services.flatMap((s) => [s.sync, s.async]);
    return [
      { path: `${pkg.path}/_transport.py`, template: "python/file", data: { body: "httpx/transport", modelsPackage: ir.packageName, maxResponseSize: options["max-response-size"] ?? 0 } },
      { path: `${pkg.path}/client.py`, template: "python/file", data: {
          body: "httpx/client",
          services,
          imports: targetImports(ir),
          hasOperations: ir.hasOperations,
          apiVersion: options["api-version"],
          versions: Object.fromEntries(ir.services.map((s) => [s.id, options["api-version"] ? apiVersionOf(ir, s.id) : undefined])),
        } },
      ...packageFiles(pkg, "Generated httpx client.", [
        ...(exports.length ? [`from .client import ${exports.join(", ")}`] : []),
        `from ${ir.packageName}.api import ApiError, Reply`,
        "",
        `__all__ = [${[...exports, "ApiError", "Reply"].map((n) => JSON.stringify(n)).join(", ")}]`,
      ], ctx.features.values["py-typed"] !== false),
    ];
  },
};

export default httpxClientTarget;
export { clientHelpers, clientNames } from "./helpers.js";
