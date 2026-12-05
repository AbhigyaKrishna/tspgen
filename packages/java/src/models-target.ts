import type { FileSpec, Target } from "@abhigyakrishna/tspgen-core";
import { packageMetadata } from "./package-files.js";
import type { JavaIR } from "./transform/index.js";

/** Built-in target emitting Java models, shared runtime/JSON/HTTP/XML codecs, operations, and optional package files. */
export const javaModelsTarget: Target<JavaIR> = {
  name: "java-models",
  kind: "models",
  language: "java",
  files: (ir, ctx): FileSpec[] => {
    if (ctx.program.hasError()) throw new Error("Cannot generate Java models; see the reported diagnostics.");
    const rt = ir.runtimePath;
    const files: FileSpec[] = [
      // Core runtime types (in <packageName>.runtime so they never collide with user model names)
      {
        path: `${rt}/ModelCheckException.java`,
        template: "java/file",
        data: { body: "java/runtime/model-check-exception", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/OptionalValue.java`,
        template: "java/file",
        data: { body: "java/runtime/optional-value", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/ModelCodec.java`,
        template: "java/file",
        data: { body: "java/runtime/model-codec", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/JVal.java`,
        template: "java/file",
        data: { body: "java/runtime/jval", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/ModelJson.java`,
        template: "java/file",
        data: {
          body: ir.serializer === "gson" ? "java/runtime/model-json-gson" : "java/runtime/model-json-jackson",
          packageName: ir.runtimePackage,
          ir,
        },
      },
      {
        path: `${rt}/ApiException.java`,
        template: "java/file",
        data: { body: "java/runtime/api-exception", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/ApiFile.java`,
        template: "java/file",
        data: { body: "java/runtime/api-file", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/Reply.java`,
        template: "java/file",
        data: { body: "java/runtime/reply", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/SseEvent.java`,
        template: "java/file",
        data: { body: "java/runtime/sse-event", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/ApiStream.java`,
        template: "java/file",
        data: { body: "java/runtime/api-stream", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/AuthScheme.java`,
        template: "java/file",
        data: { body: "java/runtime/auth-scheme", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/RequestContext.java`,
        template: "java/file",
        data: { body: "java/runtime/request-context", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/Authenticator.java`,
        template: "java/file",
        data: { body: "java/runtime/authenticator", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/RetryPolicy.java`,
        template: "java/file",
        data: { body: "java/runtime/retry-policy", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/SseReconnect.java`,
        template: "java/file",
        data: { body: "java/runtime/sse-reconnect", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/RequestConditions.java`,
        template: "java/file",
        data: { body: "java/runtime/request-conditions", packageName: ir.runtimePackage, ir },
      },
      {
        path: `${rt}/ApiHttp.java`,
        template: "java/file",
        data: { body: "java/runtime/api-http", packageName: ir.runtimePackage, ir },
      },
    ];

    if (ir.uses.xml) {
      files.push({
        path: `${rt}/XmlCodec.java`,
        template: "java/file",
        data: { body: "java/runtime/xml-codec", packageName: ir.runtimePackage, ir },
      });
    }

    if (ir.hasOperations) {
      files.push({
        path: `${rt}/Operations.java`,
        template: "java/file",
        data: { body: "java/runtime/operations", packageName: ir.runtimePackage, ir },
      });
    }

    if (ir.apiVersions.length > 0) {
      files.push({
        path: `${ir.packagePath}/ApiVersion.java`,
        template: "java/file",
        data: { body: "java/api-version", packageName: ir.packageName, ir },
      });
    }

    // One file per top-level generated declaration
    for (const e of ir.enums) {
      files.push({
        path: `${e.packagePath}/${e.name}.java`,
        template: "java/file",
        data: { body: "java/enum", packageName: e.packageName, ir, item: e },
      });
    }
    for (const e of ir.openEnums) {
      files.push({
        path: `${e.packagePath}/${e.name}.java`,
        template: "java/file",
        data: { body: "java/open-enum", packageName: e.packageName, ir, item: e },
      });
    }
    for (const iface of ir.interfaces) {
      files.push({
        path: `${iface.packagePath}/${iface.name}.java`,
        template: "java/file",
        data: { body: "java/interface", packageName: iface.packageName, ir, item: iface },
      });
    }
    for (const cls of ir.classes) {
      files.push({
        path: `${cls.packagePath}/${cls.name}.java`,
        template: "java/file",
        data: { body: "java/class", packageName: cls.packageName, ir, item: cls },
      });
    }
    for (const u of ir.unions) {
      files.push({
        path: `${u.packagePath}/${u.name}.java`,
        template: "java/file",
        data: { body: "java/union", packageName: u.packageName, ir, item: u },
      });
    }
    for (const t of ir.tuples) {
      files.push({
        path: `${t.packagePath}/${t.name}.java`,
        template: "java/file",
        data: { body: "java/tuple", packageName: t.packageName, ir, item: t },
      });
    }
    for (const f of ir.forms) {
      files.push({
        path: `${f.packagePath}/${f.name}.java`,
        template: "java/file",
        data: { body: "java/form", packageName: f.packageName, ir, item: f },
      });
    }

    if (ctx.features.values["package-files"]) {
      files.push(...packageMetadata(ir, ctx));
    }
    return files;
  },
};
