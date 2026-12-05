import type { ServerRoute } from "./server.js";

const ROUTE = "^/[A-Za-z0-9._~-]+(/[A-Za-z0-9._~-]+)*$";

export interface SwaggerOptions {
  "openapi-path"?: string;
  "docs-route"?: string;
  "openapi-route"?: string;
}

export const swaggerOptionSchemas = {
  "openapi-path": {
    type: "string",
    description: "OpenAPI document of features.swagger-ui: a file path (read on each request) or an http(s) URL.",
  },
  "docs-route": { type: "string", pattern: ROUTE, default: "/docs", description: "Path of the Swagger UI page (features.swagger-ui)." },
  "openapi-route": { type: "string", pattern: ROUTE, default: "/openapi", description: "Path of the OpenAPI document (features.swagger-ui)." },
} as const;

export function validateSwaggerOptions(options: SwaggerOptions, routes: ServerRoute[]): { docs: string; openapi: string; source: string } {
  const docs = options["docs-route"] ?? "/docs";
  const openapi = options["openapi-route"] ?? "/openapi";
  if (docs === openapi) throw new Error("docs-route and openapi-route are the same path");
  if (!options["openapi-path"]) throw new Error("features.swagger-ui needs the openapi-path option");
  const taken = routes.find((r) => r.op.verb === "get" && [docs, openapi].includes(r.route.map((p) => (p.kind === "literal" ? p.text : "{}")).join("")));
  if (taken) throw new Error(`features.swagger-ui and '${taken.op.id}' serve the same path; change docs-route or openapi-route`);
  return { docs, openapi, source: options["openapi-path"] };
}
