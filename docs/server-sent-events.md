[← Documentation](README.md) · [Options](options.md) · [Compatibility](compatibility.md)

# Server-Sent Events & Streams

tspgen generates end-to-end typed **Server-Sent Events (`SSEStream`)**, **JSON Lines (`JsonlStream`)**, and **raw HTTP streams (`HttpStream`)** across clients and servers.

```tsp
import "@typespec/sse"; // alongside @typespec/events and @typespec/streams

@TypeSpec.Events.events
union PetEvents {
  added: Pet,                                                                      // event: added, JSON data
  @TypeSpec.Events.contentType("text/plain") note: string,
  count: int32,
  @TypeSpec.Events.contentType("text/plain") @TypeSpec.SSE.terminalEvent "[done]", // unnamed: event "message"
}

@route("/feed")
interface Feed {
  @get watch(@query room: string): TypeSpec.SSE.SSEStream<PetEvents> | NotFound;
  @get @route("/raw") raw(): { @header contentType: "text/event-stream"; @body body: string }; // untyped
}
```

> [!NOTE]
> `@typespec/streams`, `@typespec/events`, and `@typespec/sse` (`0.86.x`, matching `@typespec/http` `1.16`) are **optional peer dependencies** of `@tspgen/core`. Install them next to tspgen when using `SSEStream<…>`. Without them, `text/event-stream` falls back to untyped streams and `SSEStream<…>` warns `sse-libraries-missing`.

## How `@events` Unions Work

- Each variant is an event: its name is the SSE `event:` field (unnamed variants use `"message"`).
- The payload is the variant type (or the `@data` property of an event envelope), encoded by `@contentType` (default `text/plain` for strings/string literals, `application/json` otherwise).
- Literal payloads (like `"[done]"`) match by their data value, letting multiple unnamed variants share `"message"`.
- `@terminalEvent` ends the stream: servers stop after sending it and clients stop reading.
- Any `text/event-stream` response without `SSEStream` emits an **untyped** stream of `SseMessage` (`data`, `event?`, `id?`, `retry?`).
- Using an `@events` union in a JSON model/body warns `events-in-json`.

## Target Representation Overview

| Target | Typed Stream (`SSEStream<PetEvents>`) | Untyped Stream |
|---|---|---|
| **Kotlin models** | `sealed interface PetEvents` (`data class Added(val data: Pet)`, `data object Done`) | `data class SseMessage(data, event?, id?, retry?)` |
| **Ktor server & client** | `Flow<PetEvents>` *(cold on client)* | `Flow<SseMessage>` |
| **TypeScript models** | `type PetEvents = \| { event: "added"; data: Pet } \| …` (Zod discriminated union) | `interface SseMessage { event?; data; id?; retry? }` |
| **Next.js clients & Express** | `AsyncIterable<PetEvents>` | `AsyncIterable<SseMessage>` |
| **Go (`net/http` & Gin)** | `*Stream[<Op>Event]` *(client)* / channel or iterator *(server)* | `*Stream[SSEMessage]` |
| **Python (`httpx`, FastAPI, Django)** | `Stream[SseEvent]` / `AsyncStream[SseEvent]` *(context manager)* | `Stream[SseEvent]` |
| **Java (`HttpClient`, OkHttp, Spring, JAX-RS)** | `ApiStream<SseEvent<…>>` *(`AutoCloseable` + `Iterable`)* | `ApiStream<SseEvent<Object>>` |
| **Rust (`reqwest`, `ureq`, Axum, Actix Web)** | `ApiStream<SseEvent<…>>` *(async `Stream`)* / `Box<dyn Iterator<…>>` *(`ureq`)* | `ApiStream<SseEvent<String>>` / `Iterator` |

---

## Reconnection and `Last-Event-ID`

Clients reconnect **only when configured**; by default a stream ends when the connection closes.

