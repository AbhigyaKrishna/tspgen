import type { TargetContext } from "@abhigyakrishna/tspgen-core";
import {
  type TsIR,
  type TsOperation,
  type TsService,
  camel,
  simple,
  type TsParam,
  type TsTypeUse,
} from "@abhigyakrishna/tspgen-typescript";
import type { NextClientOptions } from "./options.js";

/** A server-sent event stream (not JSON Lines nor a raw stream): the method reads it through sseStream / reconnectEvents. */
export function isSse(op: TsOperation): boolean {
  return (
    op.result.kind === "single" &&
    op.result.stream !== undefined &&
    (op.result.stream.protocol === undefined || op.result.stream.protocol === "sse")
  );
}

/** First elements of every query key; versions generated together never share cached data. */
export function queryKeyPrefix(options: NextClientOptions, ctx: TargetContext): string[] {
  const version = ctx.emitterOptions["all-versions"];
  return [
    ...(options["query-key-prefix"] ? [options["query-key-prefix"]] : []),
    ...(typeof version === "string" ? [version] : []),
  ];
}

/** Members the client classes have themselves. */
const GROUPED_MEMBERS = ["config"];
/** Flat style; some are members only when the client uses what they are for. */
export const FLAT_MEMBERS = [
  "constructor",
  "send",
  "request",
  "baseUrl",
  "doFetch",
  "headers",
  "defaultApiVersion",
  "auth",
  "webSocket",
  "socket",
  "sseReconnect",
  "retry",
];

const CONDITIONS = new Set(["if-match", "if-none-match", "if-modified-since", "if-unmodified-since"]);

/** `request-helpers`: a Repeatability header the client fills in when the caller leaves it out. */
export type ClientParam = TsParam & { fill?: "id" | "time" };

/** `request-helpers`: the declared type of an `application/merge-patch+json` body (its own also takes null). */
export function patchOf(op: TsOperation): TsTypeUse | undefined {
  return (op.body as { patch?: TsTypeUse } | undefined)?.patch;
}

/** The conditional headers (lower case) an operation declares. */
function conditionsOf(op: TsOperation): string[] {
  return op.params
    .filter((p) => p.location === "header" && CONDITIONS.has(p.wireName.toLowerCase()))
    .map((p) => p.wireName.toLowerCase());
}

/** `request-helpers`: the conditional headers the call option `conditions` may set. */
export function conditionsFor(op: TsOperation): string[] {
  return (op as { conditions?: string[] }).conditions ?? [];
}

/** What `request-helpers` generates for these operations. */
export function requestHelpers(ops: readonly TsOperation[], options: NextClientOptions) {
  if (!options.features["request-helpers"]) return { conditions: false, repeatability: false, patch: false };
  return {
    conditions: ops.some((op) => conditionsFor(op).length > 0),
    repeatability: ops.some((op) => op.params.some((p) => (p as ClientParam).fill === "id")),
    patch: ops.some((op) => patchOf(op) !== undefined),
  };
}

function withRequestHelpers(op: TsOperation, file: string): TsOperation {
  const params = op.params.map((p): ClientParam => {
    const name = p.location === "header" ? p.wireName.toLowerCase() : "";
    const fill = name === "repeatability-request-id" ? "id" : name === "repeatability-first-sent" ? "time" : undefined;
    return fill ? { ...p, optional: true, fill } : p;
  });
  const body = op.body;
  const conditions = conditionsOf(op);
  const extra = conditions.length > 0 ? { conditions } : {};
  if (body?.kind !== "single" || body.contentType.toLowerCase().split(";")[0].trim() !== "application/merge-patch+json")
    return { ...op, params, ...extra };
  const own = body.type;
  const type: TsTypeUse = {
    text: `MergePatch<${own.text}>`,
    imports: [...own.imports, { name: "MergePatch", from: file, typeOnly: true }],
    schema: `mergePatchSchema(${own.schema})`,
    schemaImports: [...own.schemaImports, { name: "mergePatchSchema", from: file, typeOnly: false }],
  };
  return { ...op, params, ...extra, body: { ...body, type, patch: own } as TsOperation["body"] & object };
}

/** The operation as the client generates it (`head-as-boolean`). */
function prepared(op: TsOperation, headAsBoolean: boolean): TsOperation {
  if (!headAsBoolean || op.verb !== "head" || op.webSocket) return op;
  const status = op.result.kind === "single" ? op.result.status : 200;
  return {
    ...op,
    result: { kind: "single", type: simple("boolean", "z.boolean()", "Schema.Boolean"), status, headBoolean: true },
  };
}

/** Renames operations named like a member of the client class (`send` -> `send_`), and applies `head-as-boolean`. */
export function prepareClient<T extends TsIR>(ir: T, options: NextClientOptions): T {
  const flat = options["client-style"] === "flat";
  const ops = ir.services.flatMap((s) => s.groups.flatMap((g) => g.operations));
  const sockets = ops.some((op) => op.webSocket);
  const used: Record<string, boolean> = {
    webSocket: sockets,
    socket: sockets,
    sseReconnect: ops.some(isSse),
    retry: options.features.retry,
  };
  const services = ir.services.map((service): TsService => {
    const auth = service.groups.some((g) => g.operations.some((op) => op.auth));
    const members = new Set(
      flat ? FLAT_MEMBERS.filter((m) => (m === "auth" ? auth : (used[m] ?? true))) : GROUPED_MEMBERS,
    );
    const qualify = flat && options.features["qualified-names"];
    const declared = service.groups.flatMap((g) => g.operations.map((op) => op.name));
    const nameOf = (group: string, name: string) =>
      qualify && declared.filter((n) => n === name).length > 1 ? camel(`${group}_${name}`) : name;
    const all = service.groups.flatMap((g) => g.operations.map((op) => nameOf(g.name, op.name)));
    return {
      ...service,
      groups: service.groups.map((g) => {
        const taken = new Set(flat ? all : g.operations.map((op) => op.name));
        return {
          ...g,
          operations: g.operations.map((op) => {
            const base = nameOf(g.name, op.name);
            let name = base;
            while (members.has(name) || (name !== base && taken.has(name))) name += "_";
            const helped =
              options.features["request-helpers"] && !op.webSocket
                ? withRequestHelpers(op, flat ? "client" : "client/core")
                : op;
            return prepared(name === op.name ? helped : { ...helped, name }, options.features["head-as-boolean"]);
          }),
        };
      }),
    };
  });
  return { ...ir, services };
}
