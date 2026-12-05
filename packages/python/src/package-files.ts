import type { FileSpec, TargetContext } from "@abhigyakrishna/tspgen-core";
import { snake, versionedPackage } from "./naming.js";
import type { PyIR } from "./transform/index.js";

interface ConfiguredTarget {
  kind: "client" | "fastapi" | "django";
  package: string;
  features: Record<string, unknown>;
}

const KINDS: [string, ConfiguredTarget["kind"], string][] = [
  ["python-httpx-client", "client", "client"],
  ["python-fastapi-server", "fastapi", "server"],
  ["python-django-server", "django", "server"],
];

/** The built-in targets written to the models' output directory. */
function configuredTargets(targets: unknown): ConfiguredTarget[] {
  if (!Array.isArray(targets)) return [];
  return targets.flatMap((spec: unknown) => {
    const [name, options]: [string, Record<string, unknown> | null] =
      typeof spec === "string"
        ? [spec, {}]
        : (Object.entries((spec ?? {}) as Record<string, Record<string, unknown> | null>)[0] ?? ["", {}]);
    const known = KINDS.find(([part]) => name.includes(part));
    if (!known || options?.["output-dir"]) return [];
    return [
      {
        kind: known[1],
        package: typeof options?.package === "string" ? options.package : known[2],
        features: (options?.features ?? {}) as Record<string, unknown>,
      },
    ];
  });
}

function dependencies(ir: PyIR, targets: ConfiguredTarget[], options: Record<string, unknown>): string[] {
  const email = options.email === "email-validator" ? "[email]" : "";
  const deps = [`pydantic${email}>=2.11`, "annotated-types>=0.6"];
  if (ir.aliases.some((a) => a.value.startsWith("_te."))) deps.push("typing-extensions>=4.12");
  const webSocket = ir.services.some((s) => s.groups.some((g) => g.operations.some((op) => op.webSocket)));
  for (const t of targets) {
    if (t.kind === "client") {
      deps.push(`httpx${t.features.http2 === true ? "[http2]" : ""}>=0.28`);
      if (webSocket) deps.push("websockets>=13");
      if (t.features.opentelemetry === true) deps.push("opentelemetry-instrumentation-httpx");
    } else if (t.kind === "fastapi") {
      deps.push("fastapi>=0.115");
      if (t.features.mocks === true) deps.push("uvicorn>=0.30");
      if (t.features.opentelemetry === true) deps.push("opentelemetry-instrumentation-fastapi");
    } else {
      deps.push("django>=5.1");
      if (t.features.opentelemetry === true) deps.push("opentelemetry-api");
    }
  }
  return [...new Set(deps)];
}

/** `features.package-files`: publishable metadata and a short README beside the packages. */
export function packageMetadata(ir: PyIR, ctx: TargetContext): FileSpec[] {
  const options = ctx.emitterOptions;
  const targets = configuredTargets(options.targets).map((t) => ({
    ...t,
    package: versionedPackage(t.package, ir.allVersions),
  }));
  const name =
    typeof options["package-name"] === "string"
      ? ir.allVersions === undefined
        ? options["package-name"]
        : `${options["package-name"]}-${snake(ir.allVersions).replaceAll("_", "-")}`
      : ir.packageName.replaceAll(/[._]+/g, "-").replaceAll(/^-+|-+$/g, "") || "models";
  const version = typeof options["package-version"] === "string" ? options["package-version"] : "0.1.0";
  const tops = [...new Set([ir.packageName, ...targets.map((t) => t.package)].map((p) => p.split(".")[0]))];
  const title = ir.api.services[0]?.title ?? ir.api.services[0]?.name ?? name;
  return [
    {
      path: "pyproject.toml",
      template: "python/file",
      data: {
        body: "python/pyproject",
        name,
        version,
        title,
        dependencies: dependencies(ir, targets, options),
        include: tops.flatMap((p) => [p, `${p}.*`]),
      },
    },
    {
      path: "README.md",
      template: "python/readme",
      data: { name, title, models: ir.packageName, targets },
    },
  ];
}
