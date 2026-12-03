import type { FileSpec } from "@abhigyakrishna/tspgen-core";
import type { ServerRoute } from "./server.js";

const ROUTE = "^/[A-Za-z0-9._~-]+(/[A-Za-z0-9._~-]+)*$";

export interface SwaggerOptions {
  "openapi-path"?: string;
  "docs-route"?: string;
  "openapi-route"?: string;
}

/** Schema properties of the options `features.swagger-ui` reads. */
export const swaggerOptionSchemas = {
  "openapi-path": {
    type: "string",
    description: "OpenAPI document of features.swagger-ui: a file path, read when the document is requested, or an http(s) URL.",
  },
  "docs-route": { type: "string", pattern: ROUTE, default: "/docs", description: "Path of the Swagger UI page (features.swagger-ui)." },
  "openapi-route": { type: "string", pattern: ROUTE, default: "/openapi", description: "Path of the OpenAPI document (features.swagger-ui)." },
} as const;

/** `_docs.py`: the document and the page. Throws for options no server can serve. */
export function swaggerFiles(pkg: { path: string }, options: SwaggerOptions, title: string, routes: ServerRoute[], generated: boolean): FileSpec[] {
  const docs = options["docs-route"] ?? "/docs";
  const openapi = options["openapi-route"] ?? "/openapi";
  if (docs === openapi) throw new Error("docs-route and openapi-route are the same path");
  if (!options["openapi-path"] && !generated) throw new Error("features.swagger-ui needs the openapi-path option");
  const taken = routes.find((r) => r.op.verb === "get" && [docs, openapi].includes(r.route.map((p) => (p.kind === "literal" ? p.text : "{}")).join("")));
  if (taken) throw new Error(`features.swagger-ui and '${taken.op.id}' serve the same path; change docs-route or openapi-route`);
  return [{ path: `${pkg.path}/_docs.py`, template: "python/file", data: { body: "python/server/docs", title, docs, openapi, source: options["openapi-path"] } }];
}
