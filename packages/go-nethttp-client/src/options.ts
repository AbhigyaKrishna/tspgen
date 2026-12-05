import { defineFeatures } from "@abhigyakrishna/tspgen-core";
import {
  goHTTPOptionsSchemaProperties,
  packageFiles,
  wireFeatures,
  type GoHTTPOptions,
} from "@abhigyakrishna/tspgen-go";

export interface GoClientOptions extends GoHTTPOptions {
  "client-name"?: string;
  "max-response-size"?: number;
  "timeout-ms"?: number;
}

export const goClientFeatures = defineFeatures({
  ...wireFeatures,
  ...packageFiles,
  retry: {
    default: false,
    description:
      "Generate RetryPolicy and Client.Retry (set by the constructor): retries 408, 429, 500, 502, 503, 504 and connection errors of idempotent requests with exponential backoff, jitter and Retry-After.",
  },
  "server-url": {
    default: true,
    description:
      "Generate DefaultBaseURL and ServerVariables from a declared @server; the constructor uses the default when its base URL is empty.",
  },
  "request-helpers": {
    default: false,
    description:
      "Generate WithIfMatch, WithIfNoneMatch, WithIfModifiedSince and WithIfUnmodifiedSince for declared conditional headers, fill in declared Repeatability-Request-ID and Repeatability-First-Sent headers (which also lets retries resend such requests), and add NullProperties to application/merge-patch+json requests.",
  },
  "page-links": {
    default: false,
    description:
      "Generate <Operation>PrevPage, FirstPage and LastPage for @list operations whose response has those links.",
  },
  "head-as-boolean": {
    default: false,
    description:
      "HEAD operations without response headers return a bool: true for 2xx, false for 404; other statuses are errors.",
  },
  opentelemetry: {
    default: false,
    description:
      "Trace and measure requests with OpenTelemetry (go.opentelemetry.io/contrib otelhttp) when no HTTPClient is supplied. Requires Go 1.26 or newer.",
  },
  "client-constructor": {
    default: true,
    description: "Generate NewClient (or New<client-name>) to construct a client with its configured defaults.",
  },
  "generic-methods": {
    default: false,
    description:
      "Generate Client.Do[T any] and call it from typed endpoint methods. Requires an effective go-version of at least 1.27.",
  },
  validate: {
    default: false,
    description:
      "Validate request values before sending and response JSON after decoding (requires models features.validation).",
  },
  "ignore-unknown-keys": {
    default: true,
    description: "Accept response JSON properties the models do not declare; false rejects them.",
  },
});

export const goClientOptionsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["module"],
  properties: {
    ...goHTTPOptionsSchemaProperties,
    package: { ...goHTTPOptionsSchemaProperties.package, default: "client" },
    "client-name": {
      type: "string",
      pattern: "^[A-Z][A-Za-z0-9_]*$",
      default: "Client",
      description: "Name of the generated client struct and its constructor.",
    },
    "max-response-size": {
      type: "integer",
      minimum: 1,
      maximum: 2147483647,
      default: 1048576,
      description:
        "Maximum response body size in bytes, for both successes and errors. Larger responses fail without silently truncating the body.",
    },
    "timeout-ms": {
      type: "integer",
      minimum: 0,
      maximum: 2147483647,
      default: 0,
      description: "Timeout in milliseconds when no custom HTTPClient is supplied; 0 uses http.DefaultClient.",
    },
  },
};
