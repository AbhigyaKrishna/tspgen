import {
  SWAGGER_ROUTE_PATTERN,
  SWAGGER_UI,
  validateSwaggerRoutes,
  type SwaggerRouteOptions,
} from "@abhigyakrishna/tspgen-core";
import type { ServerRoute } from "./server.js";

export type SwaggerOptions = SwaggerRouteOptions;

export const swaggerOptionSchemas = {
  "openapi-path": {
    type: "string",
    description: "OpenAPI document of features.swagger-ui: a file path (read on each request) or an http(s) URL.",
  },
  "docs-route": {
    type: "string",
    pattern: SWAGGER_ROUTE_PATTERN,
    default: "/docs",
    description: "Path of the Swagger UI page (features.swagger-ui).",
  },
  "openapi-route": {
    type: "string",
    pattern: SWAGGER_ROUTE_PATTERN,
    default: "/openapi",
    description: "Path of the OpenAPI document (features.swagger-ui).",
  },
} as const;

export function validateSwaggerOptions(
  options: SwaggerOptions,
  routes: ServerRoute[],
): { docs: string; openapi: string; source: string; ui: typeof SWAGGER_UI } {
  const validated = validateSwaggerRoutes(options, routes, { requireSource: true });
  return { docs: validated.docs, openapi: validated.openapi, source: validated.source!, ui: SWAGGER_UI };
}
