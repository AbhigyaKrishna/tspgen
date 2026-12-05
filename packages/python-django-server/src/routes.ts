import type { RoutePiece } from "@abhigyakrishna/tspgen-python";

/** Django `path()` route: no leading slash, parameters as `<str:pN>`, catch-alls as `<path:pN>` (N: their position). */
export function djangoRoute(route: RoutePiece[]): string {
  let index = 0;
  return route
    .map((p) => (p.kind === "param" ? `<${p.catchAll ? "path" : "str"}:p${index++}>` : p.text))
    .join("")
    .replace(/^\/+/, "");
}

export function djangoRouteParams(route: RoutePiece[]): string[] {
  return route.filter((p) => p.kind === "param").map((p) => p.text);
}
