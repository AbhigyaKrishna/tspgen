import { NoTarget, type Program } from "@typespec/compiler";
import { reportDiagnostic } from "@abhigyakrishna/tspgen-core";
import {
  kotlinString as str,
  paramEncode,
  serializerExpr,
  serializerImports,
  type KotlinIR,
  type KtEvent,
  type KtEvents,
} from "@abhigyakrishna/tspgen-kotlin";
import type { ServerOperation } from "./context.js";

/** How a server-sent event stream is written: Ktor's `respondBytesWriter`, or the `ktor-server-sse` plugin's session. */
export type SseMode = "text-writer" | "plugin";

const MODES: readonly SseMode[] = ["text-writer", "plugin"];

/** `sse` from `@meta("kotlin:ktor-server", …)`, else the target option; invalid values warn. */
export function sseMode(program: Program, op: ServerOperation, fallback: SseMode): SseMode {
  const value = op.meta["kotlin:ktor-server"]?.sse;
  if (value === undefined) return fallback;
  if (typeof value === "string" && (MODES as readonly string[]).includes(value)) return value as SseMode;
  reportDiagnostic(program, {
    code: "invalid-meta",
    format: { key: "sse", where: op.id, expected: '"text-writer" or "plugin"' },
    target: NoTarget,
  });
  return fallback;
}

/** The route statement streaming the service call's flow (`call`): one frame per event (`SseEnvelope`s carry their id/retry). */
export function streamLine(mode: SseMode, call: string, wrapped = false): string {
  const frameExpr = wrapped ? "it.value.sseFrame().withFields(it.id, it.retry)" : "it.sseFrame()";
  return `call.${mode === "plugin" ? "respondSse" : "respondEventStream"}(${call}) { ${frameExpr} }`;
}

/**
 * `features.sse-resume` on a server-sent event operation: a trailing `lastEventId: String?` service parameter read from
 * the `Last-Event-ID` header (unless the operation already has a parameter of that name), and for a single typed stream
 * a `Flow<SseEnvelope<Events>>` result (`SseEnvelope`, declared in ServerSupport.kt, carries each event's id and retry).
 */
export function withSseResume(op: ServerOperation, supportPkg: string, flowClash = false): ServerOperation {
  const taken = new Set([
    ...op.params.map((p) => p.name.replaceAll("`", "")),
    ...op.context.map((c) => c.name.replaceAll("`", "")),
    op.body?.name.replaceAll("`", ""),
  ]);
  const context = taken.has("lastEventId")
    ? op.context
    : [
        ...op.context,
        {
          name: "lastEventId",
          type: { text: "String?", imports: [], nullable: true },
          expr: 'call.request.headers["Last-Event-ID"]',
        },
      ];
  const stream = op.result.kind === "single" ? op.result.stream : undefined;
  if (op.result.kind !== "single" || !stream?.events || (stream.protocol && stream.protocol !== "sse"))
    return { ...op, context };
  const qualifiedFlow = flowClash || op.result.type.text.startsWith("kotlinx.coroutines.flow.Flow<");
  const flowName = qualifiedFlow ? "kotlinx.coroutines.flow.Flow" : "Flow";
  const imports = qualifiedFlow
    ? [...op.result.type.imports.filter((i) => i !== "kotlinx.coroutines.flow.Flow"), `${supportPkg}.SseEnvelope`]
    : [...op.result.type.imports, `${supportPkg}.SseEnvelope`];
  const type = { ...op.result.type, text: `${flowName}<SseEnvelope<${stream.type.text}>>`, imports };
  return { ...op, context, sseEvents: true, result: { ...op.result, type } };
}

/** Kotlin expression of an event's `data:` text: JSON through `serverJson`, strings as-is, other text payloads encoded. */
function dataExpr(e: KtEvent): string {
  if (e.literal !== undefined) return str(e.literal);
  const data = e.data!;
  if (e.json) {
    const serializer = serializerExpr(data);
    return serializer
      ? `serverJson.encodeToJsonElement(${serializer}, data).toString()`
      : "serverJson.encodeToJsonElement(data).toString()";
  }
  return data.nullable ? `data?.let { ${paramEncode("it", data)} } ?: ""` : paramEncode("data", data);
}

