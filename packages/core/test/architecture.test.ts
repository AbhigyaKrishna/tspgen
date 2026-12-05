import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guards the three layers (docs/architecture.md): core → language → framework. A package's layer is read from its
 * workspace dependencies, so a new language or framework package is checked without editing this test.
 */
const PACKAGES = resolve(import.meta.dirname, "../..");
const SCOPE = "@abhigyakrishna/tspgen-";

interface Pkg {
  dir: string;
  name: string;
  deps: string[];
}

const packages: Pkg[] = readdirSync(PACKAGES).flatMap((dir) => {
  const manifest = join(PACKAGES, dir, "package.json");
  try {
    const json = JSON.parse(readFileSync(manifest, "utf8")) as { name: string; dependencies?: Record<string, string> };
    return [{ dir, name: json.name, deps: Object.keys(json.dependencies ?? {}).filter((d) => d.startsWith(SCOPE)) }];
  } catch {
    return [];
  }
});
const core = packages.find((p) => p.deps.length === 0 && p.name === `${SCOPE}core`)!;
const languages = packages.filter((p) => p.deps.length === 1 && p.deps[0] === core.name);
const frameworks = packages.filter((p) => p !== core && !languages.includes(p));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith(".ts") ? [path] : [];
  });
}

/** `@abhigyakrishna/tspgen-*` packages a package's sources import. */
function imported(pkg: Pkg): Set<string> {
  const found = new Set<string>();
  for (const file of sources(join(PACKAGES, pkg.dir, "src"))) {
    for (const [, spec] of readFileSync(file, "utf8").matchAll(/from "(@abhigyakrishna\/tspgen-[a-z0-9-]+)/g))
      found.add(spec);
  }
  return found;
}

describe("package layers", () => {
  it("finds every layer", () => {
    expect(core).toBeDefined();
    expect(languages.length).toBeGreaterThan(0);
    expect(frameworks.length).toBeGreaterThan(0);
  });

  it("core imports no language or framework package", () => {
    expect([...imported(core)]).toEqual([]);
  });

  it("core names no language: languages describe themselves through LanguageModule", () => {
    const names = languages.map((p) => p.name.slice(SCOPE.length));
    const pattern = new RegExp(`["'\`](${names.join("|")})["'\`]`);
    const offenders = sources(join(PACKAGES, core.dir, "src")).filter((file) =>
      pattern.test(readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it.each(languages.map((p) => [p.name, p] as const))("%s imports only core", (_name, pkg) => {
    expect([...imported(pkg)].filter((spec) => spec !== core.name)).toEqual([]);
  });

  it.each(frameworks.map((p) => [p.name, p] as const))("%s imports only core and its one language", (_name, pkg) => {
    const own = pkg.deps.filter((d) => languages.some((l) => l.name === d));
    expect(own).toHaveLength(1);
    expect([...imported(pkg)].filter((spec) => spec !== core.name && spec !== own[0])).toEqual([]);
  });
});
