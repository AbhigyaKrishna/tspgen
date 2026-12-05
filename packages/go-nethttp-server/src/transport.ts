import { MINIMUM_GO_VERSION, type GoServerRoute, type GoServerTransport } from "@abhigyakrishna/tspgen-go";

function literalSegment(segment: string): string {
  const bytes = Buffer.from(segment).toString("latin1");
  // Match PathUnescape's byte semantics, including invalid UTF-8 and malformed escapes.
  if (/%(?![0-9a-fA-F]{2})/.test(bytes)) return bytes;
  return bytes.replaceAll(/%([0-9a-fA-F]{2})/g, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function segmentKind(segment: string): "multi" | "single" | "end" | "literal" {
  if (/^\{p[0-9]+\.\.\.\}$/.test(segment)) return "multi";
  if (/^\{p[0-9]+\}$/.test(segment)) return "single";
  if (segment === "{$}") return "end";
  return "literal";
}

/** Whole-segment, Go 1.22 http.ServeMux routes conflict when they overlap and neither is strictly more specific. */
export function serveMuxConflict(first: GoServerRoute, second: GoServerRoute): boolean {
  const methods = new Set([first.op.verb, second.op.verb]);
  if (methods.size > 1 && !(methods.has("GET") && methods.has("HEAD"))) return false;
  const firstSegments = first.path.split("/");
  const secondSegments = second.path.split("/");
  const firstHasMulti = firstSegments.length > 0 && segmentKind(firstSegments[firstSegments.length - 1]) === "multi";
  const secondHasMulti =
    secondSegments.length > 0 && segmentKind(secondSegments[secondSegments.length - 1]) === "multi";
  if (!firstHasMulti && !secondHasMulti && firstSegments.length !== secondSegments.length) return false;
  if (!firstHasMulti && firstSegments.length < secondSegments.length) return false;
  if (!secondHasMulti && secondSegments.length < firstSegments.length) return false;
  let firstSpecific = first.op.verb === "HEAD" && second.op.verb === "GET";
  let secondSpecific = second.op.verb === "HEAD" && first.op.verb === "GET";
  const length = Math.max(firstSegments.length, secondSegments.length);
  for (let index = 0; index < length; index++) {
    const firstSegment = index < firstSegments.length ? firstSegments[index] : firstSegments[firstSegments.length - 1];
    const secondSegment =
      index < secondSegments.length ? secondSegments[index] : secondSegments[secondSegments.length - 1];
    const firstKind = segmentKind(firstSegment);
    const secondKind = segmentKind(secondSegment);
    if (firstKind === "multi" && secondKind === "multi") continue;
    if (firstKind === "multi") {
      secondSpecific = true;
      continue;
    }
    if (secondKind === "multi") {
      firstSpecific = true;
      continue;
    }
    if (firstKind === "single" && secondKind === "single") continue;
    if (firstKind === "end" && secondKind === "end") continue;
    if (firstKind === "end" || secondKind === "end") return false;
    if (firstKind === "literal" && secondKind === "literal") {
      if (literalSegment(firstSegment) !== literalSegment(secondSegment)) return false;
      continue;
    }
    firstSpecific ||= firstKind === "literal" && secondKind === "single";
    secondSpecific ||= firstKind === "single" && secondKind === "literal";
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
  finishRoute: (path) => (path.endsWith("/") ? `${path}{$}` : path),
  pathValue: (key) => ({ expression: `r.PathValue(${JSON.stringify(key)})`, fallible: false }),
  pathSegment: (key, rest) => `pathSegment(r, ${key.slice(1)}, ${rest})`,
  conflicts: serveMuxConflict,
};
