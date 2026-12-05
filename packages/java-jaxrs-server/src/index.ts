import { resolve } from "node:path";
import type { ApiVersionOption, FileSpec, Target } from "@abhigyakrishna/tspgen-core";
import {
  apiVersionOf,
  groupsOf,
  javaServerFeatures,
  mockFiles,
  orderedRoutes,
  routeSets,
  serverOptionsSchema,
  serviceFiles,
  targetPackage,
  validateSwaggerOptions,
  type JavaIR,
  type SwaggerOptions,
} from "@abhigyakrishna/tspgen-java";

export default {
  name: "java-jaxrs-server",
  kind: "server",
  language: "java",
  templates: resolve(import.meta.dirname, "../templates"),
  features: javaServerFeatures,
  optionsSchema: serverOptionsSchema("jaxrs"),
  files: (ir, ctx): FileSpec[] => {
    const pkg = targetPackage(ir, ctx.options.package, "jaxrs");
    const features = ctx.features.values;
    const maxBodySize = typeof ctx.options["max-body-size"] === "number" ? ctx.options["max-body-size"] : 1048576;
    const apiVer = ctx.options["api-version"] as ApiVersionOption | undefined;
    const routes = orderedRoutes(ir, ctx.program, "JAX-RS", (op) =>
      op.webSocket ? "JAX-RS does not serve WebSocket upgrades" : undefined,
    );
    const sets = routeSets(routes, ctx.program, "JAX-RS");
    const groups = groupsOf(ir);
    const swagger = features["swagger-ui"] === true
      ? validateSwaggerOptions(ctx.options as SwaggerOptions, routes)
      : undefined;

    const apiVersionsByService: Record<string, string | undefined> = {};
    for (const s of ir.services) {
      apiVersionsByService[s.id] = apiVersionOf(ir, s.id);
    }

    const stem = ir.services.length === 1 ? ir.services[0]!.name : "Api";
    const resourceName = `${stem}Resource`;
    const appName = `${stem}Application`;

    const files: FileSpec[] = [
      ...serviceFiles(ir, pkg),
      {
        path: `${pkg.path}/ApiDispatcher.java`,
        template: "java/file",
        data: {
          body: "java/server/dispatcher",
          packageName: pkg.name,
          ir,
          groups,
          routeSets: sets,
          maxBodySize,
          apiVersion: apiVer,
          apiVersionsByService,
          features,
          swagger,
        },
      },
      {
        path: `${pkg.path}/${resourceName}.java`,
        template: "java/file",
        data: {
          body: "java-jaxrs/resource",
          packageName: pkg.name,
          ir,
          groups,
          resourceName,
        },
      },
      {
        path: `${pkg.path}/${appName}.java`,
        template: "java/file",
        data: {
          body: "java-jaxrs/application",
          packageName: pkg.name,
          ir,
          groups,
          resourceName,
          appName,
        },
      },
    ];

    if (features.mocks === true) {
      files.push(...mockFiles(ir, pkg, ctx.program));
    }

    return files;
  },
} satisfies Target<JavaIR>;
