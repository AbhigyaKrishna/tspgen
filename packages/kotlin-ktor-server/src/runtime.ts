import { NoTarget, type Program } from "@typespec/compiler";
import { reportDiagnostic, reportUnsupportedFeature, type ResolvedFeatures } from "@abhigyakrishna/tspgen-core";
import { kotlinString, type KotlinIR } from "@abhigyakrishna/tspgen-kotlin";
import type { KtorServerOptions } from "./options.js";

const TARGET_NAME = "@abhigyakrishna/tspgen-kotlin-ktor-server";

/** Response headers Ktor refuses to set by hand (UnsafeHeaderException); the event-stream writers own them. */
const WRITER_HEADERS = new Set(["content-type", "content-length", "transfer-encoding", "upgrade"]);

/** Module-wide settings of the generated server runtime code: features and flat options, resolved once. */
export interface ServerRuntime {
  /** `features.module`: `<Service>Module.kt` is emitted. */
  module: boolean;
  /** `features.errors`: `<Service>Errors.kt` is emitted. */
  errors: boolean;
  /** The module installs StatusPages (`features.module`, `features.errors` and `features.status-pages`). */
  statusPages: boolean;
  errorBody: "problem" | "none";
  ignoreUnknownKeys: boolean;
  encodeDefaults: boolean;
  explicitNulls: boolean;
  /** `features.opentelemetry`: the module installs KtorServerTelemetry. */
  openTelemetry: boolean;
  /** `sse-headers` entries as Kotlin string literals, in configured order. */
  sseHeaders: [string, string][];
}

export function serverRuntime(options: KtorServerOptions): ServerRuntime {
  const features = options.features;
  return {
    module: features.module,
    errors: features.errors,
    statusPages: features.module && features.errors && features["status-pages"],
    errorBody: options["error-body"] ?? "problem",
    ignoreUnknownKeys: features["ignore-unknown-keys"],
    encodeDefaults: features["encode-defaults"],
    explicitNulls: features["explicit-nulls"],
    openTelemetry: features.opentelemetry ?? false,
    sseHeaders: Object.entries(
      options["sse-headers"] ?? { "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
    ).map(([name, value]) => [kotlinString(name), kotlinString(value)]),
  };
}

function docsErrors(options: KtorServerOptions): string[] {
  if (!options.features["swagger-ui"]) return [];
  return [
    ...(options["openapi-path"] ? [] : ["features.swagger-ui needs openapi-path"]),
    ...((options["docs-path"] ?? "/docs") === (options["openapi-route"] ?? "/openapi")
      ? ["docs-path and openapi-route must differ"]
      : []),
  ];
}

/**
 * Option checks the JSON schema cannot express. `sse-headers` naming a writer-owned header is an error (the server
 * code is not emitted); `features.status-pages: true` set explicitly with `features.module: false` or
 * `features.errors: false` warns.
 */
export function checkRuntime(program: Program, options: KtorServerOptions, features: ResolvedFeatures): boolean {
  if (!options.features.module) {
    reportUnsupportedFeature(program, features, "status-pages", "features.module: false");
    reportUnsupportedFeature(program, features, "opentelemetry", "features.module: false");
    reportUnsupportedFeature(program, features, "mocks", "features.module: false");
  } else if (!options.features.errors)
    reportUnsupportedFeature(program, features, "status-pages", "features.errors: false");
  const owned = Object.keys(options["sse-headers"] ?? {}).filter((name) => WRITER_HEADERS.has(name.toLowerCase()));
  const swagger = docsErrors(options);
  if (owned.length === 0 && swagger.length === 0) return true;
  reportDiagnostic(program, {
    code: "invalid-target-options",
    format: {
      name: TARGET_NAME,
      errors: [
        ...owned.map((name) => `sse-headers.${name} is set by the event-stream writer; remove it`),
        ...swagger,
      ].join("; "),
    },
    target: NoTarget,
  });
  return false;
}

/**
 * `val serverJson`: Ktor's DefaultJson with the target's features and the models' serializers. The template prefixes
 * the `visibility` modifier (public by default: `features.module: false` users install it, maybe from another module).
 */
export function serverJsonLines(ir: KotlinIR, runtime: ServerRuntime): string[] {
  const module = ir.serializersModule
    ? ir.serializersModule.slice(ir.serializersModule.lastIndexOf(".") + 1)
    : undefined;
  return [
    "val serverJson: Json = Json(DefaultJson) {",
    `    encodeDefaults = ${runtime.encodeDefaults}`,
    ...(runtime.ignoreUnknownKeys ? ["    ignoreUnknownKeys = true"] : []),
    ...(runtime.explicitNulls ? [] : ["    explicitNulls = false"]),
    ...(module ? [`    serializersModule = ${module}`] : []),
    "}",
  ];
}
