import type { GoServerRoute, GoServerTransport } from "@abhigyakrishna/tspgen-go";

export const GIN_MODULE = "github.com/gin-gonic/gin";

/** Gin panics when a catch-all and another route of the same method share its place. */
function catchAllConflict(first: GoServerRoute, second: GoServerRoute): boolean {
  if (first.op.verb !== second.op.verb) return false;
  const [a, b] = [first.path.split("/"), second.path.split("/")];
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    if (a[index].startsWith("*") || b[index].startsWith("*")) return true;
    if (a[index] !== b[index]) return false;
  }
  return false;
}

/** Gin: :name and *name wildcards matched on the escaped path; failures are also recorded in Context.Errors. */
export const ginTransport: GoServerTransport = {
  name: "Gin",
  minimumVersion: "1.25.0",
  dependencies: [GIN_MODULE],
  routerType: "gin.IRoutes",
  callType: "*gin.Context",
  call: "c",
  handlerTemplate: "gin/handler",
  runtimeTemplate: "gin/runtime",
  moduleTemplate: "gin/mod",
  imports: ["net/url", GIN_MODULE],
  reservedNames: [
    "escapedRoute",
    "pathValue",
    "pathRest",
    "pathSegment",
    "openTelemetry",
    "ginContextKey",
    "otelGinWriter",
  ],
  registerComment: "Configure the engine with UseEscapedPath = true before mounting these routes.",
  prelude: ["w, r := http.ResponseWriter(c.Writer), c.Request"],
  syncRequest: ["c.Request = r"],
  abort: ["c.Abort()"],
  record: (error) => [`_ = c.Error(${error})`, "c.Abort()"],
  routeParam: (key, rest) => `${rest ? "*" : ":"}${key}`,
  finishRoute: (path) => path,
  pathValue: (key, rest) => ({
    expression: `${rest ? "pathRest" : "pathValue"}(c, ${JSON.stringify(key)})`,
    fallible: true,
  }),
  pathSegment: (key, rest) => `pathSegment(c, ${JSON.stringify(key)}, ${rest})`,
  conflicts: catchAllConflict,
};
