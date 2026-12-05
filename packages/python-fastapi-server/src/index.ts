import { resolve } from "node:path";
import {
  apiVersionOptionSchema,
  defineFeatures,
  type ApiVersionOption,
  type Target,
} from "@abhigyakrishna/tspgen-core";
import {
  apiVersionOf,
  groupsOf,
  mockFiles,
  negotiated,
  orderedRoutes,
  packageFiles,
  packageOptionSchema,
  routeSets,
  serviceFile,
  targetImports,
  swaggerFiles,
  swaggerOptionSchemas,
  targetPackage,
  type PyIR,
  type SwaggerOptions,
  type ServerRoute,
} from "@abhigyakrishna/tspgen-python";
import { fastapiHelpers } from "./helpers.js";

export interface FastApiServerOptions extends SwaggerOptions {
  package?: string;
  "api-version"?: ApiVersionOption;
  "max-body-size"?: number;
}

export const fastapiServerOptionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    package: packageOptionSchema("server"),
    "api-version": apiVersionOptionSchema,
    ...swaggerOptionSchemas,
    "max-body-size": {
      type: "integer",
      minimum: 1,
      default: 1048576,
      description: "Maximum size in bytes of a request body that is not streamed; larger bodies receive HTTP 413.",
    },
  },
} as const;

export const fastapiServerFeatures = defineFeatures({
  "swagger-ui": {
    default: false,
    description:
      "create_app serves a Swagger UI page and the OpenAPI document (option openapi-path, by default the one FastAPI generates) instead of FastAPI's own /docs, /redoc and /openapi.json; docs_router serves them elsewhere. No authentication is asked for.",
  },
  mocks: {
    default: false,
    description:
      "Emit mocks.py (services answering with sample values) and __main__.py, a runnable entry point serving them (python -m <package>).",
  },
  opentelemetry: {
    default: false,
    description:
      "create_app instruments its application with OpenTelemetry (opentelemetry-instrumentation-fastapi); routers from create_router are instrumented with the application you include them in.",
  },
});

export const fastapiServerTarget: Target<PyIR> = {
  name: "@abhigyakrishna/tspgen-python-fastapi-server",
  kind: "server",
  language: "python",
  templates: resolve(import.meta.dirname, "../templates"),
  helpers: { fastapi: fastapiHelpers },
  optionsSchema: fastapiServerOptionsSchema,
  features: fastapiServerFeatures,
  files: (ir, ctx) => {
    const options = ctx.options as FastApiServerOptions;
    const pkg = targetPackage(ir, options.package, "server");
    const groups = groupsOf(ir).map((g) => `${g.name}Service`);
    const title = ir.services[0]?.name ?? "API";
    const versions = Object.fromEntries(ir.services.map((s) => [s.id, apiVersionOf(ir, s.id)]));
    const apiVersion = options["api-version"];
    const sets = routeSets(orderedRoutes(ir, ctx.program, "FastAPI"), ctx.program, "FastAPI");
    const versionOf = (r: ServerRoute) =>
      apiVersion && versions[ir.services.find((s) => s.groups.includes(r.group))!.id];
    const shapeOf = (r: ServerRoute) => r.route.map((p) => (p.kind === "literal" ? p.text : "{}")).join("");
    // A GET route answers HEAD requests unless an operation declares that HEAD route.
    const heads = new Set(
      sets
        .flat()
        .filter((r) => r.op.verb === "head")
        .map(shapeOf),
    );
    const routes = sets
      .flat()
      .map((r) => ({ ...r, version: versionOf(r), autoHead: r.op.verb === "get" && !heads.has(shapeOf(r)) }));
    return [
      serviceFile(ir, pkg.path, true),
      {
        path: `${pkg.path}/routes.py`,
        template: "python/file",
        data: {
          body: "fastapi/routes",
          services: ir.services,
          routes,
          sets: sets.map((set) =>
            set.map((r) => ({
              ...r,
              ...negotiated(r.op),
              names: r.route.flatMap((p) => (p.kind === "param" ? [p.text] : [])),
            })),
          ),
          apiVersion,
          maxBodySize: options["max-body-size"] ?? 1048576,
          imports: targetImports(ir),
          title,
        },
      },
      ...(ctx.features.values["swagger-ui"] ? swaggerFiles(pkg, options, title, sets.flat(), true) : []),
      ...(ctx.features.values.mocks && groups.length ? mockFiles(ir, pkg, ctx.program, true, "fastapi/main") : []),
      ...packageFiles(
        pkg,
        "Generated FastAPI server.",
        [
          ...(groups.length ? [`from .service import ${groups.join(", ")}`] : []),
          "from .routes import create_app, create_router",
          "",
          `__all__ = [${[...groups, "create_app", "create_router"].map((n) => JSON.stringify(n)).join(", ")}]`,
        ],
        ctx.features.values["py-typed"],
      ),
    ];
  },
};

export default fastapiServerTarget;
export { fastapiHelpers } from "./helpers.js";
