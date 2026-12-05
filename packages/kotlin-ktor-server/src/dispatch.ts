import { NoTarget, type Program } from "@typespec/compiler";
import { reportDiagnostic } from "@abhigyakrishna/tspgen-kotlin";
import type { ServerOperation } from "./context.js";
import type { RoutedOperation } from "./paths.js";
import type { ServerUnit } from "./units.js";

function mediaType(type: string): string {
  return type.split(";")[0].trim().toLowerCase();
}

/** Media types an operation answers with: its success bodies', else those of a literal Accept header. */
function produced(op: ServerOperation): Set<string> {
  const types = op.responses.flatMap((r) =>
    r.isError || !r.body ? [] : (r.contentTypes ?? [r.contentType ?? "application/json"]),
  );
  const accept =
    op.params.find((p) => p.location === "header" && p.wireName.toLowerCase() === "accept")?.literals ?? [];
  return new Set((types.length > 0 ? types : accept).map(mediaType));
}

function consumed(op: ServerOperation): Set<string> {
  return new Set((op.body ? (op.body.contentTypes ?? [op.body.contentType]) : []).map(mediaType));
}

function disjoint(a: Set<string>, b: Set<string>): boolean {
  return a.size > 0 && b.size > 0 && [...a].every((x) => !b.has(x));
}

/**
 * Operations sharing a method and path get one route each, selected by the Accept header when their response types
 * differ, else by the request Content-Type. Those differing by neither are reported (`ambiguous-route`).
 */
export function withDispatch(program: Program, units: ServerUnit[]): ServerUnit[] {
  const groups = new Map<string, ServerOperation[]>();
  for (const op of units.flatMap((u) => u.operations)) {
    if (op.webSocket) continue;
    for (const path of (op as RoutedOperation).routePaths ?? [op.path]) {
      const key = `${op.verb} ${path.replaceAll(/\{[^}]*\}/g, "{}")}`;
      groups.set(key, [...(groups.get(key) ?? []), op]);
    }
  }
  const dispatch = new Map<string, NonNullable<ServerOperation["dispatch"]>>();
  for (const [route, ops] of groups) {
    if (ops.length < 2) continue;
    const ambiguous = new Set<ServerOperation>();
    for (const [i, a] of ops.entries()) {
      for (const b of ops.slice(i + 1)) {
        const byAccept = disjoint(produced(a), produced(b));
        const byContentType = !byAccept && disjoint(consumed(a), consumed(b));
        if (!byAccept && !byContentType) ambiguous.add(a).add(b);
        for (const op of byAccept || byContentType ? [a, b] : []) {
          dispatch.set(op.id, {
            ...dispatch.get(op.id),
            ...(byAccept ? { accept: [...produced(op)] } : { contentType: [...consumed(op)] }),
          });
        }
      }
    }
    if (ambiguous.size > 0) {
      reportDiagnostic(program, {
        code: "ambiguous-route",
        format: { operations: [...ambiguous].map((op) => `'${op.id}'`).join(", "), route },
        target: NoTarget,
      });
    }
  }
  if (dispatch.size === 0) return units;
  return units.map((unit) => ({
    ...unit,
    operations: unit.operations.map((op) => (dispatch.has(op.id) ? { ...op, dispatch: dispatch.get(op.id)! } : op)),
  }));
}
