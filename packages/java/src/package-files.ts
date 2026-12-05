import type { FileSpec, TargetContext } from "@abhigyakrishna/tspgen-core";
import { versionSegment } from "./naming.js";
import type { JavaIR } from "./transform/index.js";

interface ConfiguredTarget {
  kind: "httpclient" | "okhttp" | "spring" | "jaxrs";
  features: Record<string, unknown>;
}

const TARGET_KINDS: [string, ConfiguredTarget["kind"]][] = [
  ["java-httpclient", "httpclient"],
  ["java-okhttp-client", "okhttp"],
  ["java-spring-server", "spring"],
  ["java-jaxrs-server", "jaxrs"],
];

function configuredTargets(targets: unknown): ConfiguredTarget[] {
  if (!Array.isArray(targets)) return [];
  return targets.flatMap((spec: unknown) => {
    const [name, opts]: [string, Record<string, unknown> | null] =
      typeof spec === "string"
        ? [spec, {}]
        : (Object.entries((spec ?? {}) as Record<string, Record<string, unknown> | null>)[0] ?? ["", {}]);
    const match = TARGET_KINDS.find(([part]) => name.includes(part));
    if (!match || opts?.["output-dir"]) return [];
    return [{ kind: match[1], features: (opts?.features ?? {}) as Record<string, unknown> }];
  });
}

function dependencies(ir: JavaIR, targets: ConfiguredTarget[]): string[] {
  const deps: string[] = [];
  if (ir.serializer === "gson") {
    deps.push(`implementation("com.google.code.gson:gson:2.12.1")`);
  } else {
    deps.push(`implementation("com.fasterxml.jackson.core:jackson-databind:2.18.3")`);
  }
  for (const t of targets) {
    if (t.kind === "okhttp") {
      deps.push(`implementation("com.squareup.okhttp3:okhttp:4.12.0")`);
    } else if (t.kind === "spring") {
      deps.push(`implementation("org.springframework:spring-webmvc:6.2.3")`);
      deps.push(`compileOnly("jakarta.servlet:jakarta.servlet-api:6.0.0")`);
      if (ir.uses.webSocket) deps.push(`implementation("org.springframework:spring-websocket:6.2.3")`);
    } else if (t.kind === "jaxrs") {
      deps.push(`implementation("jakarta.ws.rs:jakarta.ws.rs-api:3.1.0")`);
    }
    if (t.features.opentelemetry === true) {
      deps.push(`implementation("io.opentelemetry:opentelemetry-api:1.47.0")`);
    }
  }
  return [...new Set(deps)];
}

/** `features.package-files`: emits `build.gradle.kts`, `settings.gradle.kts`, and `README.md`. */
export function packageMetadata(ir: JavaIR, ctx: TargetContext): FileSpec[] {
  const options = ctx.emitterOptions;
  const targets = configuredTargets(options.targets);
  const rawCoord = typeof options["package-name"] === "string" ? options["package-name"] : undefined;
  let group: string;
  let artifact: string;
  if (rawCoord?.includes(":")) {
    const [g, a] = rawCoord.split(":", 2);
    group = g!;
    artifact = ir.allVersions ? `${a}-${versionSegment(ir.allVersions)}` : a;
  } else {
    const parts = ir.packageName.split(".");
    group = parts.length > 1 ? parts.slice(0, -1).join(".") : ir.packageName;
    artifact = (parts[parts.length - 1] ?? "generated").replaceAll("_", "-");
  }
  const version = typeof options["package-version"] === "string" ? options["package-version"] : "0.1.0";
  const title = ir.api.services[0]?.title ?? ir.api.services[0]?.name ?? artifact;
  const deps = dependencies(ir, targets);

  return [
    {
      path: "build.gradle.kts",
      template: "java/build-gradle",
      data: { group, artifact, version, javaVersion: ir.javaVersion, dependencies: deps },
    },
    {
      path: "settings.gradle.kts",
      template: "java/settings-gradle",
      data: { artifact },
    },
    {
      path: "README.md",
      template: "java/readme",
      data: {
        title,
        group,
        artifact,
        version,
        modelsPackage: ir.packageName,
        javaVersion: ir.javaVersion,
        serializer: ir.serializer,
        targets,
      },
    },
  ];
}
