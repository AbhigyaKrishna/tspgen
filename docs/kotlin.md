# Kotlin

Configure the Kotlin emitter in `tspconfig.yaml`:

```yaml
emit:
  - "@abhigyakrishna/tspgen-kotlin"
options:
  "@abhigyakrishna/tspgen-kotlin":
    package: "com.acme.pets"            # base package (default "generated")
    packages:                           # TypeSpec namespace → Kotlin package (longest prefix wins)
      - { namespace: "PetStore.Admin", package: "com.acme.admin" }
    errors: typed                       # typed | thrown (error responses documented only; you throw your own)
    features:                           # on/off gates; every key with its default: Options reference
      validation: true                  # constraint decorators → init { } checks (default true)
    targets:
      - "@abhigyakrishna/tspgen-kotlin-ktor-server":
          output-dir: ./gen/server      # optional, any target: write its files elsewhere
          routing-style: dsl            # dsl | resources | <plugin-registered>
          auth-providers:               # auth scheme id → Kotlin expression naming the Ktor provider
            BearerAuth: JWT_AUTH
          features:
            module: true                # false: no <Service>Module.kt
      - "@abhigyakrishna/tspgen-kotlin-ktor-client": {}
```

All options, with kinds and defaults, are listed in [Options reference](options.md).

`packages` is a list, not a map (TypeSpec rejects dots in `tspconfig` option keys): the longest matching
namespace prefix wins, `@Kotlin.packageName` on a type wins over `packages`, and anonymous inline types
(no namespace) always go to `<package>.models`. On the Ktor server target, the same mapping applies per
service/routes unit (see `grouping` below): a unit lands in its groups' mapped package only when every
group in it maps to the same one, otherwise it falls back to the target package.

Output (inside the emitter output dir):

```
models/<pkg>/models/…   data classes, enums, sealed interfaces           (shared)
models/<pkg>/api/…      <Op>Result sealed types, <Error>Exception types   (shared)
server/<pkg>/server/…   <Group>Service, <Group>Routes, <Service>Module, <Service>Errors, ServerSupport
client/<pkg>/client/…   <Group>Client, <Service>ApiClient, ClientSupport
.generated-manifest.json
```

Re-emitting deletes only files listed in the previous manifest; hand-written files are never touched.
Implement the generated `…Service` interfaces outside the output directory.

