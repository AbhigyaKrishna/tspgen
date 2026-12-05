import { NoTarget, type Program } from "@typespec/compiler";
import { pathTemplateSegments, reportDiagnostic, type PathPiece } from "@abhigyakrishna/tspgen-core";
import type { TsOperation } from "@abhigyakrishna/tspgen-typescript";

/**
 * How an operation is routed: an Express path string (`/pets/:id`, `{/:id}`, `*path`) when its URI template has
 * one, else a RegExp source with a named group per path parameter. `groups` maps each path parameter's wire name
 * to its `req.params` key; parameters missing from it (fragments, which never reach a server) are always absent.
 */
export interface ExpressRoute {
  path?: string;
  regex?: string;
  groups: Map<string, string>;
  /** Segment-by-segment specificity rank for sorting WebSocket / RegExp routes. */
  rank?: number[];
}

function expression(piece: PathPiece): string {
  return piece.kind === "literal" ? piece.text : `{${piece.operator}${piece.name}}`;
}

/** Literal route text with Express 5 (path-to-regexp 8) reserved characters escaped. */
function literal(text: string): string {
  return text.replaceAll(/[{}()[\]+?!:*\\]/g, (c) => `\\${c}`);
}

const identifier = (wire: string) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(wire);
const name = (wire: string) => (identifier(wire) ? wire : JSON.stringify(wire));
const escapeRegex = (text: string) =>
  text
    .replaceAll(/[.*+?^${}()|[\]\\/]/g, "\\$&")
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

/** The Express path string, or undefined when the template needs a RegExp. */
function stringRoute(op: TsOperation, segments: PathPiece[][]): string | undefined {
  const param = (wire: string) => op.params.find((p) => p.location === "path" && p.wireName === wire);
  let out = "";
  for (const [index, pieces] of segments.entries()) {
    const last = index === segments.length - 1;
    if (pieces.length === 1 && pieces[0].kind === "param") {
      const piece = pieces[0];
      const optional = param(piece.name)?.optional ?? false;
      if (piece.operator === "/" || (piece.operator === "" && (!optional || last))) {
        out += optional ? `{/:${name(piece.name)}}` : `/:${name(piece.name)}`;
        continue;
      }
      if (piece.operator === "+" && last) {
        out += optional ? `{/*${name(piece.name)}}` : `/*${name(piece.name)}`;
        continue;
      }
      return undefined;
    }
    let segment = "/";
    for (const piece of pieces) {
      if (piece.kind === "literal") segment += literal(piece.text);
      else if (piece.operator === "" && !piece.continued && !param(piece.name)?.optional)
        segment += `:${name(piece.name)}`;
      else return undefined;
    }
    out += segment;
  }
  return out === "" ? "/" : out;
}

/**
 * The route of an operation's URI template. Every RFC 6570 path operator is served: simple, reserved (`+`),
 * segment (`/`), label (`.`) and matrix (`;`) expressions, also several variables in one expression and
 * optional parameters anywhere. A required fragment (`#`) parameter cannot be received (browsers and fetch never
 * send fragments): `unsupported-path-expression`, undefined.
 */
export function expressRoute(program: Program, op: TsOperation, forceRegex = false): ExpressRoute | undefined {
  const segments = pathTemplateSegments(op.uriTemplate ?? op.path);
  const param = (wire: string) => op.params.find((p) => p.location === "path" && p.wireName === wire);
  const fragment = segments
    .flat()
    .find((p) => p.kind === "param" && p.operator === "#" && param(p.name) && !param(p.name)!.optional);
  if (fragment) {
    reportDiagnostic(program, {
      code: "unsupported-path-expression",
      format: {
        operation: op.id,
        expression: expression(fragment),
        target: "the Express server",
        reason: "URI fragments are never sent to a server; make the parameter optional",
      },
      target: NoTarget,
    });
    return undefined;
  }
  const path = forceRegex ? undefined : stringRoute(op, segments);
  if (path !== undefined) {
    const groups = new Map(op.params.filter((p) => p.location === "path").map((p) => [p.wireName, p.wireName]));
    return { path, groups };
  }
  const groups = new Map<string, string>();
  const group = (wire: string) => {
    const key = `p${groups.size}`;
    groups.set(wire, key);
    return key;
  };
  let source = "^";
  const segmentRank: number[] = [];
  for (const pieces of segments) {
    const own = pieces.length === 1 && pieces[0].kind === "param" && pieces[0].operator === "/";
    if (!own) source += "\\/";
    let maxPieceRank = 0;
    for (let j = 0; j < pieces.length; j++) {
      const piece = pieces[j];
      if (piece.kind === "literal") {
        source += escapeRegex(piece.text);
        continue;
      }
      if (piece.operator === "#") continue;
      maxPieceRank = Math.max(maxPieceRank, piece.operator === "+" ? 2 : 1);
      const optional = param(piece.name)?.optional ?? false;
      const next = pieces[j + 1];
      const hasCommaFollower = next?.kind === "param" && next.continued;
      const value =
        piece.operator === "+"
          ? ".+?"
          : piece.operator === "."
            ? "[^/]*?"
            : piece.operator === ";"
              ? "[^/;]*"
              : hasCommaFollower || piece.continued
                ? "[^/,]+"
                : "[^/]+";
      const prefix =
        piece.operator === "/"
          ? "\\/"
          : piece.operator === "."
            ? "\\."
            : piece.operator === ";"
              ? `;${escapeRegex(piece.name)}=`
              : piece.continued
                ? ","
                : "";
      const capture = `(?<${group(piece.name)}>${value})`;
      source += optional ? `(?:${prefix}${capture})?` : prefix + capture;
    }
    segmentRank.push(maxPieceRank);
  }
  if (source === "^") source += "\\/";
  return { regex: `${source}\\/?$`, groups, rank: segmentRank };
}

/**
 * Sort key so that, segment by segment, literals come before parameters and parameters before wildcards: Express
 * matches routes in registration order, so `/pets/search` must precede `/pets/:id`. RegExp routes go last.
 */
function routeRank(route: ExpressRoute, useSegmentRank = false): number[] {
  if (route.regex !== undefined) return useSegmentRank && route.rank ? route.rank : [3];
  const tokens = route.path!.match(/\{[^}]+\}|[^/]+/g) ?? [];
  return tokens.map((s) =>
    s.startsWith("*") || s.startsWith("{/*") ? 2 : s.startsWith(":") || s.startsWith("{/:") ? 1 : 0,
  );
}

export function compareRoutes(a: ExpressRoute, b: ExpressRoute, useSegmentRank = false): number {
  const ra = routeRank(a, useSegmentRank);
  const rb = routeRank(b, useSegmentRank);
  for (let i = 0; i < Math.max(ra.length, rb.length); i++) {
    const x = ra[i] ?? -1;
    const y = rb[i] ?? -1;
    if (x !== y) return x - y;
  }
  return 0;
}
