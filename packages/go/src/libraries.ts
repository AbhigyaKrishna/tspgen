/** A third-party Go module a generated module requires. */
export interface GoModuleRequirement {
  module: string;
  version: string;
}

/**
 * Optional third-party libraries generated code can use, by import path. Each is opt-in through an option or
 * feature; generated go.mod files require a library only when the generated code imports it.
 */
export const GO_LIBRARIES: Record<string, GoModuleRequirement> = {
  "github.com/shopspring/decimal": { module: "github.com/shopspring/decimal", version: "v1.4.0" },
  "github.com/google/uuid": { module: "github.com/google/uuid", version: "v1.6.0" },
  "github.com/golang-sql/civil": {
    module: "github.com/golang-sql/civil",
    version: "v0.0.0-20220223132316-b832511892a9",
  },
  "github.com/coder/websocket": { module: "github.com/coder/websocket", version: "v1.8.15" },
  "go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp": {
    module: "go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp",
    version: "v0.72.0",
  },
};

/** Go release the OpenTelemetry instrumentation (otelhttp) needs. */
export const OPENTELEMETRY_GO_VERSION = "1.26";
export const OTELHTTP_IMPORT = "go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp";

/** Requirements of the libraries among `imports`, sorted by module. */
export function libraryRequirements(imports: Iterable<string>): GoModuleRequirement[] {
  const modules = new Map<string, GoModuleRequirement>();
  for (const path of imports) {
    const library = GO_LIBRARIES[path];
    if (library) modules.set(library.module, library);
  }
  return [...modules.values()].toSorted((a, b) => a.module.localeCompare(b.module));
}
