import { posix } from "node:path";
import type { GoServerOptions } from "../options.js";
import type { GoIR } from "../transform.js";
import type { GoServerRoute } from "./routes.js";
import type { GoServerTransport } from "./transport.js";

const SWAGGER_UI = "https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0";
const CSS_INTEGRITY = "sha384-z/AtSaOHGn5MJ5auAHXUypohywlIWLBZo1jeGmhdpVIbCnFhxAH92cwdV41oyINc";
const BUNDLE_INTEGRITY = "sha384-fUpRgC19yPykTqzdrUbdAg8NTiu16NEKf9U12J+IJWCg8/1mEI8f2+PEIz60Wyd+";

const escapeHTML = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
/** A JavaScript string literal safe inside a script element. */
const scriptString = (value: string) => JSON.stringify(value).replace(/[<>&]/g, (char) => `\\x${char.charCodeAt(0).toString(16)}`);

export interface ServerDocs {
  docsRoute: string;
  openapiRoute: string;
  /** Go string literals. */
  page: string;
  path: string;
  url: boolean;
}

/** `features.swagger-ui`: the documentation routes, checked against the API's. */
export function serverDocs(options: GoServerOptions, ir: GoIR, routes: GoServerRoute[], transport: GoServerTransport): ServerDocs {
  const path = options["openapi-path"];
  if (!path) throw new Error("features.swagger-ui needs the openapi-path option (a file path or URL).");
  const docsRoute = options["docs-route"] ?? "/docs";
  const openapiRoute = options["openapi-route"] ?? "/openapi";
  if (docsRoute === openapiRoute) throw new Error("docs-route and openapi-route must differ.");
  for (const route of [docsRoute, openapiRoute]) {
    const candidate = { op: { verb: "GET" }, path: route } as GoServerRoute;
    const conflict = routes.find((item) => item.op.verb === "GET" && (item.path === route || transport.conflicts?.(item, candidate)));
    if (conflict) throw new Error(`The swagger-ui route ${route} conflicts with ${conflict.op.id} (${conflict.path}); set docs-route and openapi-route.`);
  }
  const title = escapeHTML(ir.api.services[0]?.title ?? ir.api.services[0]?.name ?? "API");
  // Relative to the page, so that a mounted prefix applies to both.
  const document = posix.relative(posix.dirname(docsRoute), openapiRoute);
  const page = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    `<link rel="stylesheet" href="${SWAGGER_UI}/swagger-ui.css" integrity="${CSS_INTEGRITY}" crossorigin="anonymous">`,
    "</head>",
    "<body>",
    '<div id="swagger-ui"></div>',
    `<script src="${SWAGGER_UI}/swagger-ui-bundle.js" integrity="${BUNDLE_INTEGRITY}" crossorigin="anonymous"></script>`,
    `<script>SwaggerUIBundle({ url: ${scriptString(document)}, dom_id: "#swagger-ui" });</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
  return { docsRoute, openapiRoute, page: JSON.stringify(page), path: JSON.stringify(path), url: /^https?:\/\//i.test(path) };
}
