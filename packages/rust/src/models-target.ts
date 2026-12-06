import type { FileSpec, Target } from "@tspgen/core";
import { packageMetadata } from "./package-files.js";
import type { RustIR } from "./transform/index.js";

/** Built-in target emitting Rust models, shared runtime/JSON/HTTP/XML codecs, and optional Cargo package files. */
export const rustModelsTarget: Target<RustIR> = {
  name: "rust-models",
  kind: "models",
  language: "rust",
  files: (ir, ctx): FileSpec[] => {
    if (ctx.program.hasError()) throw new Error("Cannot generate Rust models; see the reported diagnostics.");
    const dir = ir.moduleDir;
    const files: FileSpec[] = [
      {
        path: `${dir}/mod.rs`,
        template: "rust/models-mod",
        data: { ir },
      },
      {
        path: `${dir}/runtime/mod.rs`,
        template: "rust/runtime/mod",
        data: { ir },
      },
      {
        path: `${dir}/runtime/error.rs`,
        template: "rust/runtime/error",
        data: { ir },
      },
      {
        path: `${dir}/runtime/optional.rs`,
        template: "rust/runtime/optional",
        data: { ir },
      },
      {
        path: `${dir}/runtime/numbers.rs`,
        template: "rust/runtime/numbers",
        data: { ir },
      },
      {
        path: `${dir}/runtime/http.rs`,
        template: "rust/runtime/http",
        data: { ir },
      },
      {
        path: `${dir}/types.rs`,
        template: "rust/types",
        data: { ir },
      },
    ];

    if (ir.uses.xml) {
      files.push({
        path: `${dir}/runtime/xml.rs`,
        template: "rust/runtime/xml",
        data: { ir },
      });
    }

    if (ir.apiVersions.length > 0) {
      files.push({
        path: `${dir}/api_version.rs`,
        template: "rust/api-version",
        data: { ir },
      });
    }

    // Submodules created by `@Rust.module(...)`
    const subMods = new Set<string>();
    for (const e of ir.enums) if (e.subModule) subMods.add(e.subModule);
    for (const e of ir.openEnums) if (e.subModule) subMods.add(e.subModule);
    for (const d of ir.discriminatedBases) if (d.subModule) subMods.add(d.subModule);
    for (const s of ir.structs) if (s.subModule) subMods.add(s.subModule);
    for (const u of ir.unions) if (u.subModule) subMods.add(u.subModule);
    for (const t of ir.tuples) if (t.subModule) subMods.add(t.subModule);

    for (const sub of [...subMods].toSorted()) {
      files.push({
        path: `${dir}/${sub}.rs`,
        template: "rust/submodule",
        data: { ir, subModule: sub },
      });
    }

    if (ctx.features.values["package-files"]) {
      files.push(...packageMetadata(ir, ctx));
    }

    return files;
  },
};
