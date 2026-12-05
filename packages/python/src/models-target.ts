import type { FileSpec, Target } from "@abhigyakrishna/tspgen-core";
import { packageMetadata } from "./package-files.js";
import type { PyIR } from "./transform/index.js";

/**
 * `__init__.py` files of the packages enclosing a dotted package. Not written by the built-in targets: parents of a
 * dotted package stay namespace packages (PEP 420), so models, clients and servers may share a parent from
 * different output directories. Available to custom targets.
 *
 * `__init__.py` files of the packages enclosing a dotted package (`a.b.c` → `a/__init__.py`, `a/b/__init__.py`). */
export function parentPackages(packagePath: string, title: string): FileSpec[] {
  const parts = packagePath.split("/");
  return parts.slice(0, -1).map((_, i) => ({
    path: `${parts.slice(0, i + 1).join("/")}/__init__.py`,
    template: "python/file",
    data: { body: "python/init", title, imports: [] },
  }));
}

export const pythonModelsTarget: Target<PyIR> = {
  name: "python-models",
  kind: "models",
  language: "python",
  files: (ir, ctx): FileSpec[] => {
    if (ctx.program.hasError()) throw new Error("Cannot generate Python models; see the reported diagnostics.");
    const dir = ir.packagePath;
    const exports = [
      ...ir.apiVersions.map((v) => v.name),
      ...ir.enums.map((e) => e.name),
      ...ir.classes.map((c) => c.name),
      ...ir.forms.map((f) => f.name),
      ...ir.aliases.map((a) => a.name),
    ];
    const files: FileSpec[] = [
      { path: `${dir}/_runtime.py`, template: "python/file", data: { body: "python/runtime", uses: ir.uses } },
      { path: `${dir}/models.py`, template: "python/file", data: { body: "python/models", ...ir, exports } },
      { path: `${dir}/api.py`, template: "python/file", data: { body: "python/api", uses: ir.uses } },
      {
        path: `${dir}/__init__.py`,
        template: "python/file",
        data: {
          body: "python/init",
          title: "Generated models.",
          imports: ["from .models import *  # noqa: F401,F403", "from .models import __all__ as __all__"],
        },
      },
    ];
    if (ir.hasOperations)
      files.push({
        path: `${dir}/operations.py`,
        template: "python/file",
        data: { body: "python/operations", services: ir.services, uses: ir.uses },
      });
    if (ir.uses.xml)
      files.push({
        path: `${dir}/_xml.py`,
        template: "python/file",
        data: { body: "python/xml", xmlModels: ir.xmlModels, xmlPrefixes: ir.xmlPrefixes, extra: ir.extra },
      });
    if (ctx.features.values["package-files"]) files.push(...packageMetadata(ir, ctx));
    if (ctx.features.values["py-typed"]) files.push({ path: `${dir}/py.typed`, template: "python/empty", data: {} });
    return files;
  },
};