`models-output-dir` (language option) and `output-dir` (any target's options) move those files to another
directory, e.g. models into a shared contract module and routes into the feature module. Paths are relative
to the project root and may use `{project-root}` / `{emitter-output-dir}`; paths inside each directory are
unchanged (`models/…`, `server/…`), and every directory gets its own `.generated-manifest.json` with an entry
per emitter, so the Kotlin and TypeScript emitters can share a directory. A directory a target no longer
writes to is cleaned up on the next run. The Next.js client rewrites its imports of the models when they live
elsewhere (other TypeScript targets: see `TargetContext.modelsOutputDir`).

**Generics.** A template model is generated once as a generic class and every use passes its arguments:
`model Page<T> { items: T[]; total: int64 }` → `data class Page<T>(val items: List<T>, val total: Long)` and
`Page<Pet>` at each use (TypeScript: `interface Page<T>`, with zod a `PageSchema(itemSchema)` function). A
template that needs per-instance models — a base model or `@discriminator`, HTTP metadata, `...T` spreads, a `Record` spread of a type parameter (`...Record<T>`),
`@friendlyName`, or a type parameter inside an inline model or union (`meta: { first: T }`, `T | string`) —
still gets one model per instance (`PagePet`), as does a template used directly as a variant of a
discriminated union, and everything with `features.generics: false` (per template: `@meta("kotlin", #{ features: #{ generics: false } })`).
Per-instance names join every argument level: `Page<Box<Cat>>` → `PageBoxCat`, `Maybe<Maybe<int32>>` → `MaybeMaybeInt32`.

**Date and time.** With `date-time: java.time` (the default) `utcDateTime`, `offsetDateTime`, `plainDate`,
`plainTime` and `duration` map to `java.time.Instant`, `OffsetDateTime`, `LocalDate`, `LocalTime` and
`Duration`. kotlinx.serialization has no serializers for them, so `models/<pkg>/models/ModelSerializers.kt`
holds ISO-8601 serializers for the ones in use (a java.time class is written qualified, e.g.
`java.time.Duration`, when a generated type has the same name) and each model file using them declares
`@file:UseSerializers(...)`; Ktor parameters and headers of these types use `X.parse` / `toString()`. The
same file also holds `BigDecimalSerializer` / `ULongAsStringSerializer` when decimals or string-encoded
`uint64` are used — generated with `date-time: kotlin.time` too, since neither depends on the date-time
option — and declares `modelSerializersModule`, which the server's `serverJson` and the client's `<Service>Json`
include so bodies that are java.time values themselves (`List<Instant>`) work; with `features.module: false`,
install `json(serverJson)` (or your own Json with `serializersModule = modelSerializersModule`) in your own
`ContentNegotiation`.

**Sealed unions.** A `@discriminated(#{ envelope: "none" })` union of models becomes a sealed interface. A
variant model nothing else references is declared inside it, named after its variant key
(`union NodeSource { catalog: CatalogSource }` → `NodeSource.Catalog`, or `@Kotlin.name` on the model);
variants used elsewhere stay top-level. `union-variants: top-level` keeps every variant in its own file.

**Discriminators.** A discriminated model that nothing extends is a data class with the discriminator as a property. When a
hierarchy has discriminators on several levels, each class has them all as properties with defaults
(`kind = "shark"`, `sharktype = "saw"`).

**Same names.** Models with one name in different namespaces are prefixed with their innermost namespace (`CatsPet`,
`DogsPet`); the model in the outermost namespace keeps its name if it is the only one there. `@Kotlin.name` or a different
package (`packages`) avoids the prefix. Interfaces with one name all get the prefix: `interface Api` in `Cats` and `Dogs`
becomes `CatsApiClient` and `DogsApiClient`.

**Header dates.** `utcDateTime` and `offsetDateTime` request and response headers without `@encode` are HTTP dates
(`Sun, 01 Feb 2026 00:00:00 GMT`). Use `@encode("rfc3339")` on the header for ISO 8601.

## Publishing as a library

`features.package-files` (off by default) writes `build.gradle.kts`, `settings.gradle.kts` and `README.md` next to the models:

```yaml
package: com.acme.pets
package-name: com.acme:pet-api     # group:artifact; default com.acme.pets:pets
package-version: 1.4.0             # default 0.1.0
features: { package-files: true }
```

The build compiles the models and the Ktor targets into one library and declares their dependencies (Kotlin 2.4.20,
Ktor 3.6.0, JVM 17). Run `gradle publishToMavenLocal` to publish it locally. A Ktor engine is yours to add; only
`features.mocks` adds one (`ktor-server-cio`).

## Every version at once

`version: all` generates each version into its own directory, with the version at the end of every package, so one program
can use them all (see [versioning](versioning.md#every-version-at-once)):

```kotlin
import com.acme.pets.v1.client.PetStoreApiClient as PetStoreV1
import com.acme.pets.v2.client.PetStoreApiClient as PetStoreV2
```

This covers `package`, `packages`, `@Kotlin.packageName` and a target's own `package`. The name is the version enum member in
lower case: other characters become `_`, and a `v` is put in front unless it starts with `v` and a digit (`2024-01-01` →
`v2024_01_01`, `preview` → `vpreview`). With `package-files`, a set `package-name` gets the version too: `pet-api-v2`.
`1` and `v1` both become `v1`, which is not reported: rename one.

## XML bodies

Models sent as `application/xml`, `text/xml` or a `+xml` type use a generated codec (`models/<pkg>/models/xml/XmlSupport.kt`),
in the client and the server, without an option or dependency. Names follow `@encodedName("application/xml", …)` and
[`@typespec/xml`](https://typespec.io/docs/libraries/xml/reference/) (attributes, unwrapped lists and text, namespaces).

```tsp
@Xml.name("pet") model Pet { @Xml.attribute id: int64; name: string; @Xml.unwrapped @Xml.name("tag") tags: string[] }
@get readXml(@path id: int64): { @header contentType: "application/xml"; @body pet: Pet };
```

- A body that offers XML and another type is not sent as XML. Strings and bytes are sent as they are.
- The client asks for XML with `Accept`. The server answers malformed XML with 400 and another media type with 415.
- Document types, entities and elements nested deeper than 64 are rejected. The reader uses SAX, which Android has too; it
  is tested on the JVM only.
- Some shapes have no XML form: discriminated models, unions of models, tuples, additional properties next to declared ones,
  text mixed with child elements. Such an operation is skipped with the warning `unsupported-xml`.

## Optional libraries

Like the Go and Python emitters, the Kotlin emitter and Ktor targets have opt-in support for common libraries. Each is
off by default; add the dependency only when you turn its option on.

| Option | Library | Generated code |
|---|---|---|
| emitter `uuid: java` | JDK [`java.util.UUID`](https://docs.oracle.com/en/java/javase/17/docs/api/java.base/java/util/UUID.html) | String scalars with `@format("uuid")` (`@format("uuid") scalar uuid extends string;`) as `UUID` in models (defaults, lists, maps, nullables), parameters and service signatures. `ModelSerializers.kt` gets a `UUIDSerializer` (registered with `@file:UseSerializers` and in `modelSerializersModule`, like the java.time ones) writing the canonical lowercase text; it and the Ktor parameter decoders accept only the canonical 36-character form in any case — `UUID.fromString`'s short forms (`1-2-3-4-5`) are rejected (400 on the server). |
| emitter `uuid: kotlin` | stdlib [`kotlin.uuid.Uuid`](https://kotlinlang.org/api/core/kotlin-stdlib/kotlin.uuid/-uuid/) | The same scalars as `Uuid`, serialized by kotlinx.serialization's built-in `Uuid` serializer (kotlinx.serialization 1.7.2+); parameters use `Uuid.parse` / `toString()` (400 on malformed values). `Uuid` is stable since Kotlin 2.4; for 2.0.20–2.3 every generated file using it declares `@file:OptIn(kotlin.uuid.ExperimentalUuidApi::class)` (your own code using `Uuid` still opts in itself). |
| Ktor client `features.opentelemetry` | [`opentelemetry-ktor-3.0`](https://github.com/open-telemetry/opentelemetry-java-instrumentation/tree/main/instrumentation/ktor/ktor-3.0/library) | `HttpClientConfig<*>.<svc>Defaults(format, openTelemetry = GlobalOpenTelemetry.get())` also installs `KtorClientTelemetry` (a client span per request, trace context injected into the request headers). The generated clients take any `HttpClient`: one you build without `<svc>Defaults` is used as is. |
| Ktor server `features.opentelemetry` | [`opentelemetry-ktor-3.0`](https://github.com/open-telemetry/opentelemetry-java-instrumentation/tree/main/instrumentation/ktor/ktor-3.0/library) | `Application.<svc>Module(…, openTelemetry = GlobalOpenTelemetry.get())` installs `KtorServerTelemetry` before any other plugin (server spans named by route, `GET /members/{id}`, continuing the propagated trace context). Needs `features.module` (with `module: false` it warns; install the plugin in your own module). |

`@format("email")` has no standard Kotlin type, so emails stay `String` (add your own check with `@pattern`).
Spans use the `OpenTelemetry` you pass, by default the global one; configure the SDK and exporters in your
application. Gradle: `implementation("io.opentelemetry.instrumentation:opentelemetry-ktor-3.0:<version>")` (e.g.
`2.34.0-alpha`).

```yaml
options:
  "@abhigyakrishna/tspgen-kotlin":
    uuid: java            # or kotlin
    targets:
      - "@abhigyakrishna/tspgen-kotlin-ktor-client": { features: { opentelemetry: true } }
      - "@abhigyakrishna/tspgen-kotlin-ktor-server": { features: { opentelemetry: true } }
```

```kotlin
fun Application.module() = directoryModule(MyMembersService(), openTelemetry = otel)
val api = DirectoryApiClient(HttpClient(CIO) { directoryDefaults(openTelemetry = otel) }, baseUrl)
```

## Model fidelity

Kotlin supports typed additional properties alongside declared fields, fixed-position tuple JSON arrays,
object-envelope discriminated unions, nested constructor defaults and exact numeric literal values.
Additional-property codecs retain unknown values and reject collisions with declared wire names.
`features.validation` checks property literals, inherited scalar constraints, scalar collection elements
and HTTP parameters and scalar bodies as well as models. Numeric bounds retain arbitrary precision;
date/time/duration bounds compare logical values, including normalized offsets for timestamps.
KDoc and deprecation metadata are emitted for model members, union variants, services, clients and
operations; documented or deprecated parameters appear in the method's `@param` KDoc.

These API-changing representations are on by default since 0.3.2 (set a gate to `false` for the legacy output):

```yaml
features:
  numeric-enums: true       # default on: closed numeric/mixed enums with primitive-kind JSON codecs
  open-enums: true          # default on: extensible string value classes and known constants
  precise-numbers: true     # default on: exact integer/numeric/decimal JSON numbers; @encode(string) retained
  strict-optionals: true    # default on: OptionalValue for all optional fields; reject non-nullable nulls
  untagged-unions: true     # default on: JSON wrappers; ambiguous input is rejected
  optional-presence: true   # off by default: OptionalValue for optional nullable properties
  lifecycle-models: true    # off by default: separate HTTP request/response lifecycle shapes
  raw-streams: true         # off by default: custom HTTP stream wire chunks; application owns record framing
```

The five lossless gates default true; `optional-presence`, `lifecycle-models` and `raw-streams` default false.
See [upgrading](upgrading.md) to restore the pre-0.3.2 output. With `lifecycle-models`, a read-only `id` is
absent from create payloads and a create-only `password` is absent from read payloads. Projections follow
HTTP request visibility and `@returnTypeVisibility`, including nested references and collection items.
Templates requiring distinct shapes specialize per use. In TypeSpec 1.16, PATCH properties retain their
declared optionality by default; declare a partial update model with `?` fields.

See [type mapping](type-mapping.md) for encodings and number mappings, [uploads](uploads.md) for typed
file/multipart responses and tuple uploads, and [streaming](server-sent-events.md#json-lines-kotlin) for
JSON Lines. The [compatibility matrix](compatibility.md) records the target-specific limits. `@list` operations get
`<op>Pages` / `<op>Items` Flow helpers in the Ktor client; see [pagination](pagination.md).

## Server

```kotlin
fun Application.module() = petStoreModule(MyPetsService())   // installs JSON, StatusPages, routing
```

Or compose it yourself: `routing { petStoreApiRoutes(pets) }` and `install(StatusPages) { petStoreErrors() }`.
Throw a generated `…Exception` (e.g. `NotFoundException(NotFound("…"))`) to send a typed error response.

**JSON.** Requests, responses, multipart JSON parts and event payloads share `serverJson` (`ServerSupport.kt`,
public, `internal` with `visibility: internal`): Ktor's `DefaultJson` with `encodeDefaults = false` — unset optional properties (and optional properties
equal to their default) are omitted instead of written as `null`, matching the TypeScript models and zod schemas —
plus the models' serializers. Required properties with a default are always written
(`@EncodeDefault(EncodeDefault.Mode.ALWAYS)` on the model), since the other languages' models require them. `features.encode-defaults: true` writes them again; `features.ignore-unknown-keys: true`
accepts request fields the models don't declare (default: 400). `serverJson` is generated with or without the
module; with `features.module: false`, install `json(serverJson)` in your own `ContentNegotiation` to keep the same
wire format. A body whose JSON form its Kotlin type does not carry — an `@encode(string)` `int64`/`uint64` scalar
(inline or typealias) as the whole body, or inside a `List`/`Map` (`List<Long>`), which `call.receive<T>()` and
`call.respond` would write as numbers — is read and written through `serverJson` with an explicit serializer
(`receiveJson`/`respondJson` in `ServerSupport.kt`, e.g. `ListSerializer(LongAsStringSerializer)`), whatever Json
your content negotiation installs; typed error bodies, JSON event payloads and multipart JSON parts get the same
serializer. Such a request body with a non-JSON content type answers 415.

**Errors.** `<Service>Errors.kt` declares `StatusPagesConfig.<svc>Errors(responder)`: typed `…Exception`s answer their
status and error body; every other error the generated routes raise — any other `ApiException`,
`BadRequestException` (missing or unparsable parameters, request bodies that fail to decode or fail a model check),
`PayloadTooLargeException` and `ContentTransformationException` (an unsupported content type) — goes to `responder`
as a `ServerError` (`status`, `detail`, `kind`, `cause`). The default responder answers an RFC 9457
`application/problem+json` body — `{"type":"about:blank","title":"Bad Request","status":400,"detail":"name must not be blank"}`;
with `error-body: none` it answers the status without a body.

`detail` is safe to send: the message of a missing or unparsable parameter, a multipart check or a failed model check
(`ModelCheckException`); `Malformed request body` plus the fields missing and the JSON path when known for a body that
does not decode (`Malformed request body: missing 'name'`), a value its serializer rejects (`"abc"` for a `decimal`)
included; `Content type … is not supported` for a 415. kotlinx's own messages
name model classes and echo the request body, so don't build messages from `cause.message`. `kind` is one of
`MissingParameter`, `InvalidParameter`, `MalformedBody`, `FailedCheck`, `PayloadTooLarge`, `UnsupportedMediaType`,
`ApiException`. Kinds and `ServerError` fields may be added in later releases: keep an `else` branch in a `when` over
`kind`.

To answer in your own error model:

```kotlin
install(StatusPages) {
    shopErrors { error ->
        respond(error.status, ErrorResponse(error.status.value, codeOf(error.kind), error.detail, callId))
    }
}
```

(`callId` needs the `CallId` plugin installed; drop it, or use whatever request id your app already carries, if you
don't install one.)

Your own `install(StatusPages)` — in another module, or with `features.errors: false` (no `<Service>Errors.kt`, and
no StatusPages dependency) — can classify the same errors with `call.serverErrorOf(cause)` (null for exceptions the
generated server doesn't raise) and answer problem+json with `call.respondProblem(status, detail)`.

The module installs StatusPages with `<svc>Errors()`; `features.status-pages: false` leaves StatusPages to you (call
`<svc>Errors()` in your own `install(StatusPages) { … }`). Handlers registered after `<svc>Errors()` replace the
generated one for the same exception class. A buffered multipart model whose `init { }` check fails answers 400,
not 500. `IllegalArgumentException` is not mapped globally: thrown by a service, it is still a 500.

### Paths and shared routes

Both routing styles support these URI templates, and the Ktor client builds the same paths:

| Template | Example path | Notes |
|---|---|---|
| `{id}` | `/7` | lists and records are joined with commas: `a,b` |
| `{/id}`, `{/ids*}` | `/7`, `/a/b` | an exploded list must come last |
| `{.ext}`, `{;color}` | `.json`, `;color=red` | may be optional, lists or records |
| `{+path}` | `/a/b.txt` | keeps slashes; must come last |

Not supported on the server, and reported as `unsupported-path-expression`: fragments (`{#id}`), several parameters in one
label or matrix expression, and an optional label or matrix parameter that fills a segment before the last one.

Operations may share a verb and path (`@sharedRoute`). The server picks one by `Accept` when their response types differ,
else by the request's `Content-Type`; a request matching neither answers 406 or 415. If nothing tells them apart, the warning
`ambiguous-route` is reported and only the first is reached.

### Mocks

```yaml
"@abhigyakrishna/tspgen-kotlin-ktor-server": { features: { mocks: true } }
```

`features.mocks` (off by default) generates `MockPetsService`, answering every operation with sample values, and
`PetStoreMockServer.kt`, whose `main()` serves the mocks on port `PORT` (default 8080). Add `io.ktor:ktor-server-cio`;
`features.module` must be on. The classes are open, so you can replace single operations:

```kotlin
class MyPets : MockPetsService() { override suspend fun exists(id: Long) {} }
fun Application.module() = petStoreModule(MyPets())
```

An operation with no possible sample warns `mock-sample` and throws `NotImplementedError`. The mock server accepts every
credential: use it for development only.

### Swagger UI

```yaml
"@abhigyakrishna/tspgen-kotlin-ktor-server":
  openapi-path: openapi.yaml    # a file, read on each request, or an http(s) URL; required
  docs-path: /docs              # default
  openapi-route: /openapi       # default
  features: { swagger-ui: true }
```

`features.swagger-ui` (off by default) generates `PetStoreDocs.kt`. The module adds both routes, without authentication. A
missing file answers 404; a URL is redirected to. The page loads a fixed `swagger-ui-dist` version from jsDelivr, with
integrity hashes. tspgen does not create the OpenAPI document. To place the routes yourself, for example with
`features.module: false`:

```kotlin
routing { route("/api") { petStoreDocs(openApi = "openapi.yaml") } }   // /api/docs and /api/openapi
```

## Client

### Large clients and wire fidelity

The following emitter options apply before language generation:

```yaml
model-collection: reachable
include-services: [Shop]
include-operations: [Shop.Pets.get, Shop.Pets.update]
include-types: [Shop.WebSocketMessage]
```

`model-collection` defaults to `all`. `reachable` emits the transitive types of the
selected operations, including errors, headers, generic arguments, recursive types,
base models and discriminator variants. `include-types` adds extra roots, such as
messages used outside HTTP. Selection lists use exact fully qualified TypeSpec ids;
omitting a list selects everything, while an empty list selects nothing. Unknown ids
are errors and do not replace previous generated output. Service and operation
filters intersect. With `all`, filters select operations but retain declared models.

Two Kotlin model features change generated public types: `optional-presence` is opt-in and
`untagged-unions` is on by default (since 0.3.2; `false` restores `JsonElement`):

```yaml
features:
  optional-presence: true
  untagged-unions: true
```

`optional-presence` maps an optional nullable field (`label?: string | null`) to
`OptionalValue<String?>`. `OptionalValue.Absent` omits the key, while
`OptionalValue.Present(null)` writes an explicit null. This distinction survives
`encodeDefaults = true` and `explicitNulls = false`. With `strict-optionals` (on by
default), all other optional fields use `OptionalValue` too. Model checks apply to present values.

`untagged-unions` generates sealed wrappers with JSON serializers for unions that
would otherwise become `JsonElement`. For example, `Permission.Simple(Level.READ)`
still encodes as `"Read"`, and `Permission.Specific(config)` encodes as the object
it wraps. The decoder checks JSON kinds first and requires exactly one successful
variant. Overlapping shapes fail with `SerializationException` instead of selecting
a variant by declaration order, except enums and literals that share a value: the first
declared one wins. These serializers require JSON; opaque `unknown`
types remain `JsonElement`. Literal `null` now maps to `JsonNull` without widening.

Raw non-JSON HTTP `bytes` bodies map to `ByteArray`; JSON `bytes` retain their
base64 `String` representation. Explicit `@Kotlin.type` scalar mappings take precedence.

### Transport, streaming and limits

Every generated client shares scoped HTTP execution and caches immutable
authentication plans per operation group. Credential providers still run for each
request, so token rotation works. These optimizations apply to normal generation
without configuration and preserve method signatures and typed error dispatch.

Configure optional streaming and response limits on the
`@abhigyakrishna/tspgen-kotlin-ktor-client` target:

```yaml
features:
  streaming: true
max-response-size: 1048576
max-error-size: 65536
```

`streaming` adds a `downloadStream { channel -> ... }` companion to a single raw
binary response's buffered `download(): ByteArray`. A conflicting existing method
name receives a numeric suffix. The callback runs inside Ktor's scoped response
execution: the channel must not escape it. Returning, throwing or cancelling the
callback releases the response. SSE keeps its existing `Flow` API.

Both size limits default to `0` (unlimited). Positive limits bound buffered success
or error bodies by actual bytes, including chunked responses without a length header.
The reader consumes at most the limit plus one byte to detect overflow. Overflow
throws `ApiException` carrying the HTTP status and a fixed message, without the
oversized body. Typed errors and explicit scalar serializers use the same bounded
reader. Text respects the response charset. Explicit streaming successes bypass
the buffer limit; their error responses still use the error limit. Requests are not
retried unless [`features.retry`](#opt-in-client-features) is on.

Run `pnpm benchmark:kotlin 100` for a repeatable 200-operation fixture reporting
generated file counts, source bytes and generation duration for normal generation.
Timings are diagnostic, not an allocation or compiler-memory benchmark.
`e2e/kotlin/client` compiles the generated models and client and tests serialization,
binary transport, limits, token rotation, live streaming and cancellation.

```kotlin
val http = HttpClient(CIO) { petStoreDefaults() }             // JSON content negotiation (PetStoreJson)
val api = PetStoreApiClient(http, "https://api.example.com", PetStoreAuth(bearerAuth = { tokens.current() }))
val pet = api.pets.get(petId = 1)                             // typed errors are thrown as …Exception
```

`<Service>Json` (`PetStoreJson`) ignores response fields the models don't declare (`features.ignore-unknown-keys`,
default true), so a server adding a field doesn't break deployed clients. Derive your own with
`Json(PetStoreJson) { prettyPrint = true }` and pass it to `petStoreDefaults(format)`; bodies, multipart JSON parts
and event payloads all use it. Bodies whose JSON form their Kotlin type does not carry (an `@encode(string)` `int64`
as the whole body or in a `List`/`Map`, see the server) are written as text and read from the body text with an
explicit serializer and that Json, not through content negotiation; so are such typed error bodies, event payloads
and multipart JSON parts. Generated calls set `expectSuccess = false` on their request, so typed error mapping
also works on a client built with `expectSuccess = true`. An error response without a declared body throws
`ApiException(status, message)`; the message is a problem body's `detail` (what the generated server sends), else
the body text. An `application/problem+json` response throws that `ApiException` too, even at a status with a
declared error model: a problem is never decoded as the model. `sse-max-size` (bytes, default 1 MiB) limits event lines and data.


### Server URLs

With a declared `@server`, `PetStoreServers` has a function per server, in declaration order (`url`, `url2`), taking its
variables:

```tsp
@server("https://{region}.example.com/{tier}", "Production", { region: "eu" | "us" = "eu", tier?: string = "free" })
@server("http://localhost:8080", "Local")
```

```kotlin
PetStoreApiClient(http)                                                // the first server
PetStoreApiClient(http, PetStoreServers.url(PetStoreServers.Region.US))
PetStoreApiClient(http, PetStoreServers.url2())
```

`baseUrl` defaults to the first server only if all its variables have defaults. `features.server-url: false` turns this off.

### Opt-in client features

```yaml
"@abhigyakrishna/tspgen-kotlin-ktor-client":
  features: { retry: true, page-links: true, head-as-boolean: true, request-helpers: true }
```

**`retry`** sends failed requests again: statuses 408, 429, 500, 502, 503 and 504, and connection errors. It waits longer
each time and follows `Retry-After`. POST and PATCH need `retryUnsafeMethods = true`; streams are never retried.

```kotlin
PetStoreApiClient(http, retry = RetryPolicy(maxRetries = 5))   // default RetryPolicy(): 3 retries
PetStoreApiClient(http, retry = null)                          // no retries
```

**`page-links`** adds a method per declared `@prevLink`, `@firstLink` and `@lastLink`; null means the page has no such link:

```kotlin
val previous: PetPage? = api.pets.listPrevPage(page)           // also listFirstPage, listLastPage
```

Without an option, `<op>Pages` / `<op>Items` also follow continuation tokens in response headers; their pages are then
result variants (`LogsResult.Ok`).

**`head-as-boolean`** makes HEAD operations without response headers return true for 2xx and false for 404; other statuses
throw:

```kotlin
val found: Boolean = api.pets.exists(id = 1)
```

**`request-helpers`** covers conditional headers, Repeatability headers and merge patches, for plain, streaming, WebSocket and
paged operations:

```kotlin
api.pets.save(RequestConditions(ifMatch = "v1"), id = 1, pet = pet)   // sends If-Match: "v1"
api.pets.create(pet = pet)                                            // Repeatability headers filled in
api.pets.edit(1, "application/merge-patch+json", PetPatch(), nullProperties = setOf("name", "/owner/phone"))
```

- `RequestConditions` takes `ifMatch`, `ifNoneMatch`, `ifModifiedSince` and `ifUnmodifiedSince` (dates only if some operation
  declares them). ETags may be given with or without quotes. A condition the operation does not declare throws
  `IllegalArgumentException`.
- Repeatability values are new per call, or per collection of a `Flow`, unless you pass them. Retries, the resend after a 401
  and SSE reconnects keep them.
- `<op>Pages` / `<op>Items` send conditions with the first page only and new Repeatability values with each page. Page-link
  methods apply conditions to the page they fetch. Links to another origin get none of these headers. A required condition
  header is sent with every page, so these two methods take no `RequestConditions`.
- `nullProperties` names JSON properties sent as null; a nested one is a path such as `/owner/phone`.
- Conditions need string ETags and `Instant` dates, Repeatability IDs strings or UUIDs, and `nullProperties` a JSON object
  body; custom scalars of those types work. Anything else, and a required condition header on a paged operation, warns
  `unsupported-feature`.

### WebSocket client operations

Mark a WebSocket handshake with target metadata. This uses the existing Ktor client
target and generates a scoped session callback in place of the HTTP method:

```tsp
interface Events {
  @TspGen.meta("kotlin:ktor-client", #{ webSocket: true })
  @get @route("/ws/updates")
  updates(@query room?: string): { @statusCode status: 101 };
}
```

Metadata is inherited from namespaces and interfaces; override it with
`webSocket: false` on ordinary HTTP operations. A marked operation must use GET
without a request body, success body or success headers. Invalid declarations
fail generation without replacing previous output. HTTP error declarations do
not describe WebSocket frames; failed upgrades propagate Ktor exceptions.

Add `io.ktor:ktor-client-websockets` using the same Ktor version as the client.
For services with WebSocket operations, `<service>Defaults(format)` installs
Ktor's `WebSockets` plugin with a `KotlinxWebsocketSerializationConverter` using
that same JSON format. Other services acquire no WebSocket references. Use a
WebSocket-capable engine such as CIO, and configure its frame limits, pings and
timeouts through Ktor as needed.

```kotlin
api.events.updates(room = "deployments") { session ->
    session.sendSerialized(loginMessage)
    // Some protocols acknowledge login with plain text before sending JSON.
    val acknowledgement = (session.incoming.receive() as Frame.Text).readText()
    check(acknowledgement == "LOGGED_IN")
    val update = session.receiveDeserialized<Update>()
}
```

Use Ktor's `sendSerialized` / `receiveDeserialized` extensions for typed JSON,
or `incoming` / `outgoing` and `Frame.Text` / `Frame.Binary` for mixed protocols
and terminal I/O. With `model-collection: reachable`, add message models to
`include-types` when no HTTP operation references them.

Handshake paths, query parameters, headers, cookies and `@useAuth` follow normal
client encoding. Structural query names such as `target[params][server]` keep
their brackets literal for nested-query decoders, while values and the rest of
each key are percent-encoded. HTTP(S) base URLs become WS(S); existing WS(S) URLs, explicit
ports and reverse-proxy path prefixes are preserved. Credential providers run
for each connection. Frame-level login messages and acknowledgements belong in
the callback. The session must not escape it: Ktor closes the connection when
the callback returns, throws or is cancelled. Generated code adds no reconnect
loop or retries. HTTP response-size limits do not bound WebSocket frames.

The `e2e/spec/websocket.tsp` fixture compiles the generated API and checks text,
binary and typed JSON messages, query/header/cookie encoding, rotating tokens,
and connection cleanup on return, failure and cancellation against a live CIO
server.


### WebSocket server operations

Use `@TspGen.meta("kotlin", #{ webSocket: true })` to mark both Ktor targets, or scope the metadata to
`kotlin:ktor-server`. The server service receives a collision-safe `session` parameter of type
`DefaultWebSocketServerSession`; send and receive frames inside that suspend call. Both route styles use
Ktor's native `webSocket(path)` for the handshake. The generated module installs `WebSockets` with the
same JSON format as ordinary bodies; add `io.ktor:ktor-server-websockets` at the server's Ktor version.
Without the generated module, install that plugin yourself. A route-scoped plugin decodes and validates
handshake parameters before upgrade; invalid values answer 400. Authentication uses the normal route
wrapper before upgrade.

Frame protocols, WebSocket reconnect policy and long-running-operation polling remain
application-owned; no additional TypeSpec wire contract is inferred for them.

Resources routing delegates operations with JSON-structured or explicitly encoded parameters, shared routes, and paths
typed resources cannot express (see [paths](#paths-and-shared-routes)) to the DSL decoder so they keep the same wire
format. Other operations retain typed `@Resource` routes.
