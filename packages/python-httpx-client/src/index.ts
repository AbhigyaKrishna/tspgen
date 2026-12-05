import { resolve } from "node:path";
import {
  apiVersionOptionSchema,
  defineFeatures,
  type ApiVersionOption,
  type Target,
} from "@abhigyakrishna/tspgen-core";
import {
  apiVersionOf,
  packageFiles,
  packageOptionSchema,
  targetImports,
  targetPackage,
  type PyIR,
} from "@abhigyakrishna/tspgen-python";
import { clientHelpers, clientNames, constructorArguments, repeatable, withHelpers } from "./helpers.js";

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
      description:
        "Maximum buffered response body size in bytes (0: unlimited). Streamed successes are not buffered. Larger bodies raise ApiError with the HTTP status.",
    },
  },
} as const;

export const httpxClientFeatures = defineFeatures({
  opentelemetry: {
    default: false,
    description:
      "Trace requests with OpenTelemetry (opentelemetry-instrumentation-httpx) when no http_client is supplied.",
  },
  http2: {
    default: false,
    description:
      "Create the default httpx clients with HTTP/2 enabled (needs the h2 package: httpx[http2]); a supplied http_client is used as is.",
  },
  retry: {
    default: false,
    description:
      "Emit RetryPolicy and a retry= client argument: retries with jittered exponential backoff and Retry-After; nothing is retried until a policy is passed.",
  },
  "page-links": {
    default: false,
    description:
      "Emit <operation>_prev_page, _first_page and _last_page helpers for paged operations that declare those links.",
  },
  "request-helpers": {
    default: false,
    description:
      "Emit RequestConditions (a conditions= argument where If-* headers are declared), fill in Repeatability-Request-ID and Repeatability-First-Sent, and emit with_null for JSON merge patches.",
  },
  "head-as-boolean": {
    default: false,
    description: "HEAD operations return a bool: true for 2xx, false for 404; other statuses raise ApiError.",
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
    const helpers = ctx.features.values["request-helpers"];
    const services = ir.services.map((s) => ({
      service: helpers ? withHelpers(s) : s,
      ...clientNames(s, ir.services.length),
      ...constructorArguments(s, options["api-version"] !== undefined && apiVersionOf(ir, s.id) !== undefined),
    }));
    const helperNames = ["RequestConditions", ...(ir.uses.mergePatch ? ["with_null"] : [])];
    const retry = ctx.features.values.retry;
    const operations = ir.services.flatMap((s) => s.groups.flatMap((g) => g.operations));
    const exports = services.flatMap((s) => [s.sync, s.async]);
    return [
      {
        path: `${pkg.path}/_transport.py`,
        template: "python/file",
        data: {
          body: "httpx/transport",
          modelsPackage: ir.packageName,
          maxResponseSize: options["max-response-size"] ?? 0,
          uses: ir.uses,
          // A next link is followed with GET, whatever the method of the first request.
          linkGet: operations.some((op) => op.paging?.nextLink && op.verb !== "get"),
          pageLinks: ir.uses.pageLinks && ctx.features.values["page-links"],
        },
      },
      ...(retry ? [{ path: `${pkg.path}/_retry.py`, template: "python/file", data: { body: "httpx/retry" } }] : []),
      ...(helpers
        ? [
            {
              path: `${pkg.path}/_helpers.py`,
              template: "python/file",
              data: {
                body: "httpx/helpers",
                modelsPackage: ir.packageName,
                mergePatch: ir.uses.mergePatch,
                repeatability: repeatable(ir.services),
              },
            },
          ]
        : []),
      {
        path: `${pkg.path}/client.py`,
        template: "python/file",
        data: {
          body: "httpx/client",
          services,
          imports: targetImports(ir),
          hasOperations: ir.hasOperations,
          apiVersion: options["api-version"],
          versions: Object.fromEntries(
            ir.services.map((s) => [s.id, options["api-version"] ? apiVersionOf(ir, s.id) : undefined]),
          ),
        },
      },
      ...packageFiles(
        pkg,
        "Generated httpx client.",
        [
          ...(exports.length ? [`from .client import ${exports.join(", ")}`] : []),
          `from ${ir.packageName}.api import ApiError, Reply`,
          ...(helpers ? [`from ._helpers import ${helperNames.join(", ")}`] : []),
          ...(retry ? ["from ._retry import RetryPolicy"] : []),
          "",
          `__all__ = [${[...exports, "ApiError", "Reply", ...(helpers ? helperNames : []), ...(retry ? ["RetryPolicy"] : [])].map((n) => JSON.stringify(n)).join(", ")}]`,
        ],
        ctx.features.values["py-typed"],
      ),
    ];
  },
};

export default httpxClientTarget;
export { clientHelpers, clientNames } from "./helpers.js";
