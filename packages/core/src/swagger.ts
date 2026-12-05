import type { RoutePiece } from "./routes.js";

/** Pinned Swagger UI CDN assets and Subresource Integrity digests shared by every server target. */
export const SWAGGER_UI = {
  version: "5.36.0",
  cdn: "https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0",
  cssIntegrity: "sha384-z/AtSaOHGn5MJ5auAHXUypohywlIWLBZo1jeGmhdpVIbCnFhxAH92cwdV41oyINc",
  jsIntegrity: "sha384-fUpRgC19yPykTqzdrUbdAg8NTiu16NEKf9U12J+IJWCg8/1mEI8f2+PEIz60Wyd+",
} as const;

export const SWAGGER_ROUTE_PATTERN = "^/[A-Za-z0-9._~-]+(/[A-Za-z0-9._~-]+)*$";

export interface SwaggerRouteOptions {
  "openapi-path"?: string;
  "docs-route"?: string;
  "openapi-route"?: string;
}

export interface ValidatedSwaggerRoutes {
  docs: string;
  openapi: string;
  source: string | undefined;
}

/**
 * Validates `docs-route`, `openapi-route`, and `openapi-path` options against the API's GET routes.
 * Throws descriptive errors for missing source, colliding docs/openapi routes, or clashes with API routes.
 */
export function validateSwaggerRoutes(
  options: SwaggerRouteOptions,
  routes: readonly { op: { id: string; verb: string }; route: readonly RoutePiece[] }[],
  { requireSource = true }: { requireSource?: boolean } = {},
): ValidatedSwaggerRoutes {
  const docs = options["docs-route"] ?? "/docs";
  const openapi = options["openapi-route"] ?? "/openapi";
  if (docs === openapi) throw new Error("docs-route and openapi-route are the same path");
  if (!options["openapi-path"] && requireSource) throw new Error("features.swagger-ui needs the openapi-path option");
  const taken = routes.find(
    (r) =>
      r.op.verb.toLowerCase() === "get" &&
      [docs, openapi].includes(r.route.map((p) => (p.kind === "literal" ? p.text : "{}")).join("")),
  );
  if (taken)
    throw new Error(`features.swagger-ui and '${taken.op.id}' serve the same path; change docs-route or openapi-route`);
  return { docs, openapi, source: options["openapi-path"] };
}
