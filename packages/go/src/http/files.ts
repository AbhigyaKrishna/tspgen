import type { FileSpec, TargetContext } from "@abhigyakrishna/tspgen-core";
import { libraryRequirements, type GoModuleRequirement } from "../libraries.js";
import type { GoHTTPOptions } from "../options.js";
import { localModuleVersion, type GoIR } from "../transform.js";
import { modelsDirectory } from "./layout.js";

function formatModPath(dir: string): string {
  return /[\s"'`]/.test(dir) ? JSON.stringify(dir) : dir;
}

export function httpModuleFile(
  kind: "client" | "server",
  ir: GoIR,
  ctx: TargetContext,
  options: GoHTTPOptions,
  version: string,
  template = "go/dependent-mod",
  requires: GoModuleRequirement[] = [],
): FileSpec {
  return {
    path: `${kind}/go.mod`,
    template,
    data: {
      module: options.module,
      goVersion: version,
      modelsModule: ir.module,
      modelsVersion: localModuleVersion(ir.module),
      modelsDir: formatModPath(modelsDirectory(ctx, kind)),
      // The HTTP packages use the models' library types (decimal, uuid, civil) in their own declarations.
      requires: mergeRequirements([...libraryRequirements(ir.libraries), ...requires]),
    },
  };
}

/** README.md of a generated module (features.package-files). */
export function readmeFile(directory: string, title: string, kind: string, module: string, usage: string): FileSpec {
  return { path: `${directory}/README.md`, template: "go/readme", data: { title, kind, module, usage } };
}

function mergeRequirements(requires: GoModuleRequirement[]): GoModuleRequirement[] {
  return [...new Map(requires.map((item) => [item.module, item])).values()].toSorted((a, b) =>
    a.module.localeCompare(b.module),
  );
}
