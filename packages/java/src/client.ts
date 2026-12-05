import { apiVersionOptionSchema, defineFeatures } from "@abhigyakrishna/tspgen-core";
import { packageOptionSchema } from "./server.js";
import type { JavaOperation, JavaParam } from "./transform/index.js";

/** Shared features for Java HTTP client targets (`java-httpclient` and `java-okhttp-client`). */
export const javaClientFeatures = defineFeatures({
  retry: {
    default: false,
    description:
      "Add RetryPolicy support to retry transient connection errors and 408/429/5xx statuses with exponential backoff and Retry-After.",
  },
  "page-links": {
    default: false,
    description: "Add <op>PrevPage, <op>FirstPage and <op>LastPage helpers on @list operations declaring those links.",
  },
  "head-as-boolean": {
    default: false,
    description:
      "HEAD operations without response headers return boolean (true for 2xx, false for 404; other statuses throw ApiException).",
  },
  "request-helpers": {
    default: false,
    description:
      "Add RequestConditions for conditional headers, automatic Repeatability headers, and merge-patch withNull support.",
  },
  "server-url": {
    default: true,
    description:
      "Default baseUrl to the first @server URL and generate <Service>Servers URL builders for @server variables.",
  },
  opentelemetry: {
    default: false,
    description:
      "Record an OpenTelemetry client span per request and inject trace context headers (requires io.opentelemetry:opentelemetry-api).",
  },
});

export function clientOptionsSchema(defaultSuffix: string) {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      package: packageOptionSchema(`generated.${defaultSuffix}`),
      "api-version": apiVersionOptionSchema,
    },
  } as const;
}

const CONDITION_HEADERS = new Set(["if-match", "if-none-match", "if-modified-since", "if-unmodified-since"]);
const REPEATABILITY_HEADERS = new Set(["repeatability-request-id", "repeatability-first-sent"]);

/** Whether a HEAD operation qualifies for `features.head-as-boolean`. */
export function isHeadBoolean(op: JavaOperation, enabled: boolean): boolean {
  if (!enabled || op.verb !== "head" || op.webSocket || op.stream) return false;
  const successes = op.responses.filter((r) => !r.isError);
  return successes.every((r) => !r.body && r.headers.length === 0);
}

/** Conditional header parameters on an operation (when `features.request-helpers` is enabled). */
export function conditionParams(op: JavaOperation): JavaParam[] {
  return op.params.filter((p) => p.location === "header" && CONDITION_HEADERS.has(p.wireName.toLowerCase()));
}

/** Repeatability header parameters on an operation (when `features.request-helpers` is enabled). */
export function repeatabilityParams(op: JavaOperation): JavaParam[] {
  return op.params.filter((p) => p.location === "header" && REPEATABILITY_HEADERS.has(p.wireName.toLowerCase()));
}
