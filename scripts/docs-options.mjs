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
    table("`@abhigyakrishna/tspgen-kotlin`", language(kotlin.$lib, kotlin.kotlinFeatures, kotlin.kotlinMovedOptions)),
    table("`@abhigyakrishna/tspgen-kotlin-ktor-server` (target)", target(server)),
    table("`@abhigyakrishna/tspgen-kotlin-ktor-client` (target)", target(client)),
    table(
      "`@abhigyakrishna/tspgen-typescript`",
      language(typescript.$lib, typescript.typescriptFeatures, typescript.typescriptMovedOptions),
    ),
    table("`@abhigyakrishna/tspgen-ts-nextjs-client` (target)", target(next)),
    table("`@abhigyakrishna/tspgen-ts-express-server` (target)", target(expressServer)),
    table("`@abhigyakrishna/tspgen-go`", language(go.$lib, go.goFeatures, {})),
    table("`@abhigyakrishna/tspgen-go-nethttp-client` (target)", target(goClient)),
    table("`@abhigyakrishna/tspgen-go-nethttp-server` (target)", target(goServer)),
    table("`@abhigyakrishna/tspgen-go-gin-server` (target)", target(goGinServer)),
    table("`@abhigyakrishna/tspgen-python`", language(python.$lib, python.pythonFeatures, {})),
    table("`@abhigyakrishna/tspgen-python-httpx-client` (target)", target(pythonClient)),
    table("`@abhigyakrishna/tspgen-python-fastapi-server` (target)", target(pythonFastapi)),
    table("`@abhigyakrishna/tspgen-python-django-server` (target)", target(pythonDjango)),
    table("`@abhigyakrishna/tspgen-java`", language(java.$lib, java.javaFeatures, {})),
    table("`@abhigyakrishna/tspgen-java-httpclient` (target)", target(javaHttpClient)),
    table("`@abhigyakrishna/tspgen-java-okhttp-client` (target)", target(javaOkHttp)),
    table("`@abhigyakrishna/tspgen-java-spring-server` (target)", target(javaSpring)),
    table("`@abhigyakrishna/tspgen-java-jaxrs-server` (target)", target(javaJaxRs)),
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
