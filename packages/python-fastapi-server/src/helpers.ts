import type { PyOperation, PyParam, RoutePiece } from "@abhigyakrishna/tspgen-python";

/** A parameter FastAPI decodes itself: text-compatible values, exploded query arrays. */
function native(p: PyParam, nativePath: boolean): boolean {
  if (p.location === "path") return nativePath;
  if (p.json) return false;
  return !p.array || (p.location === "query" && p.explode);
}

function marker(p: PyParam): string {
  const alias = JSON.stringify(p.wireName);
  switch (p.location) {
    case "path":
      return "fastapi.Path()";
    case "query":
      return `fastapi.Query(alias=${alias})`;
    case "header":
      return `fastapi.Header(alias=${alias}, convert_underscores=False)`;
    case "cookie":
      return `fastapi.Cookie(alias=${alias})`;
  }
}

/** Path parameters are native when the operation has one route of plain `{name}` / `{name:path}` parameters. */
export function nativePath(op: PyOperation, routes: number): boolean {
  return routes === 1 && op.pieces.every((p) => p.kind === "literal" || !p.optional);
}

/**
 * Request bodies are decoded by the generated codecs, never by FastAPI: its JSON parsing goes through floats, which
 * would round `decimal` values, and non-JSON bodies need the operation's codec anyway.
 */
function nativeBody(_op: PyOperation): boolean {
  return false;
}

/** Route function parameters: required ones first (Python), then optional ones defaulting to None. */
export function routeParameters(op: PyOperation, routes: number): string[] {
  const path = nativePath(op, routes);
  const required: string[] = [];
  const optional: string[] = [];
  for (const p of op.params.filter((x) => native(x, path))) {
    const optionalParam = p.optional && p.location !== "path";
    const text = `${p.name}: _t.Annotated[${optionalParam ? `${p.annotation} | None` : p.annotation}, ${marker(p)}]`;
    if (optionalParam) optional.push(`${text} = None`);
    else required.push(text);
  }
  if (op.body && nativeBody(op)) {
    const text = `${op.body.name}: _t.Annotated[${op.body.optional ? `${op.body.annotation} | None` : op.body.annotation}, fastapi.Body()]`;
    if (op.body.optional) optional.push(`${text} = None`);
    else required.push(text);
  }
  return [op.webSocket ? "websocket: fastapi.WebSocket" : "request: fastapi.Request", ...required, ...optional];
}

/** Names of the parameters read by `_api.parse_args` instead of FastAPI. */
export function manualParams(op: PyOperation, routes: number): string[] {
  const path = nativePath(op, routes);
  return op.params.filter((p) => !native(p, path)).map((p) => p.name);
}

export function manualBody(op: PyOperation): boolean {
  return op.body !== undefined && !nativeBody(op);
}

/** Keyword arguments passed to the service method from FastAPI-decoded values. */
export function nativeArguments(op: PyOperation, routes: number): string[] {
  const path = nativePath(op, routes);
  return [
    ...op.params.filter((p) => native(p, path)).map((p) => `${p.name}=${p.name}`),
    ...(op.body && nativeBody(op) ? [`${op.body.name}=${op.body.name}`] : []),
  ];
}

/** Starlette path of a route: parameters as `{python_name}`, catch-alls as `{name:path}`. */
export function routePath(route: RoutePiece[]): string {
  return route.map((p) => (p.kind === "param" ? `{${p.text}${p.catchAll ? ":path" : ""}}` : p.text)).join("");
}

/** OpenAPI `responses` of fixed-status JSON responses. */
export function openApiResponses(op: PyOperation): string {
  const entries = op.responses
    .filter((r) => typeof r.statusCodes === "number" && r.body?.kind === "json")
    .map((r) => `${r.statusExpr}: {"model": ${r.body!.annotation}${r.description ? `, "description": ${JSON.stringify(r.description)}` : ""}}`);
  return `{${entries.join(", ")}}`;
}

export const fastapiHelpers = { routeParameters, manualParams, manualBody, nativeArguments, routePath, openApiResponses, nativePath };
