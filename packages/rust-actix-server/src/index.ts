import { resolve } from "node:path";
import type { ApiVersionOption, FileSpec, Target } from "@tspgen/core";
import {
  apiVersionOf,
  groupsOf,
  mockFiles,
  orderedRoutes,
  routeSets,
  rustServerFeatures,
  serverOptionsSchema,
  serviceFiles,
  targetModule,
  validateSwaggerOptions,
  type RustIR,
} from "@tspgen/rust";

export default {
  name: "rust-actix-server",
  kind: "server",
  language: "rust",
  templates: resolve(import.meta.dirname, "../templates"),
  features: rustServerFeatures,
  optionsSchema: serverOptionsSchema("actix_server"),
  files: (ir, ctx): FileSpec[] => {
    const mod = targetModule(ir, ctx.options.module, ctx.options["models-path"], "actix_server");
    const childMod = { ...mod, modelsPath: "super::models" };
    const features = ctx.features.values;
    const maxBodySize = typeof ctx.options["max-body-size"] === "number" ? ctx.options["max-body-size"] : 1048576;
    const apiVer = ctx.options["api-version"] as ApiVersionOption | undefined;
    const routes = orderedRoutes(ir, ctx.program, "Actix", (op) =>
      op.webSocket ? "Actix Web target does not generate WebSocket routes; use @tspgen/rust-axum-server" : undefined,
    );
    const sets = routeSets(routes, ctx.program, "Actix");
    const groups = groupsOf(ir);
    const swagger = features["swagger-ui"] ? validateSwaggerOptions(ctx.options, routes) : undefined;

    const apiVersionsByService: Record<string, string | undefined> = {};
    for (const s of ir.services) {
      apiVersionsByService[s.id] = apiVersionOf(ir, s.id);
    }

    const files: FileSpec[] = [
      {
        path: `${mod.dir}/mod.rs`,
        template: "rust-actix/mod",
        data: { ir, modelsPath: mod.modelsPath, features },
      },
      ...serviceFiles(ir, childMod),
      {
        path: `${mod.dir}/dispatcher.rs`,
        template: "rust/server/dispatcher",
        data: {
          ir,
          modelsPath: "super::models",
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
        path: `${mod.dir}/app.rs`,
        template: "rust-actix/app",
        data: {
          ir,
          modelsPath: "super::models",
          groups,
          features,
        },
      },
    ];

    if (features.mocks) {
      files.push(...mockFiles(ir, childMod, ctx.program));
    }

    return files;
  },
} satisfies Target<RustIR>;
