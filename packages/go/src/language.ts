import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { LanguageModule } from "@abhigyakrishna/tspgen-core";
import { GO_EMITTER, goFeatures } from "./lib.js";
import { versionedModule, versionedPackage } from "./naming.js";
import { resolveGoOptions } from "./options.js";
import { transformToGo, type GoIR } from "./transform.js";

export const goLanguage: LanguageModule<GoIR> = {
  name: "go",
  emitter: GO_EMITTER,
  features: goFeatures,
  ir: {
    tuples: true,
    wireEncodings: true,
    stringEncodings: true,
    fileResponses: true,
    multipartResponses: true,
    jsonLines: true,
    streamingResponses: true,
    rawStreams: true,
    payloadVisibility: true,
    xml: true,
    uniqueGroups: true,
  },
  templates: resolve(import.meta.dirname, "../templates"),
  transform: (api, ctx) => {
    const name = typeof ctx.options.package === "string" ? ctx.options.package : "models";
    const version = ctx.options["all-versions"] as string | undefined;
    return transformToGo(
      ctx.program,
      api,
      versionedPackage(name, version),
      versionedModule(typeof ctx.options.module === "string" ? ctx.options.module : "", name, version),
      resolveGoOptions(ctx.options, ctx.features),
    );
  },
  format: (path, content) => {
    const normalized = `${content
      .replaceAll(/[ \t]+$/gm, "")
      .replaceAll(/\n{3,}/g, "\n\n")
      .trim()}\n`;
    return path.endsWith(".go") ? gofmt(path, pruneImports(normalized)) : normalized;
  },
};

/**
 * Drops imports whose package the file never references: HTTP targets list every import a section may need, and
 * Go rejects unused ones. Only the parenthesized import block of generated files is rewritten.
 */
export function pruneImports(source: string): string {
  const match = /^import \(\n([\s\S]*?)\n\)\n/m.exec(source);
  if (!match) return source;
  const body = source.slice(match.index + match[0].length).replaceAll(/`[^`]*`|"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*/g, "");
  const kept = match[1].split("\n").filter((line) => {
    const spec = /^\s*(?:([A-Za-z_][A-Za-z0-9_]*|_|\.)\s+)?"([^"]+)"\s*$/.exec(line);
    if (!spec) return true;
    const [, alias, path] = spec;
    if (alias === "_" || alias === ".") return true;
    const name = alias ?? packageName(path);
    return new RegExp(`\\b${name}\\.`).test(body);
  });
  const block = kept.length ? `import (\n${kept.join("\n")}\n)\n` : "";
  return source.slice(0, match.index) + block + source.slice(match.index + match[0].length);
}

/** The default package name of an import path: its last element, skipping a major-version suffix. */
function packageName(path: string): string {
  const parts = path.split("/");
  let last = parts[parts.length - 1];
  if (/^v[0-9]+$/.test(last) && parts.length > 1) last = parts[parts.length - 2];
  return last.replace(/^go-/, "").replace(/[.-].*$/, "");
}

function gofmt(path: string, source: string): string {
  try {
    return execFileSync("gofmt", { input: source, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === "ENOENT")
      throw new Error("gofmt was not found on PATH; the Go emitter requires a Go toolchain.", { cause: error });
    throw new Error(`gofmt rejected generated ${path}:\n${failure.stderr ?? failure.message}`, { cause: error });
  }
}
