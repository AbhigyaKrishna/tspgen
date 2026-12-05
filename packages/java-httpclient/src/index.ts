import { resolve } from "node:path";
import type { ApiVersionOption, FileSpec, Target } from "@abhigyakrishna/tspgen-core";
import {
  apiVersionOf,
  clientOptionsSchema,
  javaClientFeatures,
  targetPackage,
  type JavaIR,
} from "@abhigyakrishna/tspgen-java";

export default {
  name: "java-httpclient",
  kind: "client",
  language: "java",
  templates: resolve(import.meta.dirname, "../templates"),
  features: javaClientFeatures,
  optionsSchema: clientOptionsSchema("client"),
  files: (ir, ctx): FileSpec[] => {
    const pkg = targetPackage(ir, ctx.options.package, "client");
    const apiVer = ctx.options["api-version"] as ApiVersionOption | undefined;
    const features = ctx.features.values;

    const files: FileSpec[] = [
      {
        path: `${pkg.path}/ClientBase.java`,
        template: "java/file",
        data: { body: "java/client/base", packageName: pkg.name, ir, features },
      },
      {
        path: `${pkg.path}/JdkHttpTransport.java`,
        template: "java/file",
        data: { body: "java-httpclient/transport", packageName: pkg.name, ir },
      },
    ];

    for (const service of ir.services) {
      const apiVersionConst = apiVer ? apiVersionOf(ir, service.id) : undefined;
      if (features["server-url"] !== false && service.servers.length > 0) {
        files.push({
          path: `${pkg.path}/${service.name}Servers.java`,
          template: "java/file",
          data: { body: "java/client/servers", packageName: pkg.name, ir, service },
        });
      }
      files.push({
        path: `${pkg.path}/${service.name}Client.java`,
        template: "java/file",
        data: {
          body: "java/client/service-client",
          packageName: pkg.name,
          ir,
          service,
          features,
          apiVersionConst,
          transportClass: "JdkHttpTransport",
          nativeClientType: "java.net.http.HttpClient",
        },
      });
      for (const group of service.groups) {
        files.push({
          path: `${pkg.path}/${group.name}Client.java`,
          template: "java/file",
          data: {
            body: "java/client/group",
            packageName: pkg.name,
            ir,
            service,
            group,
            features,
            apiVersion: apiVer,
            apiVersionConst,
            transportClass: "JdkHttpTransport",
            wsReturnType: "java.util.concurrent.CompletableFuture<java.net.http.WebSocket>",
            wsListenerType: "java.net.http.WebSocket.Listener",
          },
        });
      }
    }
    return files;
  },
} satisfies Target<JavaIR>;
