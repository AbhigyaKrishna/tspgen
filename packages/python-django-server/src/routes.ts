import type { RoutePiece } from "@abhigyakrishna/tspgen-python";

/** Django `path()` route: no leading slash, parameters as `<str:name>`, catch-alls as `<path:name>`. */
export function djangoRoute(route: RoutePiece[]): string {
  return route.map((p) => (p.kind === "param" ? `<${p.catchAll ? "path" : "str"}:${p.text}>` : p.text)).join("").replace(/^\/+/, "");
}
