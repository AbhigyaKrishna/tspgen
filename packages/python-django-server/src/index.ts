import { apiVersionOptionSchema, defineFeatures, type ApiVersionOption, type Target } from "@abhigyakrishna/tspgen-core";
import {
  apiVersionOf,
  groupsOf,
  orderedRoutes,
  packageFiles,
  packageOptionSchema,
  serviceFile,
  targetImports,
  targetPackage,
  type PyIR,
} from "@abhigyakrishna/tspgen-python";
import { resolve } from "node:path";
import { djangoRoute, djangoRouteParams } from "./routes.js";

export interface DjangoServerOptions {
  package?: string;
  "api-version"?: ApiVersionOption;
}

export const djangoServerOptionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    package: packageOptionSchema("server"),
    "api-version": apiVersionOptionSchema,
  },
} as const;

export const djangoServerFeatures = defineFeatures({
  opentelemetry: {
    default: false,
    description: "Trace each generated view with an OpenTelemetry server span named by its route (opentelemetry-api), continuing the propagated trace context.",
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
    const routes = orderedRoutes(ir, ctx.program, "Django", (op) =>
      op.webSocket ? "Django has no WebSocket support without Channels" : undefined);
    const apiVersion = options["api-version"];
    const entries = routes.map((r) => {
      const service = ir.services.find((s) => s.groups.includes(r.group))!;
      const version = apiVersion ? apiVersionOf(ir, service.id) : undefined;
      return { ...r, path: djangoRoute(r.route), params: djangoRouteParams(r.route), version };
    });
    return [
      serviceFile(ir, pkg.path, false),
      { path: `${pkg.path}/_views.py`, template: "python/file", data: { body: "django/views", modelsPackage: ir.packageName } },
      {
        path: `${pkg.path}/urls.py`,
        template: "python/file",
        data: { body: "django/urls", services: ir.services, imports: targetImports(ir), entries, apiVersion },
      },
      ...packageFiles(pkg, "Generated Django server.", [
        ...(groups.length ? [`from .service import ${groups.join(", ")}`] : []),
        "from .urls import urlpatterns",
        "",
        `__all__ = [${[...groups, "urlpatterns"].map((n) => JSON.stringify(n)).join(", ")}]`,
      ], ctx.features.values["py-typed"] !== false),
    ];
  },
};

export default djangoServerTarget;
export { djangoRoute, djangoRouteParams } from "./routes.js";
