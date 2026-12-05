import { apiVersionOptionSchema, defineFeatures, type ApiVersionOption } from "@abhigyakrishna/tspgen-core";

export const expressServerFeatures = defineFeatures({
  validate: {
    default: true,
    description:
      "Check parameters and JSON request bodies with zod before calling the handler (400 on failure); needs features.zod on the TypeScript emitter. Bodies with date codecs are always decoded by their schema.",
  },
  "validate-responses": {
    default: false,
    description:
      "Check handler results against their zod schemas before writing them (a ResponseValidationError goes to onError / the next error handler); overridable per router with options.validateResponses. Needs features.zod.",
  },
  mocks: {
    default: false,
    description:
      "server/mocks.ts, handlers returning sample values that fit the declared types and constraints, and server/main.ts, a runnable server using them (PORT, default 3000; it accepts every credential).",
  },
  "swagger-ui": {
    default: false,
    description:
      "server/docs.ts: createDocsRouter() serving the OpenAPI document (openapi-path, read at runtime) and a Swagger UI page of it. The page loads Swagger UI from a CDN, one exact version with integrity hashes.",
  },
  opentelemetry: {
    default: false,
    description:
      'Each route handler runs in an OpenTelemetry SERVER span named "METHOD <route template>" ("GET /pets/{id}"), continuing the trace context propagated in the request headers; uses only @opentelemetry/api (the global tracer provider and propagator).',
  },
});

export type ExpressServerFeatures = Record<keyof typeof expressServerFeatures.defs, boolean>;

export interface ExpressServerOptions {
  /** Generated schemas requests are validated with; default zod when features.zod is on, else Effect when features.effect is. */
  "schema-library"?: "zod" | "effect";
  /** Versioned services: answer 400 to requests whose header/query value is not the served version (absent: no check). */
  "api-version"?: ApiVersionOption;
  /** swagger-ui: file path (from the working directory) or http(s) URL of the OpenAPI document. */
  "openapi-path"?: string;
  /** swagger-ui: path of the page (default /docs). */
  "docs-path"?: string;
  /** swagger-ui: path of the document (default /openapi). */
  "openapi-route"?: string;
  /** On/off gates; every key is filled from its default. */
  features: ExpressServerFeatures;
}

export const expressServerOptionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    "api-version": apiVersionOptionSchema,
    "openapi-path": {
      type: "string",
      description:
        "features.swagger-ui: the OpenAPI document, a file path (relative to the server's working directory) or an http(s) URL; createDocsRouter needs a document option without it.",
    },
    "docs-path": {
      type: "string",
      pattern: "^(/[A-Za-z0-9._~-]+)+$",
      description:
        "features.swagger-ui: path of the Swagger UI page (default /docs; /docs/<version> in a version: all build).",
    },
    "openapi-route": {
      type: "string",
      pattern: "^(/[A-Za-z0-9._~-]+)+$",
      description:
        "features.swagger-ui: path of the OpenAPI document (default /openapi; /openapi/<version> in a version: all build).",
    },
    "schema-library": {
      type: "string",
      enum: ["zod", "effect"],
      description:
        "Generated schemas the server validates and decodes with: zod (features.zod) or Effect Schema (features.effect) on the TypeScript emitter. Default: zod when features.zod is on, else effect when features.effect is.",
    },
  },
};
