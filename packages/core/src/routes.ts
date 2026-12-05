/** One piece of an operation's RFC 6570 path template before server route expansion. */
export interface TemplatePathPiece {
  kind: "literal" | "param";
  /** Literal text, or the language-side parameter name. */
  text: string;
  /** RFC 6570 operator of a parameter: "" simple, "+" reserved, "#", "/", ".", ";". */
  operator?: string;
  /** An array or structured value written with an explode modifier (`{/a*}`). */
  exploded?: "array" | "record";
  /** Not the first variable of its expression (`{a,b}`). */
  continued?: boolean;
  /** Wire name of the parameter (defaults to `text`). */
  wire?: string;
  optional?: boolean;
}

/** One piece of an expanded concrete server route. */
export type RoutePiece =
  | { kind: "literal"; text: string }
  | { kind: "param"; text: string; wire: string; catchAll: boolean };

/**
 * Expands RFC 6570 path pieces into concrete server routes (one per combination of present optional parameters,
 * with reserved expansions and exploded path segments marked as catch-alls). Throws for `#fragment` expressions.
 */
export function routeVariants(pieces: readonly TemplatePathPiece[]): RoutePiece[][] {
  let variants: RoutePiece[][] = [[]];
  const add = (next: RoutePiece[]) => {
    variants = variants.map((v) => [...v, ...next]);
  };
  for (const piece of pieces) {
    if (piece.kind === "literal") {
      add([{ kind: "literal", text: piece.text }]);
      continue;
    }
    const op = piece.operator ?? "";
    if (op === "#") throw new Error(`path expression '{#${piece.wire ?? piece.text}}'`);
    const param: RoutePiece = {
      kind: "param",
      text: piece.text,
      wire: piece.wire ?? piece.text,
      catchAll: op === "+" || (op === "/" && piece.exploded !== undefined),
    };
    const prefix =
      op === ";"
        ? piece.exploded === "record"
          ? ";"
          : `;${piece.wire ?? piece.text}=`
        : op === "/" || op === "."
          ? op
          : piece.continued
            ? ","
            : "";
    const present: RoutePiece[] = prefix ? [{ kind: "literal", text: prefix }, param] : [param];
    if (!piece.optional) add(present);
    else variants = variants.flatMap((v) => [[...v, ...present], v]);
  }
  return variants.map((v) => {
    const merged: RoutePiece[] = [];
    for (const piece of v) {
      const prev = merged[merged.length - 1];
      if (piece.kind === "literal" && prev?.kind === "literal") prev.text += piece.text;
      else merged.push({ ...piece });
    }
    for (const piece of merged) if (piece.kind === "literal") piece.text = piece.text.replace(/\/{2,}/g, "/");
    if (merged.length === 0) merged.push({ kind: "literal", text: "/" });
    return merged;
  });
}

/** Path segments of a route, ranked 0 (literal), 1 (literal with a parameter), 2 (whole parameter), or 3 (catch-all). */
function segmentRanks(pieces: readonly RoutePiece[]): { text: string; rank: number }[] {
  const segments: { text: string; literal: boolean; param: boolean; catchAll: boolean }[] = [
    { text: "", literal: false, param: false, catchAll: false },
  ];
  for (const piece of pieces) {
    if (piece.kind === "param") {
      const last = segments[segments.length - 1]!;
      last.text += "{}";
      last.param = true;
      last.catchAll ||= piece.catchAll;
      continue;
    }
    piece.text.split("/").forEach((chunk, i) => {
      if (i > 0) segments.push({ text: "", literal: false, param: false, catchAll: false });
      const last = segments[segments.length - 1]!;
      last.text += chunk;
      if (chunk) last.literal = true;
    });
  }
  return segments
    .filter((s) => s.text !== "")
    .map((s) => ({ text: s.text, rank: s.catchAll ? 3 : !s.param ? 0 : s.literal ? 1 : 2 }));
}

