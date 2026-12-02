import type { GoServerTransport } from "@abhigyakrishna/tspgen-go";

export const GIN_MODULE = "github.com/gin-gonic/gin";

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
  reservedNames: ["escapedRoute", "pathValue", "pathRest", "openTelemetry", "ginContextKey", "otelGinWriter"],
  registerComment: "Configure the engine with UseEscapedPath = true before mounting these routes.",
  prelude: ["w, r := http.ResponseWriter(c.Writer), c.Request"],
  syncRequest: ["c.Request = r"],
  abort: ["c.Abort()"],
  record: (error) => [`_ = c.Error(${error})`, "c.Abort()"],
  routeParam: (key, rest) => `${rest ? "*" : ":"}${key}`,
  finishRoute: (path) => path,
  pathValue: (key, rest) => ({ expression: `${rest ? "pathRest" : "pathValue"}(c, ${JSON.stringify(key)})`, fallible: true }),
};