function frame(e: KtEvent, data: string): string {
  // The default event type needs no `event:` line.
  const event = e.event === "message" ? "null" : str(e.event);
  return `TspgenSseFrame(${event}, ${data}${e.terminal ? ", terminal = true" : ""})`;
}

/** ServerSupport.kt function turning an events value into its frame (`ChannelEvents.sseFrame()`). */
export function frameFunction(decl: KtEvents): string[] {
  const branches = decl.events.map((e) =>
    e.data
      ? `    is ${decl.name}.${e.name} -> ${frame(e, dataExpr(e))}`
      : `    ${decl.name}.${e.name} -> ${frame(e, dataExpr(e))}`,
  );
  return [
    `internal fun ${decl.name}.sseFrame(): TspgenSseFrame =`,
    ...(branches.length === 0
      ? ['    error("no events")']
      : ["    when (this) {", ...branches.map((b) => `    ${b}`), "    }"]),
  ];
}

/** What ServerSupport.kt needs for the API's streams. */
export interface SsePlan {
  /** Events declarations streamed, deduplicated by FQN. */
  events: KtEvents[];
  sseMessage: boolean;
  textWriter: boolean;
  plugin: boolean;
  /** Some event has a JSON payload: it needs `serverJson`. */
  json: boolean;
  /** Some service returns `SseEnvelope`s (features.sse-resume). */
  wrapped: boolean;
}

export function ssePlan(ops: ServerOperation[]): SsePlan | undefined {
  const streams = ops.filter((op) =>
    op.responses.some(
      (response) =>
        !response.isError && response.stream && (!response.stream.protocol || response.stream.protocol === "sse"),
    ),
  );
  if (streams.length === 0) return undefined;
  const events = new Map<string, KtEvents>();
  let sseMessage = false;
  for (const op of streams) {
    for (const response of op.responses) {
      const stream = response.stream;
      if (!stream || response.isError || (stream.protocol && stream.protocol !== "sse")) continue;
      if (stream.events) events.set(stream.events.fqn, stream.events);
      else sseMessage = true;
    }
  }
  const all = [...events.values()];
  return {
    events: all,
    sseMessage,
    textWriter: streams.some((op) => op.sse !== "plugin"),
    plugin: streams.some((op) => op.sse === "plugin"),
    json: all.some((d) => d.events.some((e) => e.json && e.data)),
    wrapped: streams.some((op) => op.sseEvents === true),
  };
}

export function sseImports(plan: SsePlan, ir: KotlinIR, headers: boolean): string[] {
  return [
    "kotlinx.coroutines.flow.map",
    "kotlinx.coroutines.flow.transformWhile",
    ...(headers ? ["io.ktor.server.response.header"] : []),
    ...plan.events.map((d) => d.fqn),
    ...plan.events.flatMap((d) => d.events.flatMap((e) => (e.json && e.data ? serializerImports(e.data) : []))),
    ...(plan.sseMessage && ir.sseMessage ? [ir.sseMessage] : []),
    ...(plan.textWriter
      ? ["io.ktor.http.ContentType", "io.ktor.server.response.respondBytesWriter", "io.ktor.utils.io.writeStringUtf8"]
      : []),
    ...(plan.plugin
      ? [
          "io.ktor.server.application.plugin",
          "io.ktor.server.response.respond",
          "io.ktor.server.sse.SSE",
          "io.ktor.server.sse.SSEServerContent",
          "io.ktor.sse.ServerSentEvent",
        ]
      : []),
  ];
}

/** ServerSupport.kt functions routes in other packages import. */
export function sseFunctions(plan: SsePlan): string[] {
  return [
    "sseFrame",
    ...(plan.wrapped ? ["withFields"] : []),
    ...(plan.textWriter ? ["respondEventStream"] : []),
    ...(plan.plugin ? ["respondSse"] : []),
  ];
}
