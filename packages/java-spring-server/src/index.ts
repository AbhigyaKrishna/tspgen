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

const WS_SESSION = "org.springframework.web.socket.WebSocketSession";

export default {
  name: "java-spring-server",
  kind: "server",
  language: "java",
  templates: resolve(import.meta.dirname, "../templates"),
  features: javaServerFeatures,
  optionsSchema: serverOptionsSchema("spring"),
  files: (ir, ctx): FileSpec[] => {
    const pkg = targetPackage(ir, ctx.options.package, "spring");
    const features = ctx.features.values;
    const maxBodySize = typeof ctx.options["max-body-size"] === "number" ? ctx.options["max-body-size"] : 1048576;
    const apiVer = ctx.options["api-version"] as ApiVersionOption | undefined;
    const routes = orderedRoutes(ir, ctx.program, "Spring");
    const sets = routeSets(routes, ctx.program, "Spring");
    const wsRoutes = routes.filter((r) => r.op.webSocket);
    const groups = groupsOf(ir);
    const swagger = features["swagger-ui"] === true
      ? validateSwaggerOptions(ctx.options as SwaggerOptions, routes)
      : undefined;

    const apiVersionsByService: Record<string, string | undefined> = {};
    for (const s of ir.services) {
      apiVersionsByService[s.id] = apiVersionOf(ir, s.id);
    }

    const controllerName = ir.services.length === 1 ? `${ir.services[0]!.name}Controller` : "ApiController";

    const files: FileSpec[] = [
      ...serviceFiles(ir, pkg, WS_SESSION),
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
        path: `${pkg.path}/${controllerName}.java`,
        template: "java/file",
        data: {
          body: "java-spring/controller",
          packageName: pkg.name,
          ir,
          groups,
          controllerName,
        },
      },
    ];

    if (wsRoutes.length > 0) {
      const wsName = ir.services.length === 1 ? `${ir.services[0]!.name}WebSocketConfig` : "ApiWebSocketConfig";
      files.push({
        path: `${pkg.path}/${wsName}.java`,
        template: "java/file",
        data: {
          body: "java-spring/websocket",
          packageName: pkg.name,
          ir,
          groups,
          wsRoutes,
          wsName,
        },
      });
    }

    if (features.mocks === true) {
      files.push(...mockFiles(ir, pkg, ctx.program, WS_SESSION));
    }

    return files;
  },
} satisfies Target<JavaIR>;
