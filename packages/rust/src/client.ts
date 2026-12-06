import { apiVersionOptionSchema, defineFeatures } from "@tspgen/core";
import { modelsPathOptionSchema, moduleOptionSchema } from "./server.js";
import type { RustOperation, RustParam } from "./transform/index.js";

/** Shared features for Rust HTTP client targets (`rust-reqwest-client` and `rust-ureq-client`). */
export const rustClientFeatures = defineFeatures({
  retry: {
    default: false,
    description:
      "Add RetryPolicy support to retry transient connection errors and 408/429/5xx statuses with exponential backoff and Retry-After.",
  },
  "page-links": {
    default: false,
    description:
      "Add <op>_prev_page, <op>_first_page, and <op>_last_page helpers on @list operations declaring those links.",
  },
  "head-as-boolean": {
    default: false,
    description:
      "HEAD operations without response headers return bool (true for 2xx, false for 404; other statuses return Err(ApiError)).",
  },
  "request-helpers": {
    default: false,
    description:
      "Add RequestConditions for conditional headers, automatic Repeatability headers, and merge-patch with_null support.",
  },
  "server-url": {
    default: true,
    description:
      "Default base_url to the first @server URL and generate <Service>Servers URL builders for @server variables.",
  },
  opentelemetry: {
    default: false,
    description:
      "Record an OpenTelemetry client span per request using the global OpenTelemetry tracer (requires the opentelemetry crate).",
  },
});

export function clientOptionsSchema(defaultSuffix: string) {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      module: moduleOptionSchema(defaultSuffix),
      "models-path": modelsPathOptionSchema,
      "api-version": apiVersionOptionSchema,
    },
  } as const;
}

const CONDITION_HEADERS = new Set(["if-match", "if-none-match", "if-modified-since", "if-unmodified-since"]);
const REPEATABILITY_HEADERS = new Set(["repeatability-request-id", "repeatability-first-sent"]);

/** Whether a HEAD operation qualifies for `features.head-as-boolean`. */
export function isHeadBoolean(op: RustOperation, enabled: boolean): boolean {
  if (!enabled || op.verb !== "head" || op.webSocket || op.stream) return false;
  const successes = op.responses.filter((r) => !r.isError);
  return successes.every((r) => !r.body && r.headers.length === 0);
}

/** Conditional header parameters on an operation (when `features.request-helpers` is enabled). */
export function conditionParams(op: RustOperation): RustParam[] {
  return op.params.filter((p) => p.location === "header" && CONDITION_HEADERS.has(p.wireName.toLowerCase()));
}

/** Repeatability header parameters on an operation (when `features.request-helpers` is enabled). */
export function repeatabilityParams(op: RustOperation): RustParam[] {
  return op.params.filter((p) => p.location === "header" && REPEATABILITY_HEADERS.has(p.wireName.toLowerCase()));
}