```mermaid
sequenceDiagram
  autonumber
  participant C as Generated Client
  participant S as Generated Server

  C->>S: GET /feed (Accept: text/event-stream)
  S-->>C: id: 41, retry: 2000, event: added
  S--xC: Connection drops (network error / 5xx)
  Note over C: Backoff (retry: or exponential up to maxAttempts)
  C->>S: GET /feed (Last-Event-ID: 41)
  S-->>C: id: 42, event: added
  S-->>C: data: "[done]" (@terminalEvent)
  Note over C,S: Stream closes cleanly — no reconnect
```

```ts
// TypeScript (grouped or flat)
const api = createPetStoreClient({ baseUrl, sseReconnect: { maxAttempts: 5, initialDelayMs: 1000, maxDelayMs: 30_000 } });
new PetStoreClient({ baseUrl, sseReconnect: {} });
```

```kotlin
// Kotlin
val api = PetStoreApiClient(http, baseUrl, sseReconnect = SseReconnect(maxAttempts = 5, initialDelayMillis = 1000))
```

```go
// Go
api := client.NewClient(baseURL)
api.SSEReconnect = &client.SSEReconnect{MaxAttempts: 5, InitialDelay: time.Second}
```

```python
# Python
client = Client("https://api.example.com", sse_reconnect=SseReconnect(max_attempts=5, delay=1.0))
```

```java
// Java
PetStoreClient client = PetStoreClient.builder("https://api.example.com")
    .sseReconnect(new SseReconnect(5, Duration.ofSeconds(1)))
    .build();
```

```rust
// Rust (reqwest or ureq)
let client = PetStoreClient::builder("https://api.example.com")
    .sse_reconnect(SseReconnect { max_retries: 5, initial_delay: Duration::from_secs(1), ..Default::default() })
    .build();
```

### Reconnection Rules
- On network errors, 5xx responses, or premature stream termination before a `@terminalEvent`, the client retries with `Last-Event-ID` set to the last received event ID (including events without data; empty IDs send none).
- Delay uses the server's last `retry:` hint, or exponential backoff from `initialDelay` (default `1000ms`) up to `maxDelay` (default `30_000ms`). Every received event resets the consecutive attempt counter (`maxAttempts`, default `5`).
- `4xx` errors throw immediately; `204` and `@terminalEvent` end the stream cleanly. Decoding/validation failures never retry.
- Only `GET` and `HEAD` streams reconnect automatically; pass `allowUnsafeMethods: true` to opt `POST` streams in.
- Credentials are re-resolved on every reconnect, and abort/cancellation stops any backoff wait immediately.

### Server `Last-Event-ID` Access
- **Ktor server:** `SseMessage` writes `id:` and `retry:`. Enable `features.sse-resume: true` to add a trailing `lastEventId: String?` parameter and wrap typed streams in `Flow<SseEnvelope<PetEvents>>`.
- **Express:** Reads `Last-Event-ID` into `ctx.lastEventId`; handlers may yield events with `id` and `retry` (`SseFields`).
- **Go:** Read `server.LastEventID(ctx)`; set `ID` and `Retry` on `<Op>Event` or `server.SSEMessage`.
- **Python, Java & Rust:** Read the `Last-Event-ID` header from `RequestContext` and emit `SseEvent` values carrying `id` and `retry`.

---

## Per-Target Streaming Details

### Kotlin (Ktor Server & Client)
- **Server writers:** Choose `sse: text-writer` (default, zero extra dependencies, non-blocking `respondBytesWriter`) or `sse: plugin` (`io.ktor:ktor-server-sse`; auto-installed when `features.module: true`). Override per operation via `@@meta(Feed.watch, "kotlin:ktor-server", #{ sse: "plugin" })`.
- Default headers: `Cache-Control: no-store` and `X-Accel-Buffering: no` (customize with `sse-headers`). Exceptions thrown before returning the `Flow` still produce normal error status codes.
- **Client:** Built-in SSE reader in `ClientSupport.kt` (no Ktor SSE plugin needed) enforcing a 1 MiB line/event limit. Leave `HttpTimeout`'s `requestTimeoutMillis` unset/infinite for long-lived streams.
- **Name clash:** A user model named `SseMessage` fails with `sse-message-conflict`; rename it with `@Kotlin.name`.

