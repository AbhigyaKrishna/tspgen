import { pathTemplateSegments, reportDiagnostic, type PathPiece } from "@abhigyakrishna/tspgen-core";
import type { KtOperation, KtParam } from "@abhigyakrishna/tspgen-kotlin";
import { NoTarget, type Program } from "@typespec/compiler";

/** A path parameter read from a Ktor tailcard (`{name...}`): its segments joined with "/". */
export type TailcardParam = KtParam & { tailcard?: true };

/** An operation with every route it answers on (`{/name}` segments before the end route with and without them). */
export type RoutedOperation = KtOperation & { routePaths?: string[] };

function expression(piece: PathPiece): string {
  return piece.kind === "literal" ? piece.text : `{${piece.operator}${piece.name}}`;
}

/**
 * The Ktor route of an operation's URI template: optional parameters as `{name?}` (also `{/name}` segments), a
 * trailing `{+name}` as a tailcard `{name...}` (DSL routing only). Label, matrix and fragment expressions, and
 * parameters sharing a segment with other text in an optional or reserved form, have no Ktor route syntax and are
 * reported (`unsupported-path-expression`); the simplified path is kept for them.
 */
export function withRoute(program: Program, op: KtOperation, style: "dsl" | "resources"): RoutedOperation {
  const segments = pathTemplateSegments(op.uriTemplate ?? op.path);
  const param = (name: string) => op.params.find((p) => p.location === "path" && p.wireName === name);
  const tailcards = new Set<string>();
  const unsupported = (piece: PathPiece, reason: string): undefined => {
    reportDiagnostic(program, {
      code: "unsupported-path-expression",
      format: { operation: op.id, expression: expression(piece), target: "the Ktor server", reason },
      target: NoTarget,
    });
    return undefined;
  };
  // Ktor's {name?} only matches at the end of a route: earlier optional segments get one route with and one without.
  const skippable = new Set<number>();
  const route = segments.map((pieces, index) => {
    if (pieces.length === 1 && pieces[0]!.kind === "param") {
      const piece = pieces[0]!;
      const p = param(piece.name);
      const last = index === segments.length - 1;
      if (p?.optional && !last) {
        if (piece.operator !== "/") return unsupported(piece, "an optional simple parameter before the last segment expands to an empty segment; use {/name}");
        if (style !== "dsl") return unsupported(piece, "type-safe resources cannot route an optional segment before the end; use routing-style dsl");
        skippable.add(index);
        return `{${piece.name}}`;
      }
      if (piece.operator === "" || piece.operator === "/") return p?.optional ? `{${piece.name}?}` : `{${piece.name}}`;
      if (piece.operator === "+") {
        if (index !== segments.length - 1) return unsupported(piece, "a reserved (slash-preserving) parameter must be the last path segment");
        if (style !== "dsl") return unsupported(piece, "type-safe resources cannot read a tailcard into a string; use routing-style dsl");
        tailcards.add(piece.name);
        return p?.optional ? `{${piece.name}...}` : `{${piece.name}...}`;
      }
      return unsupported(piece, "Ktor routes have no label, matrix or fragment parameters");
    }
    return pieces.map((piece) => {
      if (piece.kind === "literal") return piece.text;
      if (piece.operator !== "") return unsupported(piece, "Ktor routes have no label, matrix or fragment parameters") ?? expression(piece);
      if (param(piece.name)?.optional) return unsupported(piece, "an optional parameter must occupy a whole path segment") ?? `{${piece.name}}`;
      return `{${piece.name}}`;
    }).join("");
  });
  if (route.some((segment) => segment === undefined)) return op;
  const path = `/${route.join("/")}`;
  if (path === op.path && tailcards.size === 0 && skippable.size === 0) return op;
  // Every combination of present and absent skippable segments, the full route first.
  let routes: string[][] = [route as string[]];
  for (const index of skippable) routes = routes.flatMap((r) => [r, r.map((segment, i) => (i === index ? "" : segment))]);
  const routePaths = routes.map((r) => `/${r.filter((segment) => segment !== "").join("/")}`);
  return {
    ...op,
    path,
    ...(routePaths.length > 1 ? { routePaths } : {}),
    params: op.params.map((p): TailcardParam => (p.location === "path" && tailcards.has(p.wireName) ? { ...p, tailcard: true } : p)),
  };
}
