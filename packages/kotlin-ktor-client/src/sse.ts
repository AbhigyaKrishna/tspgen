import {
  jsonSerializer,
  kotlinString as str,
  paramDecode,
  serializerExpr,
  serializerImports,
  type KtEvent,
  type KtEvents,
  type KtOperation,
  type KtStream,
} from "@abhigyakrishna/tspgen-kotlin";

/** A single server-sent event stream (not JSON Lines nor raw): its cold Flow reconnects as the client's `sseReconnect` says. */
export function isSse(op: KtOperation): boolean {
  const stream = streamOf(op);
  return stream !== undefined && (!stream.protocol || stream.protocol === "sse");
}

/** The stream of a server-sent event operation, if it is one. */
export function streamOf(op: KtOperation): KtStream | undefined {
  return op.result.kind === "single" ? op.result.stream : undefined;
}

export function responseStreams(op: KtOperation): KtStream[] {
  return op.responses.flatMap((response) => (!response.isError && response.stream ? [response.stream] : []));
}

export function scopedStream(op: KtOperation): boolean {
  return op.result.kind === "sealed" && responseStreams(op).length > 0;
}

export function streamConsumer(op: KtOperation): string {
  const taken = new Set([...op.params.map((parameter) => parameter.name), op.body?.name]);
  let name = "consume";
  while (taken.has(name) || taken.has(`${name}Active`)) name += "Stream";
  return name;
}

export function responseFlow(stream: KtStream, active: string, httpRef = "http"): string {
  const guard = `check(${active}) { "The response stream must be collected inside its callback" }; check(collected.compareAndSet(false, true)) { "The response stream can be collected only once" }`;
  const prefix = "run { val collected = java.util.concurrent.atomic.AtomicBoolean(); ";
  if (stream.protocol === "bytes" || stream.protocol === "text") {
    return `${prefix}flow { ${guard}; ${rawReader(stream)} { emit(it) } } }`;
  }
  if (stream.protocol === "jsonl") {
    return `${prefix}flow { ${guard}; response.bodyAsChannel().readJsonLines { line -> emit(${httpRef}.apiJson.decodeFromString(${jsonSerializer(stream.type)}, line)) } } }`;
  }
  return `${prefix}flow { ${[guard, ...preludeLines(stream, httpRef)].join("; ")}; response.bodyAsChannel().readSse { event -> ${emitLines(stream).join("; ")} } } }`;
}

export function rawReader(stream: KtStream): string {
  return stream.protocol === "text" ? "response.readRawText" : "response.bodyAsChannel().readRawBytes";
}

/** `decode<Events>`: ClientSupport.kt's function turning a parsed event into an events value (null when unknown). */
export function decodeFunction(decl: KtEvents): string {
  return `decode${decl.name}`;
}

/** Whether an events type has a JSON payload (its decoder then takes the Json). */
export function usesJson(decl: KtEvents): boolean {
  return decl.events.some((e) => e.json && e.data !== undefined);
}

/** Kotlin expression of an event's payload from `event.data`. */
function payloadExpr(e: KtEvent): string {
  const data = e.data!;
  if (e.json) {
    const serializer = serializerExpr(data);
    return serializer
      ? `json.decodeFromString(${serializer}, event.data)`
      : `json.decodeFromString<${data.text}>(event.data)`;
  }
  return paramDecode("event.data", data);
}

function valueExpr(decl: KtEvents, e: KtEvent): string {
  return e.data ? `${decl.name}.${e.name}(${payloadExpr(e)})` : `${decl.name}.${e.name}`;
}

/**
 * ClientSupport.kt functions of an events type: `decode<Events>` picks the event by name (events sharing a name, as
 * unnamed "message" variants do, by literal data first) and `sseTerminal` tells whether it ends the stream.
 */
export function eventFunctions(decl: KtEvents): string[] {
  const byName = new Map<string, KtEvent[]>();
  for (const e of decl.events) byName.set(e.event, [...(byName.get(e.event) ?? []), e]);
  const branches = [...byName].map(([name, events]) => {
    const literals = events.filter((e) => e.literal !== undefined);
    const fallback = events.find((e) => e.literal === undefined);
    const rest = fallback ? valueExpr(decl, fallback) : "null";
    if (literals.length === 0) return `        ${str(name)} -> ${rest}`;
    return [
      `        ${str(name)} ->`,
      "            when (event.data) {",
      ...literals.map((e) => `                ${str(e.literal!)} -> ${valueExpr(decl, e)}`),
      `                else -> ${rest}`,
      "            }",
    ].join("\n");
  });
  const terminal = decl.events.filter((e) => e.terminal).map((e) => `this is ${decl.name}.${e.name}`);
  return [
    [
      `/** The ${decl.name} value of [event]; null for an event this API does not declare. */`,
      `internal fun ${decodeFunction(decl)}(event: TspgenSseEvent${usesJson(decl) ? ", json: Json" : ""}): ${decl.name}? =`,
      '    when (event.event ?: "message") {',
      ...branches,
      "        else -> null",
      "    }",
    ].join("\n"),
    `internal fun ${decl.name}.sseTerminal(): Boolean = ${terminal.length > 0 ? terminal.join(" || ") : "false"}`,
  ];
}

/** Events declarations streamed by `ops`, deduplicated by FQN, and whether an untyped stream is among them. */
export function streamsOf(ops: KtOperation[]): { events: KtEvents[]; untyped: boolean; any: boolean } {
  const events = new Map<string, KtEvents>();
  let untyped = false;
  let any = false;
  for (const op of ops) {
    for (const stream of responseStreams(op)) {
      if (stream.protocol && stream.protocol !== "sse") continue;
      any = true;
      if (stream.events) events.set(stream.events.fqn, stream.events);
      else untyped = true;
    }
  }
  return { events: [...events.values()], untyped, any };
}

export function supportImports(streams: ReturnType<typeof streamsOf>): string[] {
  if (!streams.any) return [];
  return [
    "io.ktor.utils.io.ByteReadChannel",
    "io.ktor.utils.io.readAvailable",
    ...streams.events.flatMap((d) => [
      d.fqn,
      ...d.events.flatMap((e) => (e.data ? [...e.data.imports, ...(e.json ? serializerImports(e.data) : [])] : [])),
    ]),
  ];
}

/** Statements of a streaming client method before the request: the Json of JSON payloads. */
export function preludeLines(stream: KtStream, httpRef = "http"): string[] {
  return stream.events && usesJson(stream.events) ? [`val json = ${httpRef}.apiJson`] : [];
}

/** Statements of a streaming client method after the response arrived: decode and emit each event. */
export function emitLines(stream: KtStream): string[] {
  if (!stream.events) return ["emit(SseMessage(event.data, event.event, event.id, event.retry))", "true"];
  const json = usesJson(stream.events) ? ", json" : "";
  return [
    `val value = ${decodeFunction(stream.events)}(event${json}) ?: return@readSse true`,
    "emit(value)",
    "!value.sseTerminal()",
  ];
}