### TypeScript (Next.js Clients & Express)
- **Next.js clients:** Async generators send the request on first iteration; `break`ing out of `for await` cancels the body, and `signal` aborts the request. `Accept: text/event-stream` is added unless overridden in headers. Multi-variant or header-bearing stream responses return a result variant with a lazy `body: AsyncIterable<…>`.
- **JSON Lines (`JsonlStream<T>`):** Responses are `AsyncIterable<T>`; request bodies accept `AsyncIterable<T> | Iterable<T>`.
- React Query hooks and Server Actions skip streaming operations—call the client directly.

---

## JSON Lines (Kotlin)

Ktor client and server support `TypeSpec.Http.Streams.JsonlStream<T>` (`application/jsonl` and `application/x-ndjson`) for both request and response bodies:

```tsp
import "@typespec/http/streams";
@get op lines(): TypeSpec.Http.Streams.JsonlStream<Pet>;
@post op ingest(...TypeSpec.Http.Streams.JsonlStream<Pet>): int32;
```

Responses become cold client `Flow<T>`s and service `Flow<T>`s; requests become streamed `Flow<T>` parameters on both sides. Lines are bounded (`maxLineLength`, default 64 KiB client / 100 KiB server, answering `413` on server overflow). Malformed request lines answer `400`, wrong media types `415`.

---

## Kotlin Response Headers & Alternate Successes

A single fixed-status stream without response headers returns a direct `Flow<T>`. Streams with response headers, multiple success variants, or non-fixed status codes use a scoped suspend callback so the underlying HTTP response closes cleanly when the block exits:

```tsp
@route("/feed")
interface Feed {
  @get watch(): {
    @statusCode status: 201;
    @header trace: string;
    ...TypeSpec.Http.Streams.JsonlStream<Pet>;
  } | { @statusCode status: 204; };
}
```

```kotlin
api.feed.watch { result ->
    when (result) {
        is WatchResult.Created -> {
            println(result.trace)
            result.body.collect { pet -> println(pet.name) }
        }
        WatchResult.NoContent -> Unit
    }
}
```

Collect the flow once inside the callback; returning, throwing, or cancelling closes the response immediately.

---

## Raw HTTP Streams (`features.raw-streams`)

Enable `features.raw-streams: true` (default `false`) to expose custom `HttpStream<Item, ContentType, BodyType>` bodies without buffering:

```tsp
import "@typespec/http/streams";
using TypeSpec.Http.Streams;

@route("/transfer")
interface Transfer {
  @get download(): HttpStream<bytes, "application/octet-stream", bytes>;
  @post upload(...HttpStream<bytes, "application/octet-stream", bytes>): int32;
  @get @route("/logs") logs(): HttpStream<string, "text/plain">;
}
```

- **Kotlin:** `Flow<ByteArray>` for `bytes`, `Flow<String>` for `string`. Incremental UTF-8/charset decoding preserves split multi-byte characters and surrogate pairs with bounded buffers and channel backpressure.
- **TypeScript / Go / Python / Java / Rust:** Exposed as `AsyncIterable<Uint8Array | string>` (TS), `io.Reader` / `io.ReadCloser` (Go), `Stream` iterators (Python), `ApiStream<byte[]>` / `ApiStream<String>` (Java), and `ApiStream<Vec<u8>>` / `ApiStream<String>` (async Rust) or `Iterator` (`ureq`).
- Raw request bodies must be required (`optional-raw-stream` otherwise) and are never replayed/retried. Custom `HttpStream` exposes transport chunks directly without inferring record framing.
- SSE request streams remain unsupported (`unsupported-request-stream`); a `POST` with a JSON request body and an SSE response works normally.
