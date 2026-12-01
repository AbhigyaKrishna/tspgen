import { MINIMUM_GO_VERSION, type GoServerRoute, type GoServerTransport } from "@abhigyakrishna/tspgen-go";

function literalSegment(segment: string): string {
  const bytes = Buffer.from(segment).toString("latin1");
  // Match PathUnescape's byte semantics, including invalid UTF-8 and malformed escapes.
  if (/%(?![0-9a-fA-F]{2})/.test(bytes)) return bytes;
  return bytes.replace(/%([0-9a-fA-F]{2})/g, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

/** Whole-segment, exact http.ServeMux routes conflict when neither path/method pair is more specific. */
export function serveMuxConflict(first: GoServerRoute, second: GoServerRoute): boolean {
  const methods = new Set([first.op.verb, second.op.verb]);
  if (methods.size > 1 && !(methods.has("GET") && methods.has("HEAD"))) return false;
  const firstSegments = first.path.split("/");
  const secondSegments = second.path.split("/");
  if (firstSegments.length !== secondSegments.length) return false;
  let firstSpecific = first.op.verb === "HEAD" && second.op.verb === "GET";
  let secondSpecific = second.op.verb === "HEAD" && first.op.verb === "GET";
  for (let index = 0; index < firstSegments.length; index++) {
    const firstSegment = firstSegments[index]!;
    const secondSegment = secondSegments[index]!;
    const firstWildcard = /^\{p[0-9]+(\.\.\.)?\}$/.test(firstSegment);
    const secondWildcard = /^\{p[0-9]+(\.\.\.)?\}$/.test(secondSegment);
    if ((firstWildcard && secondSegment === "{$}") || (secondWildcard && firstSegment === "{$}")) return false;
    if (!firstWildcard && !secondWildcard && literalSegment(firstSegment) !== literalSegment(secondSegment)) return false;
    firstSpecific ||= !firstWildcard && secondWildcard;
    secondSpecific ||= firstWildcard && !secondWildcard;
  }
  return firstSpecific === secondSpecific;
}

/** Go 1.22 http.ServeMux: method patterns, {name} and {name...} wildcards, {$} for an exact trailing slash. */
export const serveMuxTransport: GoServerTransport = {
  name: "HTTP",
  minimumVersion: MINIMUM_GO_VERSION,
  dependencies: [],
  routerType: "*http.ServeMux",
  callType: "*http.Request",
  call: "r",
  handlerTemplate: "nethttp-server/handler",
  runtimeTemplate: "nethttp-server/runtime",
  moduleTemplate: "go/dependent-mod",
  imports: [],
  reservedNames: [],
  prelude: [],
  abort: [],
  record: () => [],
  routeParam: (key, rest) => `{${key}${rest ? "..." : ""}}`,
  finishRoute: (path) => path.endsWith("/") ? `${path}{$}` : path,
  pathValue: (key) => ({ expression: `r.PathValue(${JSON.stringify(key)})`, fallible: false }),
  conflicts: serveMuxConflict,
};
