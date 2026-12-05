import type { PyOperation, RoutePiece } from "@abhigyakrishna/tspgen-python";

export function routeParameters(op: PyOperation): string[] {
  return [op.webSocket ? "websocket: fastapi.WebSocket" : "request: fastapi.Request"];
}

/** Names of the parameters read by `_api.parse_args`. */
export function manualParams(op: PyOperation): string[] {
  return op.params.map((p) => p.name);
}

export function manualBody(op: PyOperation): boolean {
  return op.body !== undefined;
}

/** Starlette path of a route: parameters as `{python_name}`, catch-alls as `{name:path}`. */
export function routePath(route: RoutePiece[]): string {
  return route.map((p) => (p.kind === "param" ? `{${p.text}${p.catchAll ? ":path" : ""}}` : p.text)).join("");
}

/** OpenAPI `responses` of fixed-status JSON responses. */
export function openApiResponses(op: PyOperation): string {
  const entries = op.responses
    .filter((r) => typeof r.statusCodes === "number" && r.body?.kind === "json")
    .map(
      (r) =>
        `${r.statusExpr}: {"model": ${r.body!.annotation}${r.description ? `, "description": ${JSON.stringify(r.description)}` : ""}}`,
    );
  return `{${entries.join(", ")}}`;
}

export const fastapiHelpers = { routeParameters, manualParams, manualBody, routePath, openApiResponses };
