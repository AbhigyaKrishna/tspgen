import { resolve } from "node:path";
import { NoTarget } from "@typespec/compiler";
import type { ApiVersionOption, FileSpec, Target } from "@tspgen/core";
import {
  apiVersionOf,
  clientOptionsSchema,
  reportDiagnostic,
  rustClientFeatures,
  rustModName,
  targetModule,
  type RustIR,
} from "@tspgen/rust";

export default {
  name: "rust-ureq-client",
  kind: "client",
  language: "rust",
  templates: resolve(import.meta.dirname, "../templates"),
  features: rustClientFeatures,
  optionsSchema: clientOptionsSchema("ureq_client"),
  files: (ir, ctx): FileSpec[] => {
    const mod = targetModule(ir, ctx.options.module, ctx.options["models-path"], "ureq_client");
    const apiVer = ctx.options["api-version"] as ApiVersionOption | undefined;
    const features = ctx.features.values;

    for (const svc of ir.services) {
      for (const grp of svc.groups) {
        for (const op of grp.operations) {
          if (op.webSocket) {
            reportDiagnostic(ctx.program, {
              code: "unsupported-operation",
              format: {
                id: op.id,
                reason: "ureq client does not support WebSocket operations; use @tspgen/rust-reqwest-client",
              },
              target: NoTarget,
            });
          }
        }
      }
    }

    const serviceEntries = ir.services.map((service) => ({
      service,
      modName: rustModName(service.name, "client"),
      hasServers: features["server-url"] && service.servers.length > 0,
    }));

    const files: FileSpec[] = [
      {
        path: `${mod.dir}/mod.rs`,
        template: "rust-ureq/mod",
        data: { ir, modelsPath: mod.modelsPath, serviceEntries },
      },
      {
        path: `${mod.dir}/transport.rs`,
        template: "rust-ureq/transport",
        data: { ir, modelsPath: "super::models" },
      },
    ];

    for (const entry of serviceEntries) {
      const apiVersionConst = apiVer ? apiVersionOf(ir, entry.service.id) : undefined;
      if (entry.hasServers) {
        files.push({
          path: `${mod.dir}/${entry.modName}_servers.rs`,
          template: "rust/client/servers",
          data: { ir, modelsPath: "super::models", service: entry.service },
        });
      }
      files.push({
        path: `${mod.dir}/${entry.modName}.rs`,
        template: "rust/client/sync-client",
        data: {
          ir,
          modelsPath: "super::models",
          service: entry.service,
          features,
          apiVersion: apiVer,
          apiVersionConst,
          transportStruct: "UreqTransport",
          nativeClientType: "::ureq::Agent",
          serversMod: `${entry.modName}_servers`,
        },
      });
    }

    return files;
  },
} satisfies Target<RustIR>;
