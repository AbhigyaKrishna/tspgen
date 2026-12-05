import { expectDiagnostics } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { client, HEADER, sseClient } from "./tester.js";

const DIR = "client/com/acme/client";

const spec = `
  @service namespace S;
  model UserConnect { username: string }
  @error model Oops { code: string }
  @events union ChannelEvents {
    userConnect: UserConnect,
    @Events.contentType("text/plain") count: int32,
    @Events.contentType("text/plain") at: utcDateTime,
    seen: utcDateTime,
    @Events.contentType("text/plain") @terminalEvent "[done]",
    @Events.contentType("text/plain") "[skip]",
    string,
    @terminalEvent bye: UserConnect,
  }
  @route("/feed") interface Feed {
    @get watch(@query room: string, @header("x-trace") trace?: string): SSEStream<ChannelEvents> | Oops;
    @get @route("/raw") raw(): { @header contentType: "text/event-stream"; @body body: string };
  }
`;

describe("ktor client server-sent events", () => {
  it("returns cold flows that request the stream when collected", async () => {
    const { outputs } = await sseClient().compile(spec);
    expect(outputs[`${DIR}/FeedClient.kt`]).toBe(`${HEADER}
package com.acme.client

import com.acme.api.ApiException
import com.acme.api.OopsException
import com.acme.models.ChannelEvents
import com.acme.models.SseMessage
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.plugins.expectSuccess
import io.ktor.client.request.header
import io.ktor.client.request.prepareRequest
import io.ktor.client.statement.bodyAsChannel
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.appendPathSegments
import io.ktor.http.isSuccess
import io.ktor.http.takeFrom
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow

class FeedClient(
    private val http: HttpClient,
    private val baseUrl: String,
    /** Re-opening dropped server-sent event streams (see SseReconnect); null: a stream ends with its connection. */
    private val sseReconnect: SseReconnect? = null,
) {
    fun watch(room: String, trace: String? = null): Flow<ChannelEvents> = flow {
        val json = http.apiJson
        val sse = TspgenSseState(this@FeedClient.sseReconnect, HttpMethod.Get)
        sse.connect {
            this@FeedClient.http.prepareRequest {
                expectSuccess = false
                method = HttpMethod.Get
                url {
                    takeFrom(this@FeedClient.baseUrl)
                    appendPathSegments("feed", encodeSlash = true)
                    parameters.append("room", room)
                }
                header(HttpHeaders.Accept, "text/event-stream")
                trace?.let { header("x-trace", it) }
                // A reconnecting stream resumes after the last event it received.
                sse.lastEventId?.takeIf { it.isNotEmpty() && it.none { ch -> ch.code < 0x20 || ch.code == 0x7F } }?.let { headers["Last-Event-ID"] = it }
            }.execute { response ->
                if (!response.status.isSuccess()) {
                    if (sse.retries(response.status.value)) return@execute
                    if (response.isProblem()) throw ApiException(response.status.value, response.errorMessage())
                    throw when (response.status.value) {
                        else -> OopsException(response.body(), response.status.value)
                    }
                }
                if (response.status.value == 204) {
                    sse.done = true
                    return@execute
                }
                val stopped = !response.bodyAsChannel().readSse(sse) { event ->
                    val value = decodeChannelEvents(event, json) ?: return@readSse true
                    emit(value)
                    !value.sseTerminal()
                }
                if (stopped) sse.done = true
            }
        }
    }

    fun raw(): Flow<SseMessage> = flow {
        val sse = TspgenSseState(this@FeedClient.sseReconnect, HttpMethod.Get)
        sse.connect {
            this@FeedClient.http.prepareRequest {
                expectSuccess = false
                method = HttpMethod.Get
                url {
                    takeFrom(this@FeedClient.baseUrl)
                    appendPathSegments("feed", "raw", encodeSlash = true)
                }
                header(HttpHeaders.Accept, "text/event-stream")
                // A reconnecting stream resumes after the last event it received.
                sse.lastEventId?.takeIf { it.isNotEmpty() && it.none { ch -> ch.code < 0x20 || ch.code == 0x7F } }?.let { headers["Last-Event-ID"] = it }
            }.execute { response ->
                if (!response.status.isSuccess()) {
                    if (sse.retries(response.status.value)) return@execute
                    throw when (response.status.value) {
                        else -> ApiException(response.status.value, response.errorMessage())
                    }
                }
                if (response.status.value == 204) {
                    sse.done = true
                    return@execute
                }
                val stopped = !response.bodyAsChannel().readSse(sse) { event ->
                    emit(SseMessage(event.data, event.event, event.id, event.retry))
                    true
                }
                if (stopped) sse.done = true
            }
        }
    }
}
`);
  });

  it("decodes events by name, literal data first, in ClientSupport.kt", async () => {
    const { outputs } = await sseClient().compile(spec);
    const support = outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain(`internal fun decodeChannelEvents(event: TspgenSseEvent, json: Json): ChannelEvents? =
    when (event.event ?: "message") {
        "userConnect" -> ChannelEvents.UserConnectEvent(json.decodeFromString<UserConnect>(event.data))
        "count" -> ChannelEvents.Count(event.data.toInt())
        "at" -> ChannelEvents.At(Instant.parse(event.data))
        "seen" -> ChannelEvents.Seen(json.decodeFromString<Instant>(event.data))
        "message" ->
            when (event.data) {
                "[done]" -> ChannelEvents.Done
                "[skip]" -> ChannelEvents.Skip
                else -> ChannelEvents.Message(event.data)
            }
        "bye" -> ChannelEvents.Bye(json.decodeFromString<UserConnect>(event.data))
        else -> null
    }
`);
    expect(support).toContain(
      "internal fun ChannelEvents.sseTerminal(): Boolean = this is ChannelEvents.Done || this is ChannelEvents.Bye\n",
    );
    expect(support).toContain("get() = attributes.getOrNull(apiJsonKey) ?: SJson\n");
    expect(support).toContain(`internal fun apiJsonPlugin(format: Json): ClientPlugin<Unit> =
    createClientPlugin("TspgenJson") { client.attributes.put(apiJsonKey, format) }`);
    expect(support).toContain(
      "internal suspend fun ByteReadChannel.readSse(state: TspgenSseState? = null, onEvent: suspend (TspgenSseEvent) -> Boolean): Boolean {",
    );
    expect(support).toContain("data class SseReconnect(\n");
    expect(outputs[`${DIR}/SApiClient.kt`]).toContain(
      "class SApiClient(http: HttpClient, baseUrl: String, sseReconnect: SseReconnect? = null) {\n    val feed = FeedClient(http, baseUrl, sseReconnect = sseReconnect)\n",
    );
    // Event payloads decode with the Json given to the defaults function.
    expect(outputs[`${DIR}/SApiClient.kt`]).toContain(`    install(ContentNegotiation) {
        json(format)
    }
    install(apiJsonPlugin(format))
}`);
    for (const i of [
      "com.acme.models.ChannelEvents",
      "com.acme.models.UserConnect",
      "java.time.Instant",
      "io.ktor.utils.io.readAvailable",
    ]) {
      expect(support).toContain(`import ${i}\n`);
    }
  });

  it("parses lines ending in CRLF, LF or CR, skips comments and dispatches only complete events", async () => {
    const { outputs } = await sseClient().compile(spec);
    const support = outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain(`            if (byte == LF && afterCr) {
                afterCr = false
                start = i + 1
                continue
            }
            afterCr = byte == CR`);
    expect(support).toContain(
      `                val dispatch = if (hasData) TspgenSseEvent(event, data.toString(), id, retry) else null`,
    );
    expect(support).toContain(`                state?.lastEventId = id\n`);
    expect(support).toContain(`                "retry" -> if (value.isNotEmpty() && value.all { it in '0'..'9' }) {`);
    expect(support).toContain(`                text = text.removePrefix("\\uFEFF")`);
    expect(support).toContain("internal const val MAX_SSE_SIZE: Int = 1048576\n");
    expect(support).toContain(
      `check(size <= MAX_SSE_SIZE - lineSize) { "Server-sent event line longer than $MAX_SSE_SIZE bytes" }`,
    );
    expect(support).not.toContain("ByteArrayOutputStream");
    expect(support).toContain(`            if (text.startsWith(":")) continue`);
    expect(support).toContain(`"id" -> if ('\\u0000' !in value) id = value`);
  });

  it("renders sse-max-size as MAX_SSE_SIZE", async () => {
    const support = (await sseClient({ "sse-max-size": 4096 }).compile(spec)).outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain("internal const val MAX_SSE_SIZE: Int = 4096\n");
  });

  it("rejects an sse-max-size below 1024", async () => {
    const [, diagnostics] = await sseClient({ "sse-max-size": 100 }).compileAndDiagnose(spec);
    expectDiagnostics(diagnostics, { code: "@abhigyakrishna/tspgen-core/invalid-target-options" });
  });

  it("adds no stream support without streaming operations", async () => {
    const { outputs } = await client().compile(`
      @service namespace S;
      @route("/p") op ping(): string;
    `);
    expect(outputs[`${DIR}/ClientSupport.kt`]).not.toContain("readSse");
    expect(outputs[`${DIR}/SClient.kt`]).not.toContain("prepareRequest");
    expect(outputs[`${DIR}/SApiClient.kt`]).not.toContain("apiJsonPlugin");
  });

  it("writes Flow qualified where a model is named Flow, and keeps SseEvent / SseFrame models apart", async () => {
    const { outputs } = await sseClient().compile(`
      @service namespace S;
      model Flow { rate: int32 }
      model SseEvent { n: int32 }
      @events union Readings { flow: Flow, event: SseEvent }
      @route("/r") op readings(): SSEStream<Readings>;
    `);
    const sClient = outputs[`${DIR}/SClient.kt`];
    expect(sClient).toContain("    fun readings(): kotlinx.coroutines.flow.Flow<Readings> = flow {\n");
    expect(sClient).not.toContain("import kotlinx.coroutines.flow.Flow\n");
    const support = outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain("import com.acme.models.SseEvent\n");
    expect(support).toContain(`"event" -> Readings.Event(json.decodeFromString<SseEvent>(event.data))`);
  });
  it("reconnects through TspgenSseState: GET by default, other methods with allowUnsafeMethods", async () => {
    const { outputs } = await sseClient().compile(`
      @service namespace S;
      @events union E { @Events.contentType("text/plain") tick: int32 }
      @route("/t") interface T {
        @post publish(): SSEStream<E>;
        @get @route("/n") plain(): int32;
      }
    `);
    const t = outputs[`${DIR}/TClient.kt`];
    expect(t).toContain(
      "        val sse = TspgenSseState(this@TClient.sseReconnect, HttpMethod.Post)\n        sse.connect {\n",
    );
    const support = outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain(
      "(settings.allowUnsafeMethods || method == io.ktor.http.HttpMethod.Get || method == io.ktor.http.HttpMethod.Head)",
    );
    expect(support).toContain(
      "fun retries(status: Int): Boolean = enabled && status >= 500 && failures < settings!!.maxAttempts",
    );
    expect(support).toContain(
      "            kotlinx.coroutines.delay(retry?.coerceIn(minRetry, settings.maxDelayMillis) ?: backoff)\n",
    );
    expect(outputs[`${DIR}/SApiClient.kt`]).toContain(
      "class SApiClient(http: HttpClient, baseUrl: String, sseReconnect: SseReconnect? = null) {",
    );
  });

  it("takes no sseReconnect without event streams", async () => {
    const { outputs } = await client().compile(`@service namespace S; @route("/p") op ping(): string;`);
    expect(outputs[`${DIR}/SApiClient.kt`]).not.toContain("sseReconnect");
    expect(outputs[`${DIR}/SClient.kt`]).not.toContain("sseReconnect");
  });
});
