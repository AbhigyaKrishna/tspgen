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
} from "@abhigyakrishna/tspgen-python";
import { djangoRoute, djangoRouteParams } from "./routes.js";

export interface DjangoServerOptions extends SwaggerOptions {
  package?: string;
  "api-version"?: ApiVersionOption;
}

export const djangoServerOptionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    package: packageOptionSchema("server"),
    "api-version": apiVersionOptionSchema,
    ...swaggerOptionSchemas,
  },
} as const;

export const djangoServerFeatures = defineFeatures({
  "swagger-ui": {
    default: false,
    description:
      "urlpatterns also serves a Swagger UI page and the OpenAPI document (option openapi-path, required). No authentication is asked for.",
  },
  mocks: {
    default: false,
    description:
      "Emit mocks.py (services answering with sample values) and __main__.py, a runnable entry point serving them (python -m <package>).",
  },
  opentelemetry: {
    default: false,
    description:
      "Trace each generated view with an OpenTelemetry server span named by its route (opentelemetry-api), continuing the propagated trace context.",
  },
});

export const djangoServerTarget: Target<PyIR> = {
  name: "@abhigyakrishna/tspgen-python-django-server",
  kind: "server",
  language: "python",
  templates: resolve(import.meta.dirname, "../templates"),
  optionsSchema: djangoServerOptionsSchema,
  features: djangoServerFeatures,
  files: (ir, ctx) => {
    const options = ctx.options as DjangoServerOptions;
    const pkg = targetPackage(ir, options.package, "server");
    const groups = groupsOf(ir).map((g) => `${g.name}Service`);
    const sets = routeSets(
      orderedRoutes(ir, ctx.program, "Django", (op) =>
        op.webSocket ? "Django has no WebSocket support without Channels" : undefined,
      ),
      ctx.program,
      "Django",
    );
    const routes = sets.flat();
    const shared = sets.some((set) => set.length > 1);
    const apiVersion = options["api-version"];
    const entries = routes.map((r) => {
      const service = ir.services.find((s) => s.groups.includes(r.group))!;
      const version = apiVersion ? apiVersionOf(ir, service.id) : undefined;
      return { ...r, path: djangoRoute(r.route), params: djangoRouteParams(r.route), version, ...negotiated(r.op) };
    });
    return [
      serviceFile(ir, pkg.path, false),
      {
        path: `${pkg.path}/_views.py`,
        template: "python/file",
        data: { body: "django/views", modelsPackage: ir.packageName, shared },
      },
      {
        path: `${pkg.path}/urls.py`,
        template: "python/file",
        data: { body: "django/urls", services: ir.services, imports: targetImports(ir), entries, apiVersion, shared },
      },
      ...(ctx.features.values["swagger-ui"]
        ? swaggerFiles(pkg, options, ir.services[0]?.name ?? "API", routes, false)
        : []),
      ...(ctx.features.values.mocks && groups.length ? mockFiles(ir, pkg, ctx.program, false, "django/main") : []),
      ...packageFiles(
        pkg,
        "Generated Django server.",
        [
          ...(groups.length ? [`from .service import ${groups.join(", ")}`] : []),
          "from .urls import urlpatterns",
          "",
          `__all__ = [${[...groups, "urlpatterns"].map((n) => JSON.stringify(n)).join(", ")}]`,
        ],
        ctx.features.values["py-typed"],
      ),
    ];
  },
};

export default djangoServerTarget;
export { djangoRoute, djangoRouteParams } from "./routes.js";
