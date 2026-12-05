import { pathTemplateSegments, type PathPiece } from "@abhigyakrishna/tspgen-core";
import type { GoOperation } from "../transform.js";

/** One step building a client request path: literal text, or a parameter's escaped value with its prefix. */
export type PathStep =
  | { literal: string }
  | {
      param: number;
      prefix: string;
      continuedPrefix?: string;
      group?: number;
      optional: boolean;
      reserved: boolean;
      operator?: "/" | "." | ";";
    };

/**
 * Steps expanding the operation's URI template (RFC 6570: `{/id}` segments, `{+path}` reserved, `{.ext}` labels,
 * `{;name}` parameters; absent optional parameters expand to nothing); undefined when every path parameter is a
 * required simple `{name}` (the plain `strings.ReplaceAll` path).
 */
export function pathSteps(op: GoOperation): PathStep[] | undefined {
  const segments = pathTemplateSegments(op.uriTemplate ?? op.path);
  const index = (name: string) => op.params.findIndex((p) => p.location === "path" && p.wireName === name);
  const simple = (piece: PathPiece) =>
    piece.kind === "literal" ||
    (piece.operator === "" && !piece.continued && index(piece.name) >= 0 && !op.params[index(piece.name)].optional);
  if (segments.every((s) => s.every(simple))) return undefined;
  const steps: PathStep[] = [];
  let nextGroup = 0;
  for (const pieces of segments) {
    const only = pieces[0];
    if (pieces.length === 1 && only.kind === "param" && only.operator === "/") {
      const i = index(only.name);
      if (i >= 0) {
        steps.push({ param: i, prefix: "/", optional: op.params[i].optional, reserved: false, operator: "/" });
        continue;
      }
    }
    steps.push({ literal: "/" });
    let activeGroup: number | undefined;
    for (let pos = 0; pos < pieces.length; pos++) {
      const piece = pieces[pos];
      if (piece.kind === "literal") {
        activeGroup = undefined;
        steps.push({ literal: piece.text });
        continue;
      }
      const i = index(piece.name);
      if (i < 0) {
        activeGroup = undefined;
        steps.push({ literal: `{${piece.name}}` });
        continue;
      }
      const next = pieces[pos + 1];
      if (!piece.continued) {
        activeGroup = next?.kind === "param" && next.continued ? nextGroup++ : undefined;
      }
      const prefix =
        piece.operator === "." ? "." : piece.operator === ";" ? `;${piece.name}=` : piece.operator === "#" ? "#" : "";
      const continuedPrefix = piece.operator === "." ? "." : piece.operator === ";" ? `;${piece.name}=` : ",";
      steps.push({
        param: i,
        prefix,
        ...(activeGroup !== undefined ? { continuedPrefix, group: activeGroup } : {}),
        optional: op.params[i].optional,
        ...(piece.operator === "." || piece.operator === ";" ? { operator: piece.operator } : {}),
        reserved: piece.operator === "+" || piece.operator === "#",
      });
    }
  }
  return steps;
}
