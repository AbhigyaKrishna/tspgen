import { resolve } from "node:path";
import type { ApiVersionOption, FileSpec, Target } from "@tspgen/core";
import {
  apiVersionOf,
  clientOptionsSchema,
  rustClientFeatures,
  rustModName,
  targetModule,
  type RustIR,
} from "@tspgen/rust";

const WS_RETURN =
  "Result<::tokio_tungstenite::WebSocketStream<::tokio_tungstenite::MaybeTlsStream<::tokio::net::TcpStream>>, ApiError>";

export default {
  name: "rust-reqwest-client",
  kind: "client",
  language: "rust",
  templates: resolve(import.meta.dirname, "../templates"),
  features: rustClientFeatures,
  optionsSchema: clientOptionsSchema("reqwest_client"),
  files: (ir, ctx): FileSpec[] => {
    const mod = targetModule(ir, ctx.options.module, ctx.options["models-path"], "reqwest_client");
    const apiVer = ctx.options["api-version"] as ApiVersionOption | undefined;
    const features = ctx.features.values;

    const serviceEntries = ir.services.map((service) => ({
      service,
      modName: rustModName(service.name, "client"),
      hasServers: features["server-url"] && service.servers.length > 0,
    }));

    const files: FileSpec[] = [
      {
        path: `${mod.dir}/mod.rs`,
        template: "rust-reqwest/mod",
        data: { ir, modelsPath: mod.modelsPath, serviceEntries },
      },
      {
        path: `${mod.dir}/transport.rs`,
        template: "rust-reqwest/transport",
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
        template: "rust/client/async-client",
        data: {
          ir,
          modelsPath: "super::models",
          service: entry.service,
          features,
          apiVersion: apiVer,
          apiVersionConst,
          transportStruct: "ReqwestTransport",
          nativeClientType: "::reqwest::Client",
          wsReturnType: WS_RETURN,
          serversMod: `${entry.modName}_servers`,
        },
      });
    }

    return files;
  },
} satisfies Target<RustIR>;
