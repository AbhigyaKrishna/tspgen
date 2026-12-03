import type { LanguageModule } from "@abhigyakrishna/tspgen-core";
import { resolve } from "node:path";
import { pythonHelpers, pythonServerHelpers } from "./helpers.js";
import { PYTHON_EMITTER, pythonFeatures, type ExtraPolicy, type PyLibraries } from "./lib.js";
import { versionedPackage } from "./naming.js";
import { transformToPython, type PyIR } from "./transform/index.js";

/** Trailing whitespace dropped, at most two blank lines in a row, one final newline. */
export function formatPython(path: string, content: string): string {
  if (!path.endsWith(".py")) return content;
  const normalized = content.replace(/[ \t]+$/gm, "").replace(/\n{4,}/g, "\n\n\n").replace(/^\n+/, "").trimEnd();
  return normalized ? `${normalized}\n` : "";
}

export const pythonLanguage: LanguageModule<PyIR> = {
  name: "python",
  emitter: PYTHON_EMITTER,
  features: pythonFeatures,
  ir: {
    tuples: true,
    exactLiterals: true,
    wireEncodings: true,
    fileResponses: true,
    multipartResponses: true,
    jsonLines: true,
    streamingResponses: true,
    rawStreams: true,
    payloadVisibility: true,
    xml: true,
  },
  templates: resolve(import.meta.dirname, "../templates"),
  helpers: { py: pythonHelpers, pyServer: pythonServerHelpers },
  transform: (api, ctx) =>
    transformToPython(ctx.program, api, {
      package: versionedPackage(String(ctx.options.package ?? "models"), ctx.options["all-versions"]),
      ...(typeof ctx.options["all-versions"] === "string" ? { allVersions: ctx.options["all-versions"] } : {}),
      extra: (["allow", "forbid"].includes(String(ctx.options.extra)) ? ctx.options.extra : "ignore") as ExtraPolicy,
      features: ctx.features,
      libraries: {
        uuid: ctx.options.uuid === "uuid" ? "uuid" : "str",
        email: ctx.options.email === "email-validator" ? "email-validator" : "str",
      } satisfies PyLibraries,
    }),
  format: formatPython,
};
