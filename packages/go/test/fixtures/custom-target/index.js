// A Go server target outside this repository needs only a transport and two templates; the shared server kit of
// @abhigyakrishna/tspgen-go does the rest. This one serves any mux with Go 1.22 patterns through a small interface.
import { goServerFeatures, goServerOptionsSchema, MINIMUM_GO_VERSION, planServerFiles } from "@abhigyakrishna/tspgen-go";
import { resolve } from "node:path";

const transport = {
  name: "Custom",
  minimumVersion: MINIMUM_GO_VERSION,
  dependencies: [],
  routerType: "Router",
  callType: "*http.Request",
  call: "r",
  handlerTemplate: "custom/handler",
  runtimeTemplate: "custom/runtime",
  moduleTemplate: "go/dependent-mod",
  imports: [],
  reservedNames: ["Router"],
  prelude: [],
  abort: [],
  record: () => [],
  routeParam: (key, rest) => `{${key}${rest ? "..." : ""}}`,
  finishRoute: (path) => (path.endsWith("/") ? `${path}{$}` : path),
  pathValue: (key) => ({ expression: `r.PathValue(${JSON.stringify(key)})`, fallible: false }),
};

export default {
  name: "custom-go-server",
  kind: "server",
  language: "go",
  templates: resolve(import.meta.dirname, "templates"),
  optionsSchema: goServerOptionsSchema,
  features: goServerFeatures,
  files: (ir, ctx) => planServerFiles(ir, ctx, transport),
};
