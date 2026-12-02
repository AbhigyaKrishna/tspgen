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
import { fastapiHelpers } from "./helpers.js";

export interface FastApiServerOptions {
  package?: string;
  "api-version"?: ApiVersionOption;
}

export const fastapiServerOptionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    package: packageOptionSchema("server"),
    "api-version": apiVersionOptionSchema,
  },
} as const;

export const fastapiServerFeatures = defineFeatures({
  opentelemetry: {
    default: false,
    description: "create_app instruments its application with OpenTelemetry (opentelemetry-instrumentation-fastapi); routers from create_router are instrumented with the application you include them in.",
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
    const routes = orderedRoutes(ir, ctx.program, "FastAPI");
    const counts = new Map<string, number>();
    for (const r of routes) counts.set(r.op.id, (counts.get(r.op.id) ?? 0) + 1);
    const versions = Object.fromEntries(ir.services.map((s) => [s.id, apiVersionOf(ir, s.id)]));
    const apiVersion = options["api-version"];
    return [
      serviceFile(ir, pkg.path, true),
      {
        path: `${pkg.path}/routes.py`,
        template: "python/file",
        data: {
          body: "fastapi/routes",
          services: ir.services,
          routes: routes.map((r) => ({ ...r, routes: counts.get(r.op.id) ?? 1, version: apiVersion && versions[ir.services.find((s) => s.groups.includes(r.group))!.id] })),
          apiVersion,
          imports: targetImports(ir),
          title,
        },
      },
      ...packageFiles(pkg, "Generated FastAPI server.", [
        ...(groups.length ? [`from .service import ${groups.join(", ")}`] : []),
        "from .routes import create_app, create_router",
        "",
        `__all__ = [${[...groups, "create_app", "create_router"].map((n) => JSON.stringify(n)).join(", ")}]`,
      ], ctx.features.values["py-typed"] !== false),
    ];
  },
};

export default fastapiServerTarget;
export { fastapiHelpers } from "./helpers.js";
