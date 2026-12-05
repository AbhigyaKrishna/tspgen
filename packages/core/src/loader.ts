import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TYPESCRIPT = new Set([".ts", ".mts", ".cts"]);

/** Node's built-in type stripping: "strip" | "transform" when available (Node >= 22.18 / 23.6), else false. */
function nodeTypeScript(): string | false {
  return (process.features as { typescript?: string | false }).typescript ?? false;
}

function resolveConditionTarget(target: unknown): string | undefined {
  if (typeof target === "string") return target;
  if (!target || typeof target !== "object" || Array.isArray(target)) return undefined;
  const obj = target as Record<string, unknown>;
  for (const key of ["import", "node", "default"]) {
    if (Object.hasOwn(obj, key)) {
      const found = resolveConditionTarget(obj[key]);
      if (found) return found;
    }
  }
  return undefined;
}

function resolveEsmExport(specifier: string, baseDir: string): string | undefined {
  const parts = specifier.split("/");
  const pkgName = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const subpath = specifier.slice(pkgName.length);
  const exportKey = subpath ? `.${subpath}` : ".";
  let dir = resolve(baseDir);
  for (;;) {
    const pkgDir = join(dir, "node_modules", pkgName);
    const pkgJsonPath = join(pkgDir, "package.json");
    if (existsSync(pkgJsonPath)) {
      const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { exports?: unknown };
      const exportsField = pkg.exports;
      let target: string | undefined;
      if (typeof exportsField === "string") {
        target = exportKey === "." ? exportsField : undefined;
      } else if (exportsField && typeof exportsField === "object" && !Array.isArray(exportsField)) {
        const record = exportsField as Record<string, unknown>;
        if (Object.hasOwn(record, exportKey)) {
          target = resolveConditionTarget(record[exportKey]);
        } else if (exportKey === "." && !Object.keys(record).some((k) => k.startsWith("."))) {
          target = resolveConditionTarget(record);
        }
      }
      if (target) return resolve(pkgDir, target);
      return undefined;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function resolveSpecifier(specifier: string, baseDir: string): string {
  if (specifier.startsWith(".") || isAbsolute(specifier)) return resolve(baseDir, specifier);
  try {
    return createRequire(resolve(baseDir, "package.json")).resolve(specifier);
  } catch (error) {
    if (
      error !== null &&
      typeof error === "object" &&
      (error as { code?: string }).code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
    ) {
      const esm = resolveEsmExport(specifier, baseDir);
      if (esm) return esm;
    }
    throw error;
  }
}

/**
 * Import a module's default export. Relative/absolute paths resolve against `baseDir`; bare
 * specifiers resolve from `baseDir`'s node_modules (the user's project, not this package).
 *
 * TypeScript modules (`.ts`, `.mts`, `.cts`) load through Node's built-in type stripping, so they
 * are limited to erasable syntax (TypeScript's `erasableSyntaxOnly`): no `enum`, `namespace` or
 * parameter properties, and relative imports spell out the `.ts` extension.
 */
export async function loadModuleDefault<T>(specifier: string, baseDir: string): Promise<T> {
  const path = resolveSpecifier(specifier, baseDir);
  const typescript = TYPESCRIPT.has(extname(path));
  if (typescript && !nodeTypeScript()) {
    throw new Error(
      `'${specifier}' is TypeScript, which needs Node's type stripping (Node >= 22.18 or 23.6; running ${process.version})`,
    );
  }
  let loaded: unknown;
  try {
    loaded = await import(pathToFileURL(path).href);
  } catch (error) {
    if (
      typescript &&
      error !== null &&
      typeof error === "object" &&
      (error as { code?: string }).code === "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX"
    ) {
      throw new Error(
        `'${specifier}' uses TypeScript syntax that Node cannot strip (enum, namespace, parameter properties); ` +
          `keep to erasable syntax (tsconfig "erasableSyntaxOnly"): ${(error as Error).message}`,
        { cause: error },
      );
    }
    throw error;
  }
  if (typeof loaded !== "object" || loaded === null || !("default" in loaded)) {
    throw new Error(`Module '${specifier}' has no default export`);
  }
  return (loaded as { default: T }).default;
}
