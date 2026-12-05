import { resolve } from "node:path";
import { NoTarget } from "@typespec/compiler";
import { ensureRelativePrefix, relativeOutputPath, type TargetContext } from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic } from "../lib.js";
import { fileName, goName, validModule, validPackage, versionedModule, versionedPackage } from "../naming.js";
import type { GoIR, GoOperation } from "../transform/model.js";
import { effectiveGoVersion, type GoHTTPOptions } from "./options.js";

export interface OperationUnit {
  name: string;
  file: string;
  operations: GoOperation[];
}

export function operationUnits(ops: GoOperation[], ir: GoIR, grouping: GoHTTPOptions["grouping"]): OperationUnit[] {
  const units = new Map<string, OperationUnit>();
  for (const op of ops) {
    const key = grouping === "per-namespace" ? op.namespace || "Global" : op.group;
    const existing = units.get(key);
    if (existing) existing.operations.push(op);
    else units.set(key, { name: goName(key, ir.options.naming), file: fileName(key), operations: [op] });
  }
  const names = new Set<string>();
  for (const unit of units.values()) {
    if (names.has(unit.name)) throw new Error(`Operation grouping produces duplicate Go group ${unit.name}.`);
    names.add(unit.name);
  }
  return [...units.values()];
}

/** A target's options; `version: all` qualifies its package and module with the version. */
export function httpTargetOptions(ctx: TargetContext, defaultPackage: string): GoHTTPOptions {
  const options = ctx.options as unknown as GoHTTPOptions;
  const version = ctx.emitterOptions["all-versions"] as string | undefined;
  if (version === undefined) return options;
  const name = options.package ?? defaultPackage;
  return {
    ...options,
    package: versionedPackage(name, version),
    module: versionedModule(options.module, name, version),
  };
}

export function checkHTTPConfiguration(
  ir: GoIR,
  ctx: TargetContext,
  options: GoHTTPOptions,
  packageName: string,
  minimum: string,
): string {
  if (!validModule(options.module)) {
    reportDiagnostic(ctx.program, { code: "invalid-module", format: { name: options.module }, target: NoTarget });
  }
  if (!validPackage(packageName)) {
    reportDiagnostic(ctx.program, { code: "invalid-package", format: { name: packageName }, target: NoTarget });
  }
  if (options.module === ir.module) throw new Error("The HTTP module must differ from the models module.");
  const version = effectiveGoVersion(ir.options.goVersion, options, minimum);
  if (ctx.program.hasError()) throw new Error("Cannot generate a Go HTTP target; see the reported diagnostics.");
  return version;
}

export function modelsDirectory(ctx: TargetContext, kind: "client" | "server"): string {
  return ensureRelativePrefix(relativeOutputPath(resolve(ctx.outputDir, kind), resolve(ctx.modelsOutputDir, "models")));
}
