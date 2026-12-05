import {
  apiVersionOptionSchema,
  defineFeatures,
  type ApiVersionOption,
  type MovedOptions,
} from "@abhigyakrishna/tspgen-core";

export const ktorServerFeatures = defineFeatures({
  module: { default: true, description: "<Service>Module.kt: content negotiation, StatusPages and routing." },
  auth: {
    default: true,
    description:
      "Wrap routes in authenticate(...) per the operations' @useAuth (off: only the authenticate/wrap meta keys).",
  },
  "call-access": { default: false, description: "Pass the ApplicationCall to handlers." },
  "nest-routes": {
    default: false,
    description: "Nest each route function under its operations' common path prefix (dsl style).",
  },
  "status-pages": {
    default: true,
    description:
      "The module installs StatusPages with <svc>Errors(); false: call <svc>Errors() inside your own install(StatusPages).",
  },
  "ignore-unknown-keys": {
    default: false,
    description: "Accept request JSON with keys the models don't declare (false: 400).",
  },
  "encode-defaults": {
    default: false,
    description:
      "Write optional properties equal to their default (unset ones as null) in responses and events; required ones are always written.",
  },
  errors: {
    default: true,
    description:
      "<Service>Errors.kt: StatusPagesConfig.<svc>Errors(). false: not emitted and the module installs no StatusPages; classify errors with serverErrorOf() in your own.",
  },
  "sse-resume": {
    default: false,
    description:
      "Server-sent event operations take a trailing lastEventId: String? parameter (the Last-Event-ID request header), and a single typed event stream returns Flow<SseEnvelope<Events>>, whose id and retry are sent as id: and retry:.",
  },
  mocks: {
    default: false,
    description:
      "Generate Mock<Service> classes answering every operation with sample values and a runnable <Service>MockServer.kt (io.ktor:ktor-server-cio; needs features.module).",
  },
  "swagger-ui": {
    default: false,
    description:
      "Generate <Service>Docs.kt, routes serving the OpenAPI document of openapi-path and a Swagger UI page (loaded from a CDN); the module mounts them.",
  },
  opentelemetry: {
    default: false,
    description:
      "The module installs the OpenTelemetry Ktor server instrumentation (KtorServerTelemetry, io.opentelemetry.instrumentation:opentelemetry-ktor-3.0) with its openTelemetry parameter (default GlobalOpenTelemetry.get()); needs features.module.",
  },
  "explicit-nulls": {
    default: true,
    description:
      "serverJson writes null properties as null (kotlinx's explicitNulls); false: omits them (a required-but-nullable property included, which clients expecting the key, e.g. the generated TypeScript types, may not accept) and reads absent nullable ones as null.",
  },
});

export type KtorServerFeatures = Record<keyof typeof ktorServerFeatures.defs, boolean>;

/** Ktor server option keys moved in 0.2.0. */
export const ktorServerMovedOptions: MovedOptions = {
  module: "features.module",
  "generate-auth": "features.auth",
  "call-access": "features.call-access",
  "nest-routes": "features.nest-routes",
};

export interface KtorServerOptions {
  "routing-style": string;
  grouping: "per-interface" | "per-namespace" | "single-file";
  "handler-shape": "params" | "request-object";
  "service-suffix": string;
  multipart: "buffered" | "streaming" | "raw";
  "max-upload-size": number;
  "auth-providers": Record<string, string>;
  sse: "text-writer" | "plugin";
  package?: string;
  "error-body": "problem" | "none";
  "sse-headers": Record<string, string>;
  /** Versioned services: answer 400 to requests whose header/query value is not the served version (absent: no check). */
  "api-version"?: ApiVersionOption;
  "openapi-path"?: string;
  "docs-path": string;
  "openapi-route": string;
  /** On/off gates; every key is filled from its default. */
  features: KtorServerFeatures;
}

export const ktorServerOptionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    "routing-style": {
      type: "string",
      default: "dsl",
      description: "dsl | resources | a style registered by a plugin",
    },
    grouping: {
      type: "string",
      enum: ["per-interface", "per-namespace", "single-file"],
      default: "per-interface",
      description:
        "How operations are grouped into service interfaces and route files: per-interface (default, one per TypeSpec interface), per-namespace (one per enclosing namespace) or single-file (every operation in one).",
    },
    "handler-shape": {
      type: "string",
      enum: ["params", "request-object"],
      default: "params",
      description:
        "Shape of generated service methods' parameters: params (default, one Kotlin parameter per path/query/header/body field) or request-object (the operation's fields bundled into one generated <Op>Request data class parameter).",
    },
    "service-suffix": { type: "string", default: "Service", description: 'Service interface suffix (e.g. "Api").' },
    multipart: {
      type: "string",
      enum: ["buffered", "streaming", "raw"],
      default: "buffered",
      description:
        'How multipart and file bodies reach the service: buffered (HttpFile / request class), streaming (Flow of parts / ByteReadChannel) or raw (MultiPartData / ByteReadChannel); per operation via @meta("kotlin:ktor-server", #{ multipart }).',
    },
    "max-upload-size": {
      type: "integer",
      minimum: 1,
      default: 52428800,
      description:
        'Largest multipart part and buffered file body, in bytes (default 50 MiB, Ktor\'s formFieldLimit); larger ones answer 413. Per operation via @meta("kotlin:ktor-server", #{ maxUploadSize }).',
    },
    "auth-providers": {
      type: "object",
      additionalProperties: { type: "string", minLength: 1 },
      default: {},
      description:
        'Auth scheme id → Kotlin expression naming its Ktor authentication provider (e.g. { BearerAuth: "JWT_AUTH" }); unmapped ids are used as string literals.',
    },
    sse: {
      type: "string",
      enum: ["text-writer", "plugin"],
      default: "text-writer",
      description:
        'How server-sent event streams are written: text-writer (respondBytesWriter, no extra dependency) or plugin (the ktor-server-sse plugin, installed by the module); per operation via @meta("kotlin:ktor-server", #{ sse }).',
    },
    package: { type: "string", description: 'Server package (default "<package>.server").' },
    "error-body": {
      type: "string",
      enum: ["problem", "none"],
      default: "problem",
      description:
        "Default responder of <svc>Errors() for errors without a declared body (unmapped ApiException, 400, 413, 415): problem (RFC 9457 application/problem+json) or none (status only).",
    },
    "api-version": apiVersionOptionSchema,
    "openapi-path": {
      type: "string",
      minLength: 1,
      description:
        "features.swagger-ui: the OpenAPI document, a file path read on each request or an http(s) URL the docs page loads.",
    },
    "docs-path": {
      type: "string",
      pattern: "^(/[A-Za-z0-9._~-]+)+$",
      default: "/docs",
      description: "features.swagger-ui: path of the Swagger UI page.",
    },
    "openapi-route": {
      type: "string",
      pattern: "^(/[A-Za-z0-9._~-]+)+$",
      default: "/openapi",
      description: "features.swagger-ui: path of the OpenAPI document.",
    },
    "sse-headers": {
      type: "object",
      propertyNames: { pattern: "^[!#$%&'*+.^_`|~0-9A-Za-z-]+$" },
      additionalProperties: { type: "string", pattern: "^[^\\r\\n]*$" },
      default: { "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
      description:
        "Headers set on every event-stream response (both sse modes); a configured map replaces the default, {} sets none.",
    },
  },
};
