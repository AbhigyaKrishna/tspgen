import { defineFeatures } from "@abhigyakrishna/tspgen-core";
import { goHTTPOptionsSchemaProperties, wireFeatures, type GoHTTPOptions } from "@abhigyakrishna/tspgen-go";

export interface GoClientOptions extends GoHTTPOptions {
  "client-name"?: string;
  "max-response-size"?: number;
  "timeout-ms"?: number;
}

export const goClientFeatures = defineFeatures({
  ...wireFeatures,
  opentelemetry: {
    default: false,
    description: "Trace and measure requests with OpenTelemetry (go.opentelemetry.io/contrib otelhttp) when no HTTPClient is supplied. Requires Go 1.26 or newer.",
  },
  "client-constructor": {
    default: true,
    description: "Generate NewClient (or New<client-name>) to construct a client with its configured defaults.",
  },
  "generic-methods": {
    default: false,
    description: "Generate Client.Do[T any] and call it from typed endpoint methods. Requires an effective go-version of at least 1.27.",
  },
  validate: {
    default: false,
    description: "Validate request values before sending and response JSON after decoding (requires models features.validation).",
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
      description: "Maximum response body size in bytes, for both successes and errors. Larger responses fail without silently truncating the body.",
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

