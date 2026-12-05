import { NoTarget, type Program } from "@typespec/compiler";
import { pathTemplateSegments, reportDiagnostic, type PathPiece } from "@abhigyakrishna/tspgen-core";
import { listElement, type KtOperation, type KtParam } from "@abhigyakrishna/tspgen-kotlin";

/** A path parameter read from a Ktor tailcard (`{name...}`): its segments joined with "/". */
export type TailcardParam = KtParam & { tailcard?: true; expansion?: PathExpansion };

/** The expression a list or map path parameter is expanded by. */
export interface PathExpansion {
  operator: string;
  explode: boolean;
}

/** An operation with every route it answers on (optional parameters Ktor has no syntax for route with and without them); dslRoute: one type-safe resources cannot express. */
export type RoutedOperation = KtOperation & { routePaths?: string[]; dslRoute?: boolean };

function expression(piece: PathPiece): string {
  return piece.kind === "literal" ? piece.text : `{${piece.operator}${piece.name}}`;
}

/**
 * The Ktor route of an operation's URI template: optional parameters as `{name?}` (also `{/name}` segments), a
 * trailing `{+name}` as a tailcard `{name...}`, label and matrix parameters after a literal prefix, optional ones with a
 * second route without them. Routes type-safe resources cannot express are DSL routes in every style.
 * Fragment expressions, several parameters of one expression, and parameters sharing a segment with other text in an
 * optional or reserved form, have no Ktor route syntax and are reported (`unsupported-path-expression`); the simplified path is kept for them.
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
  const skippable = new Map<number, string>();
  const expansions = new Map<string, PathExpansion>();
  const multiple = (p: KtParam | undefined) =>
    p !== undefined && !p.type.encodedParam && (listElement(p.type) ?? p.type.value) !== undefined;
  /** `.{name}` / `;name={name}`; undefined when reported. */
  const prefixed = (piece: PathPiece & { kind: "param" }, alone: boolean, index: number): string | undefined => {
    const p = param(piece.name);
    if (piece.operator === "#" || piece.operator === "+" || !p)
      return unsupported(piece, "Ktor routes have no fragment or inner reserved parameters");
    if (!alone || piece.continued)
      return unsupported(piece, "a label or matrix parameter must be the only one of its path segment");
    if (p.optional) {
      const rest = segments[index].map((x) => (x.kind === "literal" ? x.text : "")).join("");
      if (rest === "" && index < segments.length - 1)
        return unsupported(
          piece,
          "an optional label or matrix segment before the last one expands to an empty segment",
        );
      // A last segment left empty keeps its slash.
      skippable.set(index, rest === "" ? "/" : rest);
    }
    if (multiple(p)) {
      expansions.set(piece.name, { operator: piece.operator, explode: p.explode });
    }
    const named = piece.operator === ";" && !(p.explode && multiple(p));
    return `${piece.operator}${named ? `${piece.name}=` : ""}{${piece.name}}`;
  };
  const route = segments.map((pieces, index) => {
    if (pieces.length === 1 && pieces[0].kind === "param") {
      const piece = pieces[0];
      const p = param(piece.name);
      const last = index === segments.length - 1;
      if (p && p.explode && piece.operator === "/" && multiple(p)) {
        if (!last) return unsupported(piece, "an exploded path-segment list must be the last path segment");
        tailcards.add(piece.name);
        expansions.set(piece.name, { operator: "/", explode: true });
        return `{${piece.name}...}`;
      }
      if (p?.type?.value && multiple(p) && piece.operator !== "." && piece.operator !== ";") {
        expansions.set(piece.name, { operator: piece.operator, explode: p.explode });
      }
      if (p?.optional && !last) {
        if (piece.operator !== "/")
          return unsupported(
            piece,
            "an optional simple parameter before the last segment expands to an empty segment; use {/name}",
          );
        skippable.set(index, "");
        return `{${piece.name}}`;
      }
      if (piece.operator === "" || piece.operator === "/") return p?.optional ? `{${piece.name}?}` : `{${piece.name}}`;
      if (piece.operator === "+") {
        if (index !== segments.length - 1)
          return unsupported(piece, "a reserved (slash-preserving) parameter must be the last path segment");
        tailcards.add(piece.name);
        return p?.optional ? `{${piece.name}...}` : `{${piece.name}...}`;
      }
      return prefixed(piece, true, index);
    }
    return pieces
      .map((piece) => {
        if (piece.kind === "literal") return piece.text;
        if (piece.operator !== "")
          return prefixed(piece, pieces.filter((x) => x.kind === "param").length === 1, index) ?? expression(piece);
        if (param(piece.name)?.optional)
          return unsupported(piece, "an optional parameter must occupy a whole path segment") ?? `{${piece.name}}`;
        const p = param(piece.name);
        if (p?.type.value && multiple(p)) expansions.set(piece.name, { operator: "", explode: p.explode });
        return `{${piece.name}}`;
      })
      .join("");
  });
  if (route.some((segment) => segment === undefined)) return op;
  const path = `/${route.join("/")}`;
  if (path === op.path && tailcards.size === 0 && skippable.size === 0 && expansions.size === 0) return op;
  // Every combination of present and absent skippable segments, the full route first.
  let routes: string[][] = [route as string[]];
  for (const [index, without] of skippable)
    routes = routes.flatMap((r) => [r, r.map((segment, i) => (i === index ? without : segment))]);
  const routePaths = routes.map((r) => `/${r.filter((segment) => segment !== "").join("/")}`.replace(/\/+$/, "/"));
  return {
    ...op,
    path,
    ...(style === "resources" && (tailcards.size > 0 || skippable.size > 0 || expansions.size > 0)
      ? { dslRoute: true }
      : {}),
    ...(routePaths.length > 1 ? { routePaths } : {}),
    params: op.params.map((p): TailcardParam => {
      const expansion = p.location === "path" ? expansions.get(p.wireName) : undefined;
      return {
        ...p,
        ...(p.location === "path" && tailcards.has(p.wireName) ? { tailcard: true as const } : {}),
        ...(expansion ? { expansion } : {}),
      };
    }),
  };
}
