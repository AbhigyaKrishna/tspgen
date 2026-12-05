import { resolve } from "node:path";
import type { LanguageModule } from "@abhigyakrishna/tspgen-core";
import { javaClientHelpers, javaHelpers, javaServerHelpers } from "./helpers.js";
import {
  JAVA_EMITTER,
  javaFeatures,
  type ExtraPolicy,
  type JavaSerializer,
  type JavaUuidMode,
  type JavaVersion,
} from "./lib.js";
import { versionedPackage } from "./naming.js";
import { transformToJava, type JavaIR } from "./transform/index.js";

/** Normalizes trailing whitespace and excess blank lines in `.java` files. */
export function formatJava(path: string, content: string): string {
  if (!path.endsWith(".java")) return content;
  const normalized = content
    .replaceAll(/[ \t]+$/gm, "")
    .replaceAll(/\n{3,}/g, "\n\n")
    .replace(/^\n+/, "")
    .trimEnd();
  return normalized ? `${normalized}\n` : "";
}

export const javaLanguage: LanguageModule<JavaIR> = {
  name: "java",
  emitter: JAVA_EMITTER,
  features: javaFeatures,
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
    uniqueGroups: true,
  },
  templates: resolve(import.meta.dirname, "../templates"),
  helpers: { j: javaHelpers, jServer: javaServerHelpers, jClient: javaClientHelpers },
  transform: (api, ctx) => {
    const rawVer = typeof ctx.options["java-version"] === "string" ? ctx.options["java-version"] : "17";
    const javaVersion: JavaVersion = rawVer === "11" || rawVer === "21" ? rawVer : "17";
    const serializer: JavaSerializer = ctx.options.serializer === "gson" ? "gson" : "jackson";
    const extra: ExtraPolicy =
      ctx.options.extra === "allow" || ctx.options.extra === "forbid" ? ctx.options.extra : "ignore";
    const uuid: JavaUuidMode = ctx.options.uuid === "java" ? "java" : "string";
    const allVersions = typeof ctx.options["all-versions"] === "string" ? ctx.options["all-versions"] : undefined;
    const pkg = versionedPackage(
      typeof ctx.options.package === "string" ? ctx.options.package : "generated.models",
      allVersions,
    );
    return transformToJava(ctx.program, api, {
      package: pkg,
      javaVersion,
      serializer,
      extra,
      uuid,
      ...(allVersions !== undefined ? { allVersions } : {}),
      features: ctx.features,
    });
  },
  format: formatJava,
};