/**
 * Compares routes for routers that match them in order: at the first differing segment, a literal sorts before a
 * partial parameter, a whole-segment parameter, then a catch-all; otherwise non-catch-all and longer routes first.
 */
export function compareRoutes(a: readonly RoutePiece[], b: readonly RoutePiece[]): number {
  const x = segmentRanks(a);
  const y = segmentRanks(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i]!.text === y[i]!.text && x[i]!.rank === y[i]!.rank) continue;
    const diff = x[i]!.rank - y[i]!.rank;
    if (diff !== 0) return diff;
    if (x[i]!.rank === 1) {
      const longer = y[i]!.text.indexOf("{}") - x[i]!.text.indexOf("{}") || y[i]!.text.length - x[i]!.text.length;
      if (longer !== 0) return longer;
    }
    break;
  }
  const catchAll = (s: { rank: number }[]) => (s.some((r) => r.rank === 3) ? 1 : 0);
  return catchAll(x) - catchAll(y) || y.length - x.length;
}

/** Stable specificity sort of routes (most-specific first). */
export function sortRoutes<T extends { route: readonly RoutePiece[] }>(routes: readonly T[]): T[] {
  return routes
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => compareRoutes(a.entry.route, b.entry.route) || a.index - b.index)
    .map(({ entry }) => entry);
}

/** Canonical shape string of a route (`{*}` for catch-alls, `{}` for segment params). */
export function routeShape(route: readonly RoutePiece[]): string {
  return route.map((p) => (p.kind === "literal" ? p.text : p.catchAll ? "{*}" : "{}")).join("");
}

/** Minimal operation view needed for `@sharedRoute` media-type conflict checks. */
export interface NegotiableOperation {
  id: string;
  verb: string;
  webSocket?: boolean;
  consumes?: (string | null)[];
  produces: string[];
}

function normalizeMediaType(type: string | null): string {
  return type === null ? "" : type.split(";")[0]!.trim().toLowerCase();
}

function disjointMediaTypes(a: (string | null)[], b: (string | null)[]): boolean {
  const left = new Set(a.map(normalizeMediaType));
  return !b.some((type) => left.has(normalizeMediaType(type)));
}

/** Whether request `Content-Type` or `Accept` headers distinguish two operations sharing a method and path. */
export function distinguishableByMediaType(
  a: Pick<NegotiableOperation, "consumes" | "produces">,
  b: Pick<NegotiableOperation, "consumes" | "produces">,
): boolean {
  if (disjointMediaTypes(a.consumes ?? [null], b.consumes ?? [null])) return true;
  return a.produces.length > 0 && b.produces.length > 0 && disjointMediaTypes(a.produces, b.produces);
}

/**
 * Groups ordered routes sharing a method and path shape (`@sharedRoute`) so servers can dispatch by media type.
 * Routes that cannot be distinguished from an earlier operation in the set invoke `onConflict` (once per op id)
 * and are omitted.
 */
export function groupRouteSets<T extends { op: NegotiableOperation; route: readonly RoutePiece[] }>(
  routes: readonly T[],
  onConflict: (entry: T, clash: T) => void,
): T[][] {
  const sets = new Map<string, T[]>();
  const reported = new Set<string>();
  for (const entry of routes) {
    const key = `${entry.op.webSocket ? "ws" : entry.op.verb} ${routeShape(entry.route)}`;
    const set = sets.get(key);
    if (!set) {
      sets.set(key, [entry]);
      continue;
    }
    if (set.some((other) => other.op === entry.op)) continue;
    const clash = entry.op.webSocket ? set[0] : set.find((other) => !distinguishableByMediaType(other.op, entry.op));
    if (!clash) {
      set.push(entry);
    } else if (!reported.has(entry.op.id)) {
      reported.add(entry.op.id);
      onConflict(entry, clash);
    }
  }
  return [...sets.values()];
}
