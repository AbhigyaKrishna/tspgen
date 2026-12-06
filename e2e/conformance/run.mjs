// Generates every Microsoft conformance spec (@typespec/http-specs) with every emitter. Fails on any error, and on any
// warning whose code is not listed in allowed.json ("<language> <spec>": ["<code>", …]).
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const specsDir = join(root, "node_modules/@typespec/http-specs/specs");
const tsp = join(dirname(createRequire(import.meta.url).resolve("@typespec/compiler/package.json")), "cmd/tsp.js");
const out = join(root, "generated");
const scope = "@tspgen/";

const languages = {
  go: (dir) => ({
    module: "example.com/models",
    targets: [
      { [`${scope}go-nethttp-client`]: { "output-dir": `${dir}/client`, module: "example.com/client" } },
      { [`${scope}go-nethttp-server`]: { "output-dir": `${dir}/nethttp`, module: "example.com/nethttp" } },
      { [`${scope}go-gin-server`]: { "output-dir": `${dir}/gin`, module: "example.com/gin" } },
    ],
  }),
  // One Gradle build compiles every spec: each has its own package.
  kotlin: (dir, spec) => ({
    package: `spec.${spec.replaceAll(/[^a-zA-Z0-9]+/g, "_")}`,
    targets: [
      { [`${scope}kotlin-ktor-server`]: { "output-dir": `${dir}/server` } },
      { [`${scope}kotlin-ktor-client`]: { "output-dir": `${dir}/client` } },
    ],
  }),
  typescript: (dir) => ({
    features: { zod: true },
    targets: [
      { [`${scope}ts-nextjs-client`]: {} },
      { [`${scope}ts-express-server`]: { "output-dir": `${dir}/server` } },
    ],
  }),
  python: () => ({
    package: "spec.models",
    targets: [
      { [`${scope}python-httpx-client`]: { package: "spec.client" } },
      { [`${scope}python-fastapi-server`]: { package: "spec.fastapi_server" } },
      { [`${scope}python-django-server`]: { package: "spec.django_server" } },
    ],
  }),
  // One Gradle build compiles every Java spec: each has its own package.
  java: (_dir, spec) => {
    const base = `spec.s_${spec.replaceAll(/[^a-zA-Z0-9]+/g, "_")}`;
    return {
      package: `${base}.models`,
      targets: [
        { [`${scope}java-httpclient`]: { package: `${base}.client` } },
        { [`${scope}java-okhttp-client`]: { package: `${base}.okhttp` } },
        { [`${scope}java-spring-server`]: { package: `${base}.spring` } },
        { [`${scope}java-jaxrs-server`]: { package: `${base}.jaxrs` } },
      ],
    };
  },
  // One Cargo crate compiles every Rust spec: each has its own module.
  rust: () => ({
    module: "models",
    targets: [
      { [`${scope}rust-reqwest-client`]: { module: "reqwest_client" } },
      { [`${scope}rust-ureq-client`]: { module: "ureq_client" } },
      { [`${scope}rust-axum-server`]: { module: "axum_server" } },
      { [`${scope}rust-actix-server`]: { module: "actix_server" } },
    ],
  }),
};

const allowed = JSON.parse(await readFile(join(root, "allowed.json"), "utf8"));
const specs = (await readdir(specsDir, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile() && entry.name === "main.tsp")
  .map((entry) => entry.parentPath.slice(specsDir.length + 1).replaceAll("\\", "/"))
  .toSorted();
if (specs.length === 0) throw new Error("No specs found in @typespec/http-specs.");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const failures = [];
const used = new Set();
const jobs = specs.flatMap((spec) => Object.keys(languages).map((language) => ({ spec, language })));
const total = jobs.length;
async function worker() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { spec, language } = job;
    const dir = join(out, language, spec);
    const config = join(out, `${language}-${spec.replaceAll("/", "-")}.yaml`);
    const options = { "emitter-output-dir": dir, ...languages[language](dir, spec) };
    // JSON is YAML.
    await writeFile(
      config,
      JSON.stringify({ emit: [`${scope}${language}`], options: { [`${scope}${language}`]: options } }),
    );
    const args = [tsp, "compile", join(specsDir, spec, "main.tsp"), "--config", config, "--pretty", "false"];
    const { code, output } = await new Promise((resolve) =>
      execFile(process.execPath, args, { cwd: root, maxBuffer: 1 << 26 }, (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, output: stdout + stderr }),
      ),
    );
    const key = `${language} ${spec}`;
    const permitted = allowed[key] ?? [];
    const found = [...output.matchAll(/(error|warning) (@tspgen\/\S+?):/g)].map((m) => ({
      severity: m[1],
      code: m[2],
    }));
    for (const { code: id } of found) if (permitted.includes(id)) used.add(`${key}\0${id}`);
    if (code !== 0 || found.some((d) => d.severity === "error" || !permitted.includes(d.code))) {
      failures.push(
        `${key} (exit ${code})\n${output
          .split("\n")
          .filter((l) => /(error|warning) /.test(l))
          .slice(0, 5)
          .join("\n")}`,
      );
    }
  }
}
await Promise.all(Array.from({ length: availableParallelism() }, worker));
for (const [key, codes] of Object.entries(allowed)) {
  for (const id of codes)
    if (!used.has(`${key}\0${id}`)) failures.push(`allowed.json: '${key}' no longer reports ${id}; remove it`);
}
for (const failure of failures) console.error(failure);
console.log(`${specs.length} specs, ${total} generations, ${failures.length} failures`);
if (failures.length) process.exit(1);
if (!process.argv.includes("--generate-only")) await (await import("./compile.mjs")).compileAll(out, specs);
