// Renders the docs/options.md tables from each package's options schema and feature definitions.
// `pnpm docs:options` builds the packages and rewrites docs/options.md between the markers below.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const START = "<!-- options:start -->";
const END = "<!-- options:end -->";

const load = (pkg) => import(pathToFileURL(resolve(ROOT, "packages", pkg, "dist/index.js")).href);
const cell = (text) => String(text).replaceAll("|", "\\|").replaceAll(/\r?\n/g, " ");
const code = (value) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.includes("`") ? `\`\` ${text} \`\`` : `\`${text}\``;
};

function kind(schema) {
  if (Array.isArray(schema.enum)) return schema.enum.map(code).join(" \\| ");
  if (schema.type === "array") return schema.items?.type === "string" ? "string[]" : "list";
  return schema.type ?? "any";
}

function optionRows(schema, skip) {
  return Object.entries(schema.properties ?? {})
    .filter(([key]) => !skip.has(key))
    .map(([key, s]) => [
      code(key),
      kind(s),
      s.default === undefined ? "—" : code(s.default),
      "—",
      cell(s.description ?? ""),
    ]);
}

function featureRows(defs) {
  return Object.entries(defs).map(([key, def]) => [
    code(`features.${key}`),
    "feature",
    code(def.default),
    typeof def.override === "string" && def.override.length > 0 ? def.override : "—",
    cell(def.description),
  ]);
}

function table(title, rows) {
  return [
    `## ${title}`,
    "",
    "| Key | Kind | Default | `@meta` override | Description |",
    "|---|---|---|---|---|",
    ...rows.map((row) => `| ${row.join(" | ")} |`),
    "",
  ].join("\n");
}

export async function optionsReference() {
  const core = await load("core");
  const kotlin = await load("kotlin");
  const typescript = await load("typescript");
  const server = (await load("kotlin-ktor-server")).default;
  const client = (await load("kotlin-ktor-client")).default;
  const next = (await load("ts-nextjs-client")).default;
  const expressServer = (await load("ts-express-server")).default;
  const go = await load("go");
  const goClient = (await load("go-nethttp-client")).default;
  const goServer = (await load("go-nethttp-server")).default;
  const goGinServer = (await load("go-gin-server")).default;
  const python = await load("python");
  const pythonClient = (await load("python-httpx-client")).default;
  const pythonFastapi = (await load("python-fastapi-server")).default;
  const pythonDjango = (await load("python-django-server")).default;
  const java = await load("java");
  const javaHttpClient = (await load("java-httpclient")).default;
  const javaOkHttp = (await load("java-okhttp-client")).default;
  const javaSpring = (await load("java-spring-server")).default;
  const javaJaxRs = (await load("java-jaxrs-server")).default;
  const rust = await load("rust");
  const rustReqwest = (await load("rust-reqwest-client")).default;
  const rustUreq = (await load("rust-ureq-client")).default;
  const rustAxum = (await load("rust-axum-server")).default;
  const rustActix = (await load("rust-actix-server")).default;
  const language = (lib, features, moved) => [
    ...optionRows(
      lib.emitter.options,
      new Set(["targets", "features", ...Object.keys(core.coreMovedOptions), ...Object.keys(moved)]),
    ),
    ...featureRows(features.defs),
  ];
  const target = (t) => [
    ...optionRows(t.optionsSchema ?? {}, new Set(["features"])),
    ...(t.features ? featureRows(t.features.defs) : []),
  ];
  return [
    table("`@tspgen/kotlin`", language(kotlin.$lib, kotlin.kotlinFeatures, kotlin.kotlinMovedOptions)),
    table("`@tspgen/kotlin-ktor-server` (target)", target(server)),
    table("`@tspgen/kotlin-ktor-client` (target)", target(client)),
    table(
      "`@tspgen/typescript`",
      language(typescript.$lib, typescript.typescriptFeatures, typescript.typescriptMovedOptions),
    ),
    table("`@tspgen/ts-nextjs-client` (target)", target(next)),
    table("`@tspgen/ts-express-server` (target)", target(expressServer)),
    table("`@tspgen/go`", language(go.$lib, go.goFeatures, {})),
    table("`@tspgen/go-nethttp-client` (target)", target(goClient)),
    table("`@tspgen/go-nethttp-server` (target)", target(goServer)),
    table("`@tspgen/go-gin-server` (target)", target(goGinServer)),
    table("`@tspgen/python`", language(python.$lib, python.pythonFeatures, {})),
    table("`@tspgen/python-httpx-client` (target)", target(pythonClient)),
    table("`@tspgen/python-fastapi-server` (target)", target(pythonFastapi)),
    table("`@tspgen/python-django-server` (target)", target(pythonDjango)),
    table("`@tspgen/java`", language(java.$lib, java.javaFeatures, {})),
    table("`@tspgen/java-httpclient` (target)", target(javaHttpClient)),
    table("`@tspgen/java-okhttp-client` (target)", target(javaOkHttp)),
    table("`@tspgen/java-spring-server` (target)", target(javaSpring)),
    table("`@tspgen/java-jaxrs-server` (target)", target(javaJaxRs)),
    table("`@tspgen/rust`", language(rust.$lib, rust.rustFeatures, {})),
    table("`@tspgen/rust-reqwest-client` (target)", target(rustReqwest)),
    table("`@tspgen/rust-ureq-client` (target)", target(rustUreq)),
    table("`@tspgen/rust-axum-server` (target)", target(rustAxum)),
    table("`@tspgen/rust-actix-server` (target)", target(rustActix)),
  ].join("\n");
}

/** `readme` with `reference` between the options markers. */
export function withOptionsReference(readme, reference) {
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  if (start < 0 || end < start) throw new Error(`docs/options.md needs ${START} and ${END} markers`);
  return `${readme.slice(0, start + START.length)}\n\n${reference}\n${readme.slice(end)}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const path = resolve(ROOT, "docs/options.md");
  writeFileSync(path, withOptionsReference(readFileSync(path, "utf8"), await optionsReference()));
}
