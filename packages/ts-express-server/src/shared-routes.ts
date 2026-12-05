import type { TsOperation, TsParam } from "@abhigyakrishna/tspgen-typescript";
import type { ExpressRoute } from "./paths.js";

/** What one of several operations sharing a verb and path returns and reads (the runtime's RouteAlternative). */
export interface Alternative {
  accepts?: string[];
  consumes?: string[];
  bodyOptional?: boolean;
}

/** The same for operations Express cannot tell apart by verb and path. */
export function routeKey(op: TsOperation): string {
  return `${op.verb} ${(op.uriTemplate ?? op.path).replaceAll(/\{[?&][^}]*\}/g, "").replaceAll(/\{([+#./;]?)[^}]*\}/g, "{$1}")}`;
}

/** The media types an `accept` header parameter names, when it only takes string literals. */
export function acceptParam(p: TsParam): string[] | undefined {
  return literalHeader(p, "accept");
}

/** The values of header parameter `name`, when `p` is it and only takes string literals. */
export function literalHeader(p: TsParam, name: string): string[] | undefined {
  if (p.location !== "header" || p.wireName.toLowerCase() !== name) return undefined;
  const members = p.type.text.split("|").map((m) => m.trim());
  if (!members.every((m) => /^"[^"\\]*"$/.test(m))) return undefined;
  return members.map((m) => JSON.parse(m) as string);
}

/** The media types an operation returns; undefined without a body. */
export function produces(op: TsOperation): string[] | undefined {
  for (const p of op.params) {
    const accept = acceptParam(p);
    if (accept) return accept;
  }
  if (op.accept !== undefined) return op.accept.split(", ");
  const r = op.result;
  const types =
    r.kind === "single"
      ? r.contentType
        ? [r.contentType]
        : []
      : r.decl.variants.flatMap((v) => (v.contentType ? [v.contentType] : []));
  return types.length > 0 ? [...new Set(types)] : undefined;
}

/** The earlier operation that always answers in `op`'s place, if there is one. */
export function indistinct(op: TsOperation, earlier: readonly TsOperation[]): TsOperation | undefined {
  const combinations = (o: TsOperation) =>
    (o.body ? (o.body.contentTypes ?? [o.body.contentType]) : [""]).flatMap((c) =>
      (produces(o) ?? [""]).map((p) => `${c} ${p}`),
    );
  const own = combinations(op);
  const taken = earlier.map(combinations);
  if (!own.every((c) => taken.some((t) => t.includes(c)))) return undefined;
  return earlier.find((_, i) => taken[i].includes(own[0]));
}

/** `route` with the path and parameter names of `first`, whose parameters are the same by position. */
export function shareParams(route: ExpressRoute, first: ExpressRoute): ExpressRoute {
  const names = [...first.groups.values()];
  return { ...first, groups: new Map([...route.groups.keys()].map((wire, i) => [wire, names[i] ?? wire])) };
}
