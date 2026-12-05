import { relative } from "node:path";
import { resolvePath } from "@typespec/compiler";
import type { FileSpec, TargetContext } from "@abhigyakrishna/tspgen-core";
import type { KotlinIR } from "./transform/model.js";
import { versionSegment } from "./transform/packages.js";

const KTOR = "3.6.0";

const CLIENT = [
  "io.ktor:ktor-client-core",
  "io.ktor:ktor-client-content-negotiation",
  "io.ktor:ktor-client-websockets",
  "io.ktor:ktor-serialization-kotlinx-json",
];

const SERVER = [
  "io.ktor:ktor-server-core",
  "io.ktor:ktor-server-content-negotiation",
  "io.ktor:ktor-server-status-pages",
  "io.ktor:ktor-server-auth",
  "io.ktor:ktor-server-resources",
  "io.ktor:ktor-server-sse",
  "io.ktor:ktor-server-websockets",
  "io.ktor:ktor-serialization-kotlinx-json",
];

/** Libraries a target needs, by package name; `features`: those its options turn on. */
const TARGETS: Record<string, { dir: string; libraries: string[]; features: Record<string, string[]> }> = {
  "@abhigyakrishna/tspgen-kotlin-ktor-client": {
    dir: "client",
    libraries: CLIENT,
    features: { opentelemetry: ["io.opentelemetry.instrumentation:opentelemetry-ktor-3.0:2.34.0-alpha"] },
  },
  "@abhigyakrishna/tspgen-kotlin-ktor-server": {
    dir: "server",
    libraries: SERVER,
    features: {
      mocks: ["io.ktor:ktor-server-cio"],
      opentelemetry: ["io.opentelemetry.instrumentation:opentelemetry-ktor-3.0:2.34.0-alpha"],
    },
  },
};

interface ConfiguredTarget {
  name: string;
  options: Record<string, unknown>;
}

function configuredTargets(options: Record<string, unknown>): ConfiguredTarget[] {
  const specs = (options.targets as (string | Record<string, Record<string, unknown> | null>)[] | undefined) ?? [];
  return specs.map((spec) => {
    const [name, value] = typeof spec === "string" ? [spec, {}] : (Object.entries(spec)[0] ?? ["", {}]);
    return { name, options: value ?? {} };
  });
}

/** `build.gradle.kts`, `settings.gradle.kts` and README.md of the generated code (features.package-files), next to the models. */
export function packageFiles(ir: KotlinIR, ctx: TargetContext): FileSpec[] {
  if (!ctx.features.values["package-files"]) return [];
  const options = ctx.emitterOptions;
  const coordinates =
    typeof options["package-name"] === "string"
      ? options["package-name"]
      : `${ir.basePackage}:${ir.basePackage.split(".").at(-1)}`;
  const [group, name] = coordinates.split(":");
  const allVersions = typeof options["all-versions"] === "string" ? options["all-versions"] : undefined;
  const artifact =
    allVersions && typeof options["package-name"] === "string" ? `${name}-${versionSegment(allVersions)}` : name;
  const version = typeof options["package-version"] === "string" ? options["package-version"] : "0.1.0";
  const emitterDir = typeof options["emitter-output-dir"] === "string" ? options["emitter-output-dir"] : ctx.outputDir;
  const root = ctx.program.projectRoot;
  const targets = configuredTargets(options).flatMap((target) => {
    const known = TARGETS[target.name];
    return known ? [{ ...known, options: target.options }] : [];
  });
  const sources = targets.map((target) => {
    const spec = target.options["output-dir"];
    const dir =
      typeof spec !== "string"
        ? emitterDir
        : resolvePath(
            root,
            spec.replaceAll(/\{(?:project-root|emitter-output-dir)\}/g, (match) =>
              match === "{project-root}" ? root : emitterDir,
            ),
          );
    return relative(ctx.outputDir, `${allVersions ? resolvePath(dir, allVersions) : dir}/${target.dir}`).replaceAll(
      "\\",
      "/",
    );
  });
  const libraries = targets.flatMap((target) => [
    ...target.libraries,
    ...Object.entries(target.features).flatMap(([feature, list]) =>
      (target.options.features as Record<string, unknown> | undefined)?.[feature] === true ? list : [],
    ),
  ]);
  const dateTime = options["date-time"] === "kotlin.time";
  const data = {
    group,
    artifact,
    version,
    sources: [...new Set(["models", ...sources])],
    dependencies: [
      ...new Set([
        "org.jetbrains.kotlinx:kotlinx-serialization-json:1.11.0",
        "org.jetbrains.kotlinx:kotlinx-coroutines-core:1.11.0",
        ...(dateTime ? ["org.jetbrains.kotlinx:kotlinx-datetime:0.8.0"] : []),
        ...libraries.map((lib) => (lib.startsWith("io.ktor:") ? `${lib}:${KTOR}` : lib)),
      ]),
    ],
    kotlinTime: dateTime,
    client: targets.some((target) => target.dir === "client"),
    server: targets.some((target) => target.dir === "server"),
    services: ir.services.filter((s) => s.groups.length > 0).map((s) => s.name),
    basePackage: ir.basePackage,
  };
  return [
    { path: "build.gradle.kts", template: "kotlin/package/build.gradle", data },
    { path: "settings.gradle.kts", template: "kotlin/package/settings.gradle", data },
    { path: "README.md", template: "kotlin/package/readme", data },
  ];
}
