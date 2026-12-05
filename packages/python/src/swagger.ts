import {
  SWAGGER_ROUTE_PATTERN,
  SWAGGER_UI,
  validateSwaggerRoutes,
  type FileSpec,
  type SwaggerRouteOptions,
} from "@abhigyakrishna/tspgen-core";
import type { ServerRoute } from "./server.js";

export type SwaggerOptions = SwaggerRouteOptions;

/** Schema properties of the options `features.swagger-ui` reads. */
export const swaggerOptionSchemas = {
  "openapi-path": {
    type: "string",
    description:
      "OpenAPI document of features.swagger-ui: a file path, read when the document is requested, or an http(s) URL.",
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

/** `_docs.py`: the document and the page. Throws for options no server can serve. */
export function swaggerFiles(
  pkg: { path: string },
  options: SwaggerOptions,
  title: string,
  routes: ServerRoute[],
  generated: boolean,
): FileSpec[] {
  const { docs, openapi, source } = validateSwaggerRoutes(options, routes, { requireSource: !generated });
  return [
    {
      path: `${pkg.path}/_docs.py`,
      template: "python/file",
      data: { body: "python/server/docs", title, docs, openapi, source, swaggerUi: SWAGGER_UI },
    },
  ];
}
