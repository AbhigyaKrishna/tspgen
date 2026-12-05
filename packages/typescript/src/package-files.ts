import { NoTarget } from "@typespec/compiler";
import type { FileSpec, TargetContext } from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic } from "./lib.js";
import type { TsIR } from "./transform/model.js";

const CLIENT = "@abhigyakrishna/tspgen-ts-nextjs-client";
const SERVER = "@abhigyakrishna/tspgen-ts-express-server";

/** The versions of the libraries generated code can import. */
const VERSIONS: Record<string, string> = {
  "@opentelemetry/api": "^1.9.0",
  "@tanstack/react-query": "^5.0.0",
  "@types/express": "^5.0.0",
  "@types/node": "^22.0.0",
  "@types/react": "^19.0.0",
  "@types/ws": "^8.18.0",
  effect: "^4.0.4",
  express: "^5.0.0",
  react: ">=18",
  "server-only": "^0.0.1",
  typescript: "^5.9.0",
  ws: "^8.18.0",
  zod: "^4.3.0",
};

interface TargetUse {
  name: string;
  options: Record<string, unknown>;
  features: Record<string, unknown>;
}

function targetsOf(options: Record<string, unknown>): TargetUse[] {
  const list = Array.isArray(options.targets) ? (options.targets as unknown[]) : [];
  return list.map((entry) => {
    const [name, raw] =
      typeof entry === "string" ? [entry, {}] : (Object.entries(entry as Record<string, unknown>)[0] ?? ["", {}]);
    const opts = (raw ?? {}) as Record<string, unknown>;
    return { name, options: opts, features: (opts.features ?? {}) as Record<string, unknown> };
  });
}

/** Whether a target entry is a package of this repository: by name, or by a path to it. */
function is(target: TargetUse, name: string): boolean {
  const path = `${target.name.replaceAll("\\", "/")}/`;
  return (
    target.name === name ||
    path.includes(`/${name}/`) ||
    path.includes(`${name.replace("@abhigyakrishna/tspgen-", "/packages/")}/`)
  );
}

function pick(names: Iterable<string>): Record<string, string> {
  return Object.fromEntries([...new Set(names)].toSorted().map((n) => [n, VERSIONS[n]]));
}

/** `features.package-files`: package.json, tsconfig.json and README.md of the generated package. */
export function packageFiles(ir: TsIR, ctx: TargetContext): FileSpec[] {
  const options = ctx.emitterOptions;
  const title = ir.api.services[0]?.title ?? ir.api.services[0]?.name ?? "models";
  const fallback = (ir.api.services[0]?.name ?? "models").replaceAll(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  let name = typeof options["package-name"] === "string" ? options["package-name"] : fallback;
  if (!/^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/.test(name)) {
    reportDiagnostic(ctx.program, { code: "invalid-package-name", format: { name, fallback }, target: NoTarget });
    name = fallback;
  }
  // Every version of a `version: all` build is its own package.
  const allVersions = options["all-versions"];
  if (typeof allVersions === "string")
    name += `-${allVersions.toLowerCase().replaceAll(/[^a-z0-9._~-]+/g, "-") || "version"}`;
  const version = typeof options["package-version"] === "string" ? options["package-version"] : "0.1.0";
  const targets = targetsOf(options);
  const client = targets.find((t) => is(t, CLIENT));
  const server = targets.find((t) => is(t, SERVER));
  const dependencies = new Set<string>();
  const peers = new Set<string>();
  const dev = new Set<string>(["typescript"]);
  if (ir.zod) dependencies.add("zod");
  if (ir.effect || client?.features.effect === true) dependencies.add("effect");
  const flat = client?.options["client-style"] === "flat";
  if (client && client.features["react-query"] !== false) {
    peers.add("@tanstack/react-query");
    if (client.features.hooks !== false) {
      peers.add("react");
      dev.add("@types/react");
    }
  }
  if (client && !flat && client.features["server-actions"] !== false) {
    dev.add("@types/node");
    if (client.features["server-only"] !== false) dependencies.add("server-only");
  }
  if (server) {
    dependencies.add("express");
    dev.add("@types/express").add("@types/node");
    if (
      ir.services.some((s) =>
        s.groups.some((g) => g.operations.some((op) => JSON.stringify(op.meta).includes("webSocket"))),
      )
    ) {
      dependencies.add("ws");
      dev.add("@types/ws");
    }
  }
  if (client?.features.opentelemetry === true || server?.features.opentelemetry === true)
    dependencies.add("@opentelemetry/api");
  for (const peer of peers) dev.add(peer);
  const models = ir.layout === "single-file" ? "types" : "models/index";
  const main = client ? (flat ? "index" : "client/index") : server ? "server/index" : models;
  const entry = (path: string) => ({ types: `./dist/${path}.d.ts`, default: `./dist/${path}.js` });
  const json = (value: unknown) => JSON.stringify(value, null, 2);
  const pkg = {
    name,
    version,
    type: "module",
    files: ["dist"],
    main: `./dist/${main}.js`,
    types: `./dist/${main}.d.ts`,
    exports: { ".": entry(main), "./*": entry("*") },
    scripts: { build: "tsc -p tsconfig.json", prepack: "npm run build" },
    ...(dependencies.size > 0 ? { dependencies: pick(dependencies) } : {}),
    ...(peers.size > 0 ? { peerDependencies: pick(peers) } : {}),
    devDependencies: pick(dev),
  };
  const tsconfig = {
    compilerOptions: {
      target: "es2022",
      lib: ["es2023", "dom", "dom.iterable"],
      module: "esnext",
      moduleResolution: "bundler",
      strict: true,
      skipLibCheck: true,
      declaration: true,
      rootDir: ".",
      outDir: "dist",
      ...(dev.has("@types/node") ? { types: ["node"] } : {}),
    },
    exclude: ["dist", "node_modules"],
  };
  const raw = (path: string, text: string): FileSpec => ({ path, template: "ts/raw", data: { text } });
  return [
    raw("package.json", json(pkg)),
    raw("tsconfig.json", json(tsconfig)),
    {
      path: "README.md",
      template: "ts/readme",
      data: {
        name,
        title,
        docs: ir.api.services[0]?.docs,
        client: Boolean(client),
        server: Boolean(server),
        node: ir.importExtension === ".js",
      },
    },
  ];
}
