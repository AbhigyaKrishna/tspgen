import {
  apiVersionOptionSchema,
  defineFeatures,
  type ApiVersionOption,
  type TargetContext,
} from "@abhigyakrishna/tspgen-core";
import type { GoIR } from "../transform/model.js";
import { atLeastGo, goVersionSchema, supportedGoVersion } from "../version.js";

export interface GoHTTPOptions {
  module: string;
  "api-version"?: ApiVersionOption;
  package?: string;
  "go-version"?: string;
  grouping?: "single-file" | "per-interface" | "per-namespace";
  "request-suffix"?: string;
  errors?: "raw" | "typed";
}

export interface GoServerOptions extends GoHTTPOptions {
  "service-name"?: string;
  "handler-shape"?: "request-object" | "params";
  "max-body-size"?: number;
  "error-body"?: "json" | "problem" | "none";
  "openapi-path"?: string;
  "docs-route"?: string;
  "openapi-route"?: string;
}

export const goHTTPOptionsSchemaProperties = {
  module: {
    type: "string",
    description: "Import path of this generated Go module; must differ from the models module.",
  },
  package: {
    type: "string",
    description: "Go package name (default client or server, depending on the target).",
  },
  "go-version": {
    ...goVersionSchema,
    default: undefined,
    description:
      "Target Go version; inherits the models version, with the target's runtime minimum applied. Explicit values must satisfy both minima.",
  },
  grouping: {
    type: "string",
    enum: ["single-file", "per-interface", "per-namespace"],
    default: "single-file",
    description:
      "Organize operation declarations and implementations into one file, or files per TypeSpec interface/namespace. Files stay in one Go package.",
  },
  "request-suffix": {
    type: "string",
    pattern: "^[A-Z][A-Za-z0-9_]*$",
    default: "Request",
    description: "Suffix on generated operation request struct names.",
  },
  "api-version": apiVersionOptionSchema,
  errors: {
    type: "string",
    enum: ["raw", "typed"],
    default: "raw",
    description: "Raw HTTPError or additional typed errors for the operations' declared error response bodies.",
  },
};

export const wireFeatures = {
  "go-mod": {
    default: true,
    description: "Generate this target's go.mod with its runtime dependencies and a local models replace directive.",
  },
  "encode-defaults": {
    default: false,
    description:
      "Include optional properties equal to their declared default and unset optional properties as null in emitted JSON.",
  },
  "explicit-nulls": {
    default: true,
    description:
      "Include nullable model properties whose value is null; false omits null struct properties (including required nullable ones).",
  },
};

export const packageFiles = {
  "package-files": {
    default: false,
    description: "Generate a README.md next to the module's go.mod.",
  },
};

const routeSchema = { type: "string", pattern: "^(/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)+$" };

export const goServerFeatures = defineFeatures({
  ...wireFeatures,
  ...packageFiles,
  mocks: {
    default: false,
    description:
      "Generate MockService, which answers every operation with sample values, and a runnable cmd/mockserver (needs the handler feature).",
  },
  opentelemetry: {
    default: false,
    description:
      "Trace and measure NewHandler's requests with OpenTelemetry (otelhttp; spans named by route). Requires Go 1.26 or newer.",
  },
  "swagger-ui": {
    default: false,
    description:
      "Serve the OpenAPI document (openapi-path) and a Swagger UI page loading swagger-ui-dist from a CDN. NewHandler adds both routes; other routers call RegisterDocs. Neither route requires credentials.",
  },
  handler: {
    default: true,
    description:
      "Generate NewHandler; RegisterRoutes is always available for application-owned routers and middleware.",
  },
  "call-access": {
    default: false,
    description: "Pass the underlying *http.Request or *gin.Context to service methods, after context.Context.",
  },
  validate: {
    default: true,
    description: "Validate decoded request bodies and parameter constraints (requires models features.validation).",
  },
  "ignore-unknown-keys": {
    default: false,
    description: "Accept request JSON properties the models do not declare; false rejects them.",
  },
});

export const goServerOptionsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["module"],
  properties: {
    ...goHTTPOptionsSchemaProperties,
    package: { ...goHTTPOptionsSchemaProperties.package, default: "server" },
    "service-name": {
      type: "string",
      pattern: "^[A-Z][A-Za-z0-9_]*$",
      default: "Service",
      description: "Name of the service interface. Grouped output also generates embedded interfaces for each group.",
    },
    "handler-shape": {
      type: "string",
      enum: ["request-object", "params"],
      default: "request-object",
      description: "Service methods receive a typed request struct or individual path/query/header/body arguments.",
    },
    "max-body-size": {
      type: "integer",
      minimum: 1,
      maximum: 2147483647,
      default: 1048576,
      description: "Maximum request body size in bytes; larger bodies receive HTTP 413.",
    },
    "error-body": {
      type: "string",
      enum: ["json", "problem", "none"],
      default: "json",
      description:
        "Fallback error response: JSON {error}, RFC 9457 application/problem+json, or an empty body. Explicit service error bodies are preserved.",
    },
    "openapi-path": {
      type: "string",
      minLength: 1,
      description:
        "OpenAPI document of features.swagger-ui: a file the server reads on each request (relative to its working directory), or an http(s) URL it redirects to.",
    },
    "docs-route": {
      ...routeSchema,
      default: "/docs",
      description: "Path of the Swagger UI page (features.swagger-ui).",
    },
    "openapi-route": {
      ...routeSchema,
      default: "/openapi",
      description: "Path of the OpenAPI document (features.swagger-ui).",
    },
  },
};

export function effectiveGoVersion(irVersion: string, options: GoHTTPOptions, minimum: string): string {
  const requiredVersion = atLeastGo(irVersion, minimum) ? irVersion : minimum;
  const version = options["go-version"] ?? requiredVersion;
  if (!supportedGoVersion(version, minimum, irVersion)) {
    throw new Error(`go-version ${version} must be at least Go ${requiredVersion}.`);
  }
  return version;
}

export interface GoWireOptions {
  ignoreUnknown: boolean;
  validate: boolean;
  defaults: boolean;
  encodeDefaults: boolean;
  explicitNulls: boolean;
}

export function wireOptions(ctx: TargetContext, ir: GoIR): GoWireOptions {
  const hasValidation =
    ir.options.validation ||
    ir.declarations.some((decl) => (decl.kind === "struct" || decl.kind === "union") && decl.validation);
  const hasDefaults = ir.options.defaults || ir.declarations.some((decl) => decl.kind === "struct" && decl.defaults);
  return {
    ignoreUnknown: ctx.features.values["ignore-unknown-keys"],
    validate: hasValidation && ctx.features.values.validate,
    defaults: hasDefaults,
    encodeDefaults: ctx.features.values["encode-defaults"],
    explicitNulls: ctx.features.values["explicit-nulls"],
  };
}
