# Implementation compatibility matrix

This matrix describes **tspgen 0.4.0**, audited against implementation and tests on 2026-12-01.
It covers the shipped Kotlin, TypeScript and Go emitters, rather than the capabilities of the
TypeSpec compiler or other emitters. The repository pins
`@typespec/compiler` and `@typespec/http` **1.16.0**, and versioning/events/streams/SSE
libraries **0.86.0**; see the [core package](../packages/core/package.json).

TypeSpec terminology follows the official [language reference](https://typespec.io/docs/language-basics/overview/),
[models](https://typespec.io/docs/language-basics/models/) and
[unions](https://typespec.io/docs/language-basics/unions/) documentation. Those references
define the features; the source and tests linked below establish tspgen support.

## Reading the matrix

- **Yes**: implemented for the stated shape, within the shared limits below.
- **Opt-in**: implemented behind the named option, feature gate or metadata.
- **Partial**: restricted shapes, a lossy representation or target-specific behavior;
  read the qualification before relying on it.
- **No**: no implementation for that feature or target. This does not always imply a
  diagnostic: some metadata and type details are omitted.

Model support and HTTP support are separate. A Go union can work in a JSON body but
be rejected as a query parameter. A TypeScript model can be emitted even when the
flat client cannot represent an operation using it. “Yes” does not mean every
TypeSpec decorator, serialization format or protocol is supported.

## Languages and generated targets

| Language | Models | Client | Server | Guide |
|---|---|---|---|---|
| Kotlin | Yes: kotlinx.serialization data classes, enums and sealed types | Yes: Ktor `HttpClient` | Yes: Ktor service interfaces, routes and module | [Kotlin](kotlin.md) |
| TypeScript / JavaScript consumers | Yes: TypeScript interfaces/type aliases, enum styles; optional Zod and Effect schemas | Yes: Next.js/fetch, grouped or flat; optional TanStack Query, Server Actions and Effect | Yes: Express 5 handler interfaces and routers, `ws` WebSockets | [TypeScript](typescript.md) |
| Go | Yes: structs, enums, union codecs; separate models module | Yes: `net/http`, separate module | Yes: `net/http` or Gin, separate module | [Go](go.md) |
| Java, C#, Python, Rust, Swift, C/C++, Ruby, PHP | No shipped emitter | No | No | [Adding a language](extending.md) |

The [README package list](../README.md) identifies the emitter and target packages.
Kotlin's JVM output is not a Java source emitter, and TypeScript output is not a
separate JavaScript source target. The Go HTTP targets share the same supported
operation subset; choosing Gin does not expand TypeSpec feature coverage.

## Models and TypeSpec language features

| Feature | Kotlin | TypeScript | Go |
|---|---|---|---|
| Named, anonymous and recursive models | Yes: data classes | Yes: interfaces or `declaration: type`; lazy recursive schemas | Yes: structs and pointer references |
| Model `extends`, `is`, spread and intersections | Yes: ordinary inherited properties flattened; discriminated bases become sealed interfaces | Yes: inherited properties flattened; discriminated bases become unions | Yes: ordinary inherited properties flattened; discriminated bases become union wrappers |
| Arrays and pure `Record<T>` dictionaries | Yes: `List<T>`, `Map<String, T>` | Yes: `T[]`, `Record<string, T>` | Yes: slices, `map[string]T` |
| Declared properties plus additional `Record<T>` properties | Yes: typed additional-properties map and JSON codec; declared-key collisions rejected | Yes: index signature (widened by declared property types); zod `.catchall`, Effect rest record checking undeclared keys | Yes: `AdditionalProperties` map and JSON codecs |
| Optional properties (`?`) | Yes (default since 0.3.2): `features.strict-optionals` emits `OptionalValue<T>` fields that preserve absence and reject null for non-nullable fields; `false` restores legacy nullable defaults | Yes: optional keys distinct from nullable values; schemas reject present `undefined` | Partial: pointers by default; `optional-fields: values` loses zero-value presence |
| Nullable types (`T \| null`) | Yes: `T?` | Yes: `T \| null` | Yes: pointer/nullability-aware JSON codecs |
| Distinguishing absent vs explicit null for optional nullable properties | Opt-in: `features.optional-presence` emits `OptionalValue<T?>` | Yes: absent key vs key containing `null` | Opt-in: `features.optional-presence` emits `Optional[T]` (Go 1.24+ `omitzero`); otherwise optional and nullable values share pointers |
| String / boolean / numeric property literals | Yes: base scalar types with literal checks when validation is enabled | Yes: literal types and schemas | Yes: base scalar types with generated literal validation |
| String enums and closed string-literal unions | Yes: enum classes | Yes: configurable enum/union/const output | Yes: named scalar types, constants and codecs |
| Numeric enums | Yes (default since 0.3.2): `features.numeric-enums` emits closed enums and numeric JSON codecs; `false` restores the legacy alias | Yes: numeric values and schemas | Yes: numeric enums and validation |
| Mixed string/numeric enum values | Yes (default since 0.3.2): `features.numeric-enums` preserves string/numeric primitive kinds | Yes: mixed literals and schemas | Yes: string type with member constants; JSON codec preserves string/numeric kinds |
| Extensible string unions (`"a" \| string`) | Yes (default since 0.3.2): `features.open-enums` emits string value classes with known constants; `false` restores the legacy alias | Yes: literals plus `(string & {})` | Yes: open enum accepts arbitrary strings |
| Untagged / mixed unions | Yes (default since 0.3.2): `features.untagged-unions` emits sealed JSON wrappers; `false` restores `JsonElement` with an `unsupported-union` warning | Yes: native unions and union schemas | Yes: variant structs with JSON codecs |
| `@discriminator` model hierarchies | Yes: sealed interfaces and derived classes | Yes: discriminated unions | Yes: union wrappers with tagged codecs; nested hierarchies (a derived model with its own `@discriminator`) dispatch level by level and leaves write every enclosing discriminator |
| `@discriminated` unions | Yes: model variants with `envelope: "none"` become sealed interfaces; object envelopes retain discriminator and payload names | Yes: envelope and non-envelope unions | Yes: envelope and non-envelope codecs, including variants that are themselves discriminated hierarchies |
| Template models / generic models | Yes: safe templates remain generic | Yes: generic types and schema factories | Yes: generic structs |
| Complex template models and template unions | Yes: concrete specializations retain inherited, tuple and union shapes; union representation uses the gates above | Partial: concrete instances where generic output is unsafe | Partial: concrete instances where generic output is unsafe |
| Custom scalars extending built-ins | Yes: inline, type alias or value class; `@Kotlin.type` overrides | Yes: underlying type; `@TS.type` overrides | Yes: inline or alias; `type-names` configures names |
| `unknown` | Yes: `JsonElement` | Yes: `unknown` | Yes: `any` |
| Tuple value types (`[string, int32]`) | Yes: named classes with fixed-position JSON array codecs | Yes: named tuple aliases with `z.tuple` / `Schema.Tuple` | Yes: named structs with fixed-position JSON array codecs |
| Type aliases (`alias`) | Yes: compiler-resolved type; no separate alias declaration promised | Yes: same | Yes: same |

Implementation: [shared type collection](../packages/core/src/ir/type-collector.ts)
(`TypeCollector.ref`, `collectModel`, `genericRef`),
[Kotlin declarations](../packages/kotlin/src/transform/declarations.ts)
(`DeclarationBuilder`), [TypeScript declarations](../packages/typescript/src/transform/declarations.ts),
[Go declarations](../packages/go/src/transform/declarations.ts) and
[Go unions](../packages/go/src/transform/unions.ts).
Tests: [shared types](../packages/core/test/ir/types.test.ts),
[Kotlin lifecycle payloads](../packages/kotlin/test/lifecycle.test.ts),
[Kotlin model fidelity](../packages/kotlin/test/complete-models.test.ts),
[Kotlin transforms](../packages/kotlin/test/transform.test.ts),
[Kotlin client model fidelity](../packages/kotlin/test/client-models.test.ts),
[TypeScript transforms](../packages/typescript/test/transform.test.ts),
[Go unions](../packages/go/test/unions.test.ts),
[Go additional properties](../packages/go/test/additional.test.ts) and
[Go model parity](../packages/go/test/model-parity.test.ts).

Kotlin's opt-in untagged-union decoder requires exactly one matching variant;
overlapping shapes fail with `SerializationException`. It is not a replacement for
the discriminator/envelope wire contract of a tagged union.

## Scalars, serialization and validation

| Feature | Kotlin | TypeScript | Go |
|---|---|---|---|
| Fixed-width signed / unsigned integers | Yes: JVM numeric types, widened unsigned types and `ULong` | Partial: `number` by default (64-bit precision lost); opt-in `big-numbers: bigint \| string` keeps `int64`/`uint64` exact as `bigint` or decimal text (wire stays a JSON number) | Yes: fixed-width Go numeric types |
| Unbounded `integer` / `numeric` | Yes (default since 0.3.2): `features.precise-numbers` uses exact `BigInteger` / `BigDecimal` JSON numbers; `false` restores legacy `Long` / `Double` | Opt-in: `big-numbers: bigint` (`integer` as `bigint`, `numeric` as exact text) or `string`; `number` (default) has JavaScript precision limits | Yes: `json.Number` by default; `integer: int64` narrows the range |
| `decimal` / `decimal128` | Yes (default since 0.3.2): `features.precise-numbers` preserves exact JSON numbers and explicit string encodings with either `decimal` mapping; `false` restores legacy JSON strings | Partial: strings by default (numeric min/max bounds warn `unsupported-bounds`); with `big-numbers` exact text sent as JSON numbers, bounds checked exactly | Yes: `json.Number` (default) or `decimal: shopspring` (`shopspring/decimal`) keep exact JSON numbers; `string` and `float64` options trade wire form or precision |
| Date/time/duration scalars | Yes: `java.time` by default, configurable `kotlin.time` mapping | Yes: strings (wire form per encoding); `utcDateTime` as `Date` (ISO, RFC 7231 and Unix-timestamp codecs) requires `date-type: date` and `features.zod` | Yes: timestamp strings or `time.Time`; plain date/time as strings or `plain-date: civil`; duration as ISO 8601 strings or `duration: time.Duration` (`ISODuration`) |
| JSON `bytes` | Yes: base64 `String` | Yes: base64 `string` | Yes: `[]byte` with JSON base64 encoding |
| `@encode(string)` on supported integers and decimals | Yes: explicit serializers preserve encodings in bodies, collections and generic properties | Yes: string representation and schemas | Yes: runtime `String*` types (e.g. `StringInt64`) encode JSON strings in properties, collections and generic properties |
| Other `@encode` forms | Yes: standard date/time, duration, base64url, string-encoded numbers/booleans and delimited arrays; custom names warn | Yes: RFC 7231/Unix-timestamp dates, numeric durations, base64url, string-encoded numbers/booleans typed as their wire form; delimited arrays are strings in models and joined arrays in parameters; custom names warn | Yes: RFC 7231 and Unix-timestamp dates (`HTTPDate`, `UnixTime` with `time.Time`, else their wire type), ISO 8601/seconds/milliseconds durations, base64url bytes (`Base64URL`), delimited arrays in models (`PipeDelimited[T]`, …) and parameters, string-encoded numbers/booleans; custom names warn |
| `@encodedName("application/json", …)` | Yes: serial names | Yes: wire-name property keys | Yes: JSON tags |
| Property defaults | Yes: scalar, enum, tuple, collection, nested-model and unambiguous union constructor defaults; opaque type mappings remain application-owned | Opt-in: `features.defaults` fills missing keys in zod/Effect decoding (scalars, enums, collections, models); unions, date codecs and exact numbers stay JSDoc-only | Yes: generated constructors and missing-property initialization; `features.defaults` gate |
| `@minLength`, `@maxLength`, `@minItems`, `@maxItems`, `@minValue`, `@maxValue`, exclusive numeric bounds, `@pattern` | Opt-in: `features.validation` (default true) checks literals, parameters, models and scalar collection elements | Opt-in: `features.zod` and/or `features.effect` schemas; client validation varies by target | Yes: `features.validation` model checks; server validation default on, client validation opt-in |
| External validation library integration | No separate validator target | Opt-in: Zod or Effect schemas | Opt-in: `features.validator` emits validator/v10 tags; tags cover a subset of generated checks |
| Optional third-party libraries | Opt-in: `kotlin.time`/kotlinx-datetime mapping | Opt-in: Zod, Effect, TanStack Query | Opt-in: `shopspring/decimal`, `google/uuid` (`@format("uuid")` scalars), `golang-sql/civil`, go-playground validator tags, OpenTelemetry (`otelhttp`) on client and servers |
| Unknown string enum values | Opt-in: `features.enum-unknown` decodes to a sentinel that cannot be encoded | Opt-in: `features.enum-unknown` widens enum types (`(string & {})` / `(number & {})`) and schemas to pass unknown values through (no sentinel; not for `enum-style: enum`) | Opt-in: `features.enum-unknown` sentinel; serialization rejects it |

Shared limits: the IR collects the nine constraint decorators listed above, not
every TypeSpec validation decorator. Inherited scalar constraints use the nearest declaration
for each bound or pattern. Kotlin retains exact numeric bounds and logical date/time/duration bounds,
including scalar collection elements; other targets have
their own validation coverage. Validation also depends on the mapped type. Custom opaque type mappings require
application-owned serialization/validation where generated schemas cannot know the
mapped type. See [type mapping](type-mapping.md) for encoding, date codecs and numeric
precision details, and [Go](go.md) for validator tag limits.

Implementation: [constraint and encoding collection](../packages/core/src/ir/type-collector.ts),
[Kotlin scalar mapping](../packages/kotlin/src/transform/type-map.ts),
[TypeScript scalar mapping](../packages/typescript/src/transform/type-map.ts),
[TypeScript property rendering](../packages/typescript/src/transform/declarations.ts),
[Go scalar mapping](../packages/go/src/transform/type-map.ts) and
[Go validation](../packages/go/src/validation.ts).
Tests: [Kotlin encoding](../packages/kotlin/test/encoding.test.ts),
[Kotlin model checks](../packages/kotlin/test/model-check.test.ts),
[Kotlin wire encodings](../packages/kotlin/test/wire-encodings.test.ts),
[Kotlin contract runtime tests](../e2e/kotlin/client/src/test/kotlin/ContractsE2ETest.kt),
[TypeScript constraints](../packages/typescript/test/constraints.test.ts),
[TypeScript Effect](../packages/typescript/test/effect.test.ts),
[Go options](../packages/go/test/options.test.ts) and
[Go validator tags](../packages/go/test/validator.test.ts).

## HTTP operations and transports

Here **Kotlin** means the Ktor client and server unless qualified; **TS grouped**
and **TS flat** are styles of the Next.js client; **Express** is the Express 5 server target, which
serves what both client styles send (see [Express server](typescript.md#express-server)). Go covers
the net/http client, net/http server and Gin server.

| TypeSpec / transport feature | Kotlin | TS grouped | TS flat | Express | Go |
|---|---|---|---|---|---|
| Services, namespaces, interfaces and HTTP operations | Yes | Yes | Yes | Yes: one router per service, handler interface per group | Yes: net/http client, net/http and Gin servers |
| URI-template paths (optional path parameters, `{/id}`, `{+path}`, `{.ext}`, `{;name}`) | Yes: client expands every operator; server routes optional (`{id?}`, mid-path segments as two routes) and trailing reserved (`{path...}`, DSL routing) parameters, and reports label/matrix routes `unsupported-path-expression` | Yes: RFC 6570 expansion | Yes: same | Yes: every operator, optional parameters anywhere (Express path strings or RegExp routes); required fragment parameters `unsupported-path-expression` | Yes: client expands every operator; servers route optional whole-segment parameters (`{id}`, `{/id}`, one route per combination) and a trailing `{+path}` catch-all, and report label/matrix/fragment and mid-segment expressions `unsupported-operation` |
| Scalar path / query parameters | Yes | Yes | Yes | Yes, also enums and scalar unions; 400 when a value does not decode | Yes, also enums and text-compatible scalar unions; 400 when a value does not decode |
| Header / cookie parameters | Yes | Yes: RFC 7231/Unix dates and delimited arrays in their wire form | Yes: `headers` / `cookies` objects after the query object | Yes: RFC 7231/Unix dates and delimited arrays decoded from their wire form | Yes: scalar, enum and list headers and cookies |
| Array / model parameters | Yes: structured JSON parameter codecs, arrays and query serialization | Yes: structured (record/model/tuple) parameters as JSON text, delimited and exploded arrays | Yes: same encodings in query, header and cookie objects | Yes: exploded and delimited arrays; structured (record/model/tuple) parameters parsed from JSON text | Yes: exploded and delimited arrays; model, record and non-text union parameters as JSON text |
| JSON request and response bodies | Yes | Yes | Yes | Yes: validated with zod or Effect schemas (`features.validate`, optional `validate-responses`) | Yes |
| Bodyless success (`void`, e.g. 204) | Yes | Yes | Yes | Yes | Yes |
| Several success responses / response headers | Yes: generated result types | Yes: generated result types; same-status variants picked by `Content-Type` | Yes: same result types | Yes: handlers return `{ status, body, headers }` variants; same-status variants told apart by the returned body | Yes: `<Op>Response` with `StatusCode`, typed header fields and a body field per status; same-status variants get a field per media type (`Body200JSON`, `Body200OctetStream`), read by `Content-Type` and written from the field the service sets |
| Declared `@error` responses | Yes: typed results/exceptions | Yes: typed error classes, configurable | Partial: single configured error class, optional `error-model` | Yes: thrown generated error classes or any `HttpError`, bodies encoded with their codecs | Yes: raw or typed HTTP errors; fixed/range/default error statuses |
| Non-JSON text bodies | Yes | Yes: scalar text bodies sent as text, read as the declared scalar | Yes: same | Yes | Yes: scalar text bodies through the parameter text codecs |
| Raw binary `bytes` bodies | Yes: `ByteArray`; client has opt-in scoped streaming download | Yes: sends `Uint8Array \| ArrayBuffer \| Blob`, reads `Uint8Array` | Yes: same | Yes: `Uint8Array` request and response bodies | Yes: `[]byte` request and response bodies |
| `Http.File` request bodies / model-form `@multipartBody` uploads | Yes: configurable server buffering/streaming | Yes: `Blob` / `FormData` | Yes: `Blob` / `FormData` | Yes: buffered (`bodyLimit`); files as `File`/`Blob`, JSON parts validated, `form-data` and `mixed` | Yes: `File` (name, content type, contents) and per-operation form structs (file, text and JSON parts, repeated parts); buffered within `max-body-size` |
| `Http.File` / multipart responses | Yes: buffered files and typed model/tuple multipart responses | Yes: `Blob`/`File` downloads; model and tuple multipart responses (form-data and mixed) | Yes: same | Yes: files with `Content-Disposition` names; model and tuple multipart (form-data and mixed) | Yes: `File` downloads and form structs (model and tuple form), written and read as `multipart/form-data` or `multipart/mixed` |
| Tuple-form `@multipartBody` | Yes: named and positional tuple parts | Yes: `item1`, `item2`, … object; named or positional parts | Yes: same | Yes: same `item1`, `item2`, … object; named or positional parts | Yes: form structs with `Item1`, `Item2`, … fields; unnamed parts travel as `part1`, `part2`, … (matched by name, not position) |
| `@useAuth` | Yes: per-request credential providers, `onUnauthorized` refresh-and-retry-once, `customAuth` for unsupported schemes; server maps any scheme to an installed provider via `auth-providers` | Yes: static or async per-request credentials, `onUnauthorized` refresh-and-retry-once (not streamed bodies or WebSockets), `customAuth` for unsupported schemes | Yes: same | Yes: bearer (also OAuth2/OpenID Connect tokens), basic and API key verifiers plus `CustomAuthVerifier`s for other schemes, OR-of-AND alternatives and 401 challenges; without a verifier, alternatives needing an unsupported scheme fail closed (401) | Yes: client credential providers (bearer, basic, API keys in header/query/cookie), `OnUnauthorized` refresh-and-retry-once, `CustomAuth` hook; servers verify each scheme through `With<Scheme>` options with 401 challenges |
| Typed SSE (`SSEStream<@events union>`) and untyped `text/event-stream` | Yes: `Flow`; opt-in client reconnection (`SseReconnect`) with `Last-Event-ID` and `retry:`; server `features.sse-resume` exposes `lastEventId` and per-event `id`/`retry` | Yes: `AsyncIterable`; opt-in `sseReconnect` with `Last-Event-ID` and `retry:` | Yes: same | Yes: handlers return `AsyncIterable` / `Iterable` events, typed by event name, terminal events; `ctx.lastEventId` and `id`/`retry` fields (`SseFields`) | Yes: client `*Stream[<Op>Event]` / `*Stream[SSEMessage]` with opt-in reconnection (`SSEReconnect`); servers write `func(yield …)` iterators and expose `LastEventID(ctx)` |
| JSON Lines (`JsonlStream<T>`, `application/jsonl` / `application/x-ndjson`) | Yes: request/response `Flow<T>` | Yes: request/response `AsyncIterable<T>`; streams with headers or other successes are result variants | Yes: same | Yes: request/response `AsyncIterable<T>`, items validated | Yes: client `*Stream[T]` responses and iterator request bodies; servers read request items lazily and write iterator responses |
| Custom/raw HTTP streams (`HttpStream`, wire body `bytes` / `string`) | Opt-in: `features.raw-streams` generates request/response `Flow<ByteArray>` / `Flow<String>` chunks; application owns record framing | Opt-in: `features.raw-streams` (TypeScript emitter) yields `AsyncIterable<Uint8Array>` / `AsyncIterable<string>` (response/declared charset, UTF-16 BOM) and streams iterable or `ReadableStream` request chunks | Opt-in: same | Opt-in: `features.raw-streams` reads `AsyncIterable<Uint8Array>` / `AsyncIterable<string>` (request charset) and writes iterables or `ReadableStream`s | Opt-in: `features.raw-streams` uses `io.Reader` request bodies and `io.ReadCloser` (client) / `io.Reader` (server) responses, flushed as they are written |
| Additional framed protocols (e.g. JSON text sequences) | No built-in codec; Kotlin raw streams can carry their wire bytes/text | No built-in codec; raw streams can carry their wire bytes/text | Same | Same | No |
| SSE-encoded request streams | No: `unsupported-request-stream` error | No | No | No | No |
| WebSockets | Opt-in: Ktor client/server `webSocket` metadata and scoped sessions; frame protocols are application-owned | Opt-in: `@meta("typescript:ts-nextjs-client", #{ webSocket: true })` methods open a `WebSocket` (URL, query, credentials, handshake headers via a configurable factory; browsers cannot send headers) | Opt-in: same | Opt-in: `@meta("typescript:ts-express-server", #{ webSocket: true })` (or the client key) serves `ws` handlers through `attach<Service>WebSockets` | Opt-in: `@meta("go", #{ webSocket: true })` methods dial or accept a `github.com/coder/websocket` connection after parameters and auth; `WithWebSocketOptions` configures the server handshake |
| Automatic pagination (`@list`) | Yes: client `<op>Pages` / `<op>Items` Flows (next link, continuation token, offset, page index; body-located values); `features.paging` | Yes: `<op>Pages` / `<op>Items` async iterators, `<op>FromLink`, Effect Streams, `useInfinite…` hooks; `features.paging` | Yes: same | Not needed: paging operations are served as ordinary operations | Yes: client `<Op>Pages` / `<Op>Items` iterators and `<Op>FromLink` (next link, continuation token, offset, page index) |
| API version on the wire (`api-version` option) | Yes: client sends the version (header or query, `apiVersion` constructor override); server validates it (400; `validateApiVersion = false`) | Yes: sent by grouped, flat and Effect clients (`apiVersion` config override) | Yes: same | Yes: validated (400; `validateApiVersion: false`) | Yes: client sends the version (`APIVersion` override); servers validate it (400; `WithoutAPIVersionValidation`) |
| Long-running-operation polling | No generated helper | No generated helper | No generated helper | No generated helper | No generated helper |

Qualifications:

- Go's operation planning (`goOperations`) rejects, with `unsupported-operation`, nullable, `unknown`, byte
  and file parameters, success responses sharing a status without distinct body media types, streamed
  responses next to other success responses, and streamed error responses. Server paths require
  whole-segment placeholders (or a trailing `{+path}`) and unambiguous router patterns. Go streams are
  iterators (`func(yield func(T, error) bool)`) on the server and `Stream[T]` values on the client; WebSockets
  use `github.com/coder/websocket` and raise the module's Go version to at least 1.23.
- Ktor and TS credential generation supports bearer, basic and API keys (header,
  query, cookie). OAuth2 uses a supplied bearer token from a per-request provider; token
  acquisition stays application-owned, but `onUnauthorized` lets the client refresh and resend once
  after a 401. Unsupported schemes warn `unsupported-auth-scheme` and are sent through the `customAuth` hook.
  Ktor server authentication requires application-installed providers. Compound alternatives
  isolate provider evaluation; generated failures use a 401 challenge. See [authentication](authentication.md)
  for principal and challenge behavior.
- Kotlin SSE and JSON Lines retain response headers and multiple success variants through scoped
  client callbacks; simple single-success responses keep their cold `Flow` API. Both TypeScript client
  styles return SSE, JSON Lines and raw streams with headers or alternate successes as result variants whose `body`
  is a lazily read `AsyncIterable`. Typed SSE needs the optional TypeSpec events/streams/SSE libraries.
  Client reconnection with `Last-Event-ID` and `retry:` is opt-in (GET/HEAD only unless `allowUnsafeMethods`);
  streams inside multi-variant results do not reconnect. See [server-sent events](server-sent-events.md).
- Kotlin raw streams preserve wire bytes or incrementally decoded text. Transport chunk boundaries are
  not logical item boundaries, and the logical `HttpStream` item type does not select a custom framing codec.
  Raw request bodies must be required and can be collected once; empty flows represent empty bodies.
  Text honors the declared/request/response charset, defaulting to UTF-8. Unsupported request media types
  or charsets answer 415; malformed request text answers 400 when consumed. Declared error responses remain buffered.
- Upload support does not imply arbitrary MIME support: TS sends `FormData` as
  `multipart/form-data`, including for a declared `multipart/mixed` body. The Express server
  accepts either media type and buffers multipart and file bodies up to `options.bodyLimit`
  (default 1 MB); only JSON Lines and raw request streams are read incrementally. Inherited
  multipart parts and `Http.File` in JSON have additional limits; see [uploads](uploads.md).
- TS React Query hooks and Server Actions skip upload and streaming operations.
  Server Actions exist only in the grouped style. Effect client methods/Streams are
  opt-in on the client target separately from model Effect schemas; see [TypeScript](typescript.md).
- Pagination helpers follow `@list` operations whose links and tokens are in the response body; values read
  from response headers, or operations with several success responses, warn `unsupported-paging` and keep
  only the plain method. See [pagination](pagination.md). Long-running-operation polling is not generated.

Implementation: [shared HTTP IR](../packages/core/src/ir/services.ts),
[Ktor client planning](../packages/kotlin-ktor-client/src/plan.ts),
[Ktor server planning](../packages/kotlin-ktor-server/src/plan.ts),
[Ktor WebSocket validation](../packages/kotlin-ktor-client/src/websocket.ts),
[TS grouped planning](../packages/ts-nextjs-client/src/plan.ts),
[TS flat validation](../packages/ts-nextjs-client/src/flat.ts),
[Express planning](../packages/ts-express-server/src/plan.ts),
[Express routes](../packages/ts-express-server/src/paths.ts),
[Express runtime](../packages/ts-express-server/templates/ts-express/runtime.eta) and
[Go operation validation](../packages/go/src/transform/operations.ts),
[Go HTTP planning](../packages/go/src/http/operations.ts),
[Go client methods](../packages/go-nethttp-client/src/method.ts) and
[Go server handlers](../packages/go/src/server/handler.ts).
Tests: [Ktor client](../packages/kotlin-ktor-client/test/client.test.ts),
[Ktor server](../packages/kotlin-ktor-server/test/server.test.ts),
[multipart responses](../packages/kotlin-ktor-server/test/multipart-responses.test.ts),
[JSON Lines](../packages/kotlin-ktor-server/test/json-lines.test.ts),
[streaming response metadata](../packages/kotlin-ktor-server/test/streaming-responses.test.ts),
[raw stream generation](../packages/kotlin-ktor-server/test/raw-streams.test.ts),
[raw stream runtime and cancellation](../e2e/kotlin/server/src/test/kotlin/RawStreamsE2ETest.kt),
[WebSockets](../packages/kotlin-ktor-client/test/websocket.test.ts),
[TS grouped client](../packages/ts-nextjs-client/test/client.test.ts),
[TS flat client](../packages/ts-nextjs-client/test/flat.test.ts),
[TS auth runtime](../packages/ts-nextjs-client/test/auth.runtime.test.ts),
[Express server runtime](../packages/ts-express-server/test/server.runtime.test.ts),
[Express transports](../packages/ts-express-server/test/transports.runtime.test.ts),
[Express multipart, files, structured parameters and defaults](../packages/ts-express-server/test/coverage.runtime.test.ts),
[Express Effect validation](../packages/ts-express-server/test/effect.runtime.test.ts),
[TS client against Express server](../e2e/typescript/server/test),
[Go client/server](../packages/go/test/emitter.test.ts),
[Go HTTP features on net/http and Gin](../packages/go/test/http-features.test.ts),
[Go server paths](../packages/go/test/paths.test.ts) and
[Gin server](../packages/go-gin-server/test/emitter.test.ts).

## Shared metadata, versioning and extension points

| Feature | Kotlin | TypeScript | Go |
|---|---|---|---|
| `@versioned`, version selection and dependency mutation | Yes: one version per emit | Yes: one version per emit | Yes: shared version resolution |
| Generated API version constant | Yes: `features.api-version` | Yes: `features.api-version` | Yes: `features.api-version` |
| `@doc` / deprecation metadata | Yes: KDoc and `@Deprecated` on declarations, properties, enum/union wrapper members, clients and services; parameter metadata becomes `@param` KDoc; shared sealed-variant metadata is documented on the union | Yes: JSDoc and `@deprecated` on declarations, properties, enum members, parameters, operations, hooks, actions and clients; union variant metadata listed on the union; flat methods get `@param` lines | Yes: doc comments on types, fields, enum members, union variants, request fields, client methods and service methods; `#deprecated` adds a `Deprecated:` paragraph (reported by gopls/staticcheck) |
| `@friendlyName` and configured naming | Yes | Yes | Yes |
| Arbitrary custom decorator semantics | No automatic behavior; captured for plugins/templates | Same | Same |
| Visibility/lifecycle-specific model projections | Opt-in: `features.lifecycle-models` creates HTTP lifecycle payload projections | Opt-in: same feature on the TypeScript emitter (`UserCreate`, `UserUpdate`, …) | Opt-in: same feature on the Go emitter; HTTP targets use the projections |
| `model-collection: reachable`, `include-services`, `include-operations`, `include-types` | Opt-in: shared selection before language transforms | Same | Same |
| `@meta`, plugins and layered template overrides | Yes: language/target-specific supported keys | Yes: language/target-specific supported keys | Yes: language/target-specific supported keys |

Versioning applies the selected version's additions/removals, renames, optionality
and type changes before targets run. Set the `api-version` target option to send (clients) or
validate (servers) the selected version as a header or query parameter; without it nothing is sent. Generate multiple versions in separate emits. Shared types
needed at incompatible versions warn `version-conflict`; see [versioning](versioning.md).

Enable Kotlin `features.lifecycle-models` to generate distinct read/create/update payloads
using HTTP lifecycle visibility, including recursive and collection references. PATCH fields
follow the pinned HTTP library: explicitly declare optional properties (implicit PATCH optionality
is disabled by default in TypeSpec 1.16). TypeScript and Go accept the same feature on their emitters. Custom decorators
are retained as metadata, not executed as new generation features. `@meta` keys are
language/target-specific, so a Kotlin customization does not imply a Go equivalent.

Implementation: [version resolution](../packages/core/src/ir/versioning.ts),
[selection](../packages/core/src/ir/selection.ts),
[docs metadata](../packages/core/src/ir/docs.ts),
[decorator collection](../packages/core/src/ir/decorators.ts) and
[pipeline](../packages/core/src/pipeline/run.ts).
Tests: [versioning IR](../packages/core/test/ir/versioning.test.ts),
[decorators](../packages/core/test/ir/decorators.test.ts),
[Kotlin metadata and exact bounds](../packages/kotlin/test/partial-support.test.ts),
[selection](../packages/kotlin/test/client-models.test.ts) and
[pipeline](../packages/core/test/pipeline/run.test.ts).
Configuration: [options](options.md), [decorators](decorators.md),
[language metadata](language-metadata.md), [customizing output](customizing-output.md).

## Maintaining this matrix

When adding a feature, update the affected model and transport rows together,
including gates, diagnostics and lossy fallbacks. Link the responsible implementation
and positive/negative tests. Shared IR support alone is insufficient evidence that
every language or HTTP target supports a feature.

The linked tests include IR assertions, emitted-source checks and generated-code
runtime tests; they are evidence of specific cases, not exhaustive conformance.
The [CI workflow](../.github/workflows/ci.yml) runs `pnpm build`, `pnpm typecheck`,
`pnpm exec vitest run` and `pnpm e2e`. The E2E suites compile/run generated Kotlin,
TypeScript and Go; see the [development prerequisites](../README.md#development).
Runtime evidence is linked to the generated-code fixtures above; the matrix does not
claim exhaustive TypeSpec conformance. No dedicated Markdown formatter or linter is configured in the root
[package scripts](../package.json).
