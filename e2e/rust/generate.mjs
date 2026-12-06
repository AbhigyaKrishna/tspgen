// Generates all Rust E2E specs into src/generated/ and writes src/generated/mod.rs.
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const specDir = join(root, "../spec");
const outDir = join(root, "src/generated");
const tsp = join(dirname(createRequire(import.meta.url).resolve("@typespec/compiler/package.json")), "cmd/tsp.js");

const specs = [
  {
    name: "petstore",
    file: "petstore.tsp",
    options: {
      features: { "enum-unknown": false },
      targets: [
        {
          "@tspgen/rust-reqwest-client": {
            features: { retry: true, "head-as-boolean": true, "request-helpers": true },
          },
        },
        { "@tspgen/rust-ureq-client": { features: { retry: true, "head-as-boolean": true, "request-helpers": true } } },
        { "@tspgen/rust-axum-server": { features: { mocks: true } } },
        { "@tspgen/rust-actix-server": { features: { mocks: true } } },
      ],
    },
  },
  {
    name: "features",
    file: "features.tsp",
    options: {
      extra: "allow",
      features: { "optional-presence": true, "enum-unknown": true },
      targets: [
        { "@tspgen/rust-reqwest-client": {} },
        { "@tspgen/rust-ureq-client": {} },
        { "@tspgen/rust-axum-server": {} },
        { "@tspgen/rust-actix-server": {} },
      ],
    },
  },
  {
    name: "bignumbers",
    file: "big-numbers.tsp",
    options: {
      targets: [{ "@tspgen/rust-reqwest-client": {} }, { "@tspgen/rust-axum-server": {} }],
    },
  },
  {
    name: "contracts",
    file: "contracts.tsp",
    options: {
      targets: [
        { "@tspgen/rust-reqwest-client": {} },
        { "@tspgen/rust-ureq-client": {} },
        { "@tspgen/rust-axum-server": {} },
        { "@tspgen/rust-actix-server": {} },
      ],
    },
  },
  {
    name: "errors",
    file: "errors.tsp",
    options: {
      targets: [
        { "@tspgen/rust-reqwest-client": {} },
        { "@tspgen/rust-axum-server": {} },
        { "@tspgen/rust-actix-server": {} },
      ],
    },
  },
  {
    name: "paging",
    file: "paging.tsp",
    options: {
      targets: [
        { "@tspgen/rust-reqwest-client": { features: { "page-links": true } } },
        { "@tspgen/rust-ureq-client": { features: { "page-links": true } } },
        { "@tspgen/rust-axum-server": {} },
      ],
    },
  },
  {
    name: "feed",
    file: "pet-feed.tsp",
    options: {
      targets: [
        { "@tspgen/rust-reqwest-client": {} },
        { "@tspgen/rust-ureq-client": {} },
        { "@tspgen/rust-axum-server": {} },
        { "@tspgen/rust-actix-server": {} },
      ],
    },
  },
  {
    name: "raw",
    file: "raw-streams.tsp",
    options: {
      features: { "raw-streams": true },
      targets: [
        { "@tspgen/rust-reqwest-client": {} },
        { "@tspgen/rust-ureq-client": {} },
        { "@tspgen/rust-axum-server": {} },
        { "@tspgen/rust-actix-server": {} },
      ],
    },
  },
  {
    name: "uploads",
    file: "upload-edges.tsp",
    options: {
      targets: [
        { "@tspgen/rust-reqwest-client": {} },
        { "@tspgen/rust-ureq-client": {} },
        { "@tspgen/rust-axum-server": {} },
        { "@tspgen/rust-actix-server": {} },
      ],
    },
  },
  {
    name: "paths",
    file: "paths.tsp",
    options: {
      targets: [
        { "@tspgen/rust-reqwest-client": {} },
        { "@tspgen/rust-axum-server": {} },
        { "@tspgen/rust-actix-server": {} },
      ],
    },
  },
  {
    name: "secure",
    file: "secure.tsp",
    options: {
      targets: [
        { "@tspgen/rust-reqwest-client": {} },
        { "@tspgen/rust-ureq-client": {} },
        { "@tspgen/rust-axum-server": {} },
        { "@tspgen/rust-actix-server": {} },
      ],
    },
  },
  {
    name: "versioned",
    file: "versioned.tsp",
    options: {
      targets: [
        { "@tspgen/rust-reqwest-client": { "api-version": { in: "header", name: "X-Api-Version" } } },
        { "@tspgen/rust-axum-server": { "api-version": { in: "header", name: "X-Api-Version" } } },
      ],
    },
  },
  {
    name: "mapping",
    file: "date-mapping.tsp",
    options: {
      "date-time": "chrono",
      targets: [{ "@tspgen/rust-reqwest-client": {} }, { "@tspgen/rust-axum-server": {} }],
    },
  },
  {
    name: "lifecycle",
    file: "lifecycle.tsp",
    options: {
      features: { "lifecycle-models": true },
      targets: [{ "@tspgen/rust-reqwest-client": {} }, { "@tspgen/rust-axum-server": {} }],
    },
  },
  {
    name: "libraries",
    file: "libraries.tsp",
    options: {
      uuid: "uuid",
      "date-time": "chrono",
      targets: [{ "@tspgen/rust-reqwest-client": {} }, { "@tspgen/rust-axum-server": {} }],
    },
  },
  {
    name: "websocket",
    file: "websocket.tsp",
    options: {
      targets: [{ "@tspgen/rust-reqwest-client": {} }, { "@tspgen/rust-axum-server": {} }],
    },
  },
  {
    name: "matrix",
    file: join(root, "matrix.tsp"),
    absolute: true,
    options: {
      features: { "optional-presence": true },
      targets: [
        {
          "@tspgen/rust-reqwest-client": {
            features: { retry: true, "head-as-boolean": true, "request-helpers": true, "page-links": true },
          },
        },
        {
          "@tspgen/rust-ureq-client": {
            features: { retry: true, "head-as-boolean": true, "request-helpers": true, "page-links": true },
          },
        },
        {
          "@tspgen/rust-axum-server": {
            features: { "swagger-ui": true, mocks: true },
            "openapi-path": join(root, "openapi-sample.json"),
          },
        },
        {
          "@tspgen/rust-actix-server": {
            features: { "swagger-ui": true, mocks: true },
            "openapi-path": join(root, "openapi-sample.json"),
          },
        },
      ],
    },
  },
];

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const modLines = ["#![allow(dead_code, unused_imports, clippy::all)]"];
for (const spec of specs) {
  const dir = join(outDir, spec.name);
  await mkdir(dir, { recursive: true });
  const cfgPath = join(dir, "tspconfig.yaml");
  await writeFile(
    cfgPath,
    JSON.stringify({
      emit: ["@tspgen/rust"],
      options: {
        "@tspgen/rust": {
          "emitter-output-dir": dir,
          module: "models",
          ...spec.options,
        },
      },
    }),
  );
  /** @type {{ code: number | string | null | undefined; output: string }} */
  const result = await new Promise((resolve) =>
    execFile(
      process.execPath,
      [tsp, "compile", spec.absolute ? spec.file : join(specDir, spec.file), "--config", cfgPath, "--pretty", "false"],
      { cwd: root, maxBuffer: 1 << 26 },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, output: `${stdout}${stderr}` }),
    ),
  );
  if (result.code !== 0) {
    console.error(`Failed to generate ${spec.name}:\n${result.output}`);
    process.exit(1);
  }
  const targets = spec.options.targets ?? [];
  const subMods = ["pub mod models;"];
  for (const t of targets) {
    const key = typeof t === "string" ? t : Object.keys(t)[0];
    if (key.includes("reqwest")) subMods.push("pub mod reqwest_client;");
    if (key.includes("ureq")) subMods.push("pub mod ureq_client;");
    if (key.includes("axum")) subMods.push("pub mod axum_server;");
    if (key.includes("actix")) subMods.push("pub mod actix_server;");
  }
  await writeFile(join(dir, "mod.rs"), `${subMods.join("\n")}\n`);
  modLines.push(`pub mod ${spec.name};`);
}
await writeFile(join(outDir, "mod.rs"), `${modLines.join("\n")}\n`);
console.log(`Generated ${specs.length} Rust E2E specs.`);
