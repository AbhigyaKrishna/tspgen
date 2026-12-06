# Changelog

All packages (`@tspgen/core`, `@tspgen/kotlin`, `@tspgen/kotlin-ktor-server`, `@tspgen/kotlin-ktor-client`,
`@tspgen/typescript`, `@tspgen/ts-nextjs-client`, `@tspgen/ts-express-server`, `@tspgen/go`, `@tspgen/go-nethttp-client`, `@tspgen/go-nethttp-server`, `@tspgen/go-gin-server`,
`@tspgen/python`, `@tspgen/python-httpx-client`, `@tspgen/python-fastapi-server`, `@tspgen/python-django-server`,
`@tspgen/java`, `@tspgen/java-httpclient`, `@tspgen/java-okhttp-client`, `@tspgen/java-spring-server`, `@tspgen/java-jaxrs-server`,
`@tspgen/rust`, `@tspgen/rust-reqwest-client`, `@tspgen/rust-ureq-client`, `@tspgen/rust-axum-server`, `@tspgen/rust-actix-server`)
are released together with the same version.

## 0.8.0 — 2026-12-07

### Added

- **Rust emitter and targets** (`@tspgen/rust`, `@tspgen/rust-reqwest-client`, `@tspgen/rust-ureq-client`, `@tspgen/rust-axum-server`, `@tspgen/rust-actix-server`):
  - Configurable Rust edition (`edition: "2021" | "2024"`, default `"2021"`), unknown-field handling (`extra: "ignore" | "allow" | "forbid"`), and optional crate integration (`uuid: "string" | "uuid"`, `date-time: "string" | "chrono"`).
  - Full `serde` / `serde_json` model emitter: structs with `extends` flattening, automatic Tarjan SCC `Box<T>` cycle breaking for recursive and mutually recursive models, enums (string, integer, bigint, float, mixed, `features.enum-unknown`), open enums, `@discriminator` hierarchies (including nested discriminators), `@discriminated` and untagged unions, tuples, generic templates (`Page<T>`), `...Record<T>` additional properties, `OptionalValue<T>`, `@encode`, exact unquoted `runtime::BigInt` and `runtime::Decimal` via `RawValue`, constraint `validate()`, `@Rust.*` decorators (`@Rust.name`, `@Rust.derive`, `@Rust.attr`, `@Rust.type`, `@Rust.moduleName`), and zero-dependency `runtime::xml` codecs (rejecting `<!DOCTYPE`/`<!ENTITY`).
  - Clients for async `reqwest` (Tokio/Hyper + `tokio-tungstenite` WebSockets) and blocking `ureq` 3 (zero async runtime) with `@useAuth` + `on_unauthorized` refresh-and-retry, `@list` pagination (`_pages`/`_items`/`_from_link`/page-links), SSE, JSON Lines, raw streams, multipart/file uploads and downloads, RFC 6570 path expansion, `RetryPolicy`, Repeatability/merge-patch helpers, `head-as-boolean`, `@server` URL builders, `api-version`, and OpenTelemetry spans.
  - Servers for Axum 0.8 (`axum::Router` + native WebSockets) and Actix Web 4 (`web::ServiceConfig`) sharing async `<Group>Service` traits and `ApiDispatcher`, with `@sharedRoute` Content-Type/Accept negotiation, `ApiAuthenticator`, `max-body-size`, `version: all`, `features.mocks`, `features.swagger-ui` (with SRI integrity hashes), `features.package-files` (`Cargo.toml` and `README.md`), and OpenTelemetry spans.
  - Full Rust unit test suites, Cargo `e2e/rust` round-trip and matrix parity suites, `@typespec/http-specs` conformance integration, and documentation ([docs/rust.md](docs/rust.md)).

### Changed

- **Compatibility matrix & docs:** Redesigned [docs/compatibility.md](docs/compatibility.md) with compact status badges, legend, and full 6-language / 18-target coverage; added npm badges, per-package npm links in `README.md`, and automatic npm package links in GitHub Release notes.

## 0.7.0 — 2026-12-06

### Changed (breaking)

- **Published to npm under `@tspgen/*`:** Migrated all 20 packages from GitHub Packages (`@abhigyakrishna/tspgen-*`) to public packages on **npmjs.org** under `@tspgen/*` (`@tspgen/core`, `@tspgen/typescript`, `@tspgen/kotlin`, `@tspgen/go`, `@tspgen/python`, `@tspgen/java`, and all framework targets). No `.npmrc` registry override or auth token is required to install. Update `package.json`, `tspconfig.yaml`, and `.tsp` imports from `@abhigyakrishna/tspgen-<pkg>` to `@tspgen/<pkg>`.

### Changed

- **TypeSpec 1.18.0 & wider peer ranges:** Upgraded workspace and CI testing to `@typespec/compiler` and `@typespec/http` `1.18.0` and companion `0.x` libraries to `0.88.0`, widening optional `0.x` peer ranges to `>=0.86.0 <1.0.0`.
- **Package polish & release automation:** Added per-package `README.md`, `description`, `keywords`, `homepage`, and `bugs` across all 20 packages; enabled npm provenance attestations and automated GitHub Releases in CI.
- **Documentation:** Updated README, architecture, and decorator docs (including TCGC and Alloy / `@typespec/emitter-framework` design rationale), and moved Go generator internals to [docs/go-internals.md](docs/go-internals.md).

## 0.6.1 — 2026-12-06

### Fixed

- **Java Swagger UI SRI:** Added Subresource Integrity (`integrity` and `crossorigin="anonymous"`) attributes to Java server Swagger UI CDN assets, matching the other server targets.
- **Code quality & safety:** Broke circular module imports in `ts-nextjs-client`, `kotlin-ktor-client`, and `kotlin-ktor-server`; tightened switch exhaustiveness, immutable array sorting, type narrowing, and unbound method wrappers across all packages.

### Changed

- **Shared core helpers & split partials:** Consolidated route sorting/negotiation (`routes.ts`) and Swagger UI route validation/CDN constants (`swagger.ts`) into `@abhigyakrishna/tspgen-core`, and split large emitter modules and Eta templates (`python/api.eta`, `ts-express/runtime.eta`) into focused partials.
- **Tooling & CI:** Added strict TypeScript 7 type-aware linting (`oxlint` + `oxlint-tsgolint`) and formatting (`oxfmt`), and parallelized CI and release verification workflows.

## 0.6.0 — 2026-12-05

### Added

- **Java emitter and targets** (`@abhigyakrishna/tspgen-java`, `@abhigyakrishna/tspgen-java-httpclient`, `@abhigyakrishna/tspgen-java-okhttp-client`, `@abhigyakrishna/tspgen-java-spring-server`, `@abhigyakrishna/tspgen-java-jaxrs-server`):
  - Configurable Java language target (`java-version: "11" | "17" | "21"`, default `"17"`, using `sealed interface` and `record` on 17/21 and virtual-thread `HttpClient` on 21) and JSON serializer (`serializer: "jackson" | "gson"`, default `"jackson"`).
  - Full model, enum (string/numeric/mixed/arbitrary-precision `BigInteger`), open enum, `@discriminator` hierarchy, `@discriminated` and untagged union, tuple, generic (`Page<T>` with Jackson `TypeReference` / Gson `TypeToken` support), `...Record<T>` additional properties, `extra: "allow"` (`extraProperties`), `OptionalValue<T>`, `@encode`, exact-number `BigInteger`/`BigDecimal`, `java.time`, `UUID`, validation (`ModelCheckException`), lifecycle model projection, `@Java.*` decorators, and zero-dependency JDK SAX/StAX XML codec support (models and root arrays).
  - Clients for JDK `java.net.http.HttpClient` and OkHttp with `@useAuth` + `onUnauthorized` refresh-and-retry, `@list` pagination (`Pages`/`Items`/`FromLink`/page-links), SSE (+ `SseReconnect`), JSON Lines, raw streams, WebSockets, multipart/file uploads and downloads, RFC 6570 path expansion, `RetryPolicy`, `RequestConditions`, Repeatability/merge-patch helpers, `head-as-boolean`, `@server` URL builders, `api-version`, and OpenTelemetry spans.
  - Servers for Spring Web MVC (`@RestController` + `WebSocketConfigurer`) and Jakarta REST / JAX-RS 3.1 (`Resource` + `Application`) sharing `<Group>Service` interfaces and `ApiDispatcher`, with `@sharedRoute` Content-Type/Accept negotiation, `ApiAuthenticator`, `max-body-size`, `version: all`, `features.mocks` (including runnable `<Service>MockServer`), `features.swagger-ui`, `features.package-files` (Gradle), and OpenTelemetry spans.
  - Full Java unit test suite, Gradle `e2e/java` suite (all 17 E2E specs), `@typespec/http-specs` conformance integration (66 specs), and documentation ([docs/java.md](docs/java.md)).

## 0.5.2 — 2026-12-04

Some wire formats and generated names change: see [Upgrading to 0.5.2](docs/upgrading.md#upgrading-to-052).

### Changed (output or wire format)

- Header dates without `@encode` are HTTP dates (RFC 7231), as TypeSpec specifies; they were ISO 8601. Regenerate clients and
  servers together. Go's `date-time: time.Time` header fields become `models.HTTPDate`.
- Several `@server` declarations are listed in declaration order: the first is the default (it was the last).
- Go skips unsupported operations with a warning instead of failing the target.
- Python merge-patch bodies send properties set to `None` as `null`.
- TypeScript client operations clashing with client members are renamed (`constructor_`, `auth_`).
- Lists and records in paths follow RFC 6570 in the Go, Kotlin and Python clients (`a,b`, not `a%2Cb` or JSON).
- Same-named models in different namespaces are qualified where generation used to fail.
- A discriminated Kotlin model that nothing extends is a data class, not an empty sealed interface.
- Express handlers receive the declared content type without parameters; with zod and `date-type: date`, TypeScript multipart
  dates are `Date` objects; Gin routes that would panic at startup are skipped with a warning.
- Same-named interfaces in different namespaces take their namespace as a prefix (Go, Kotlin, TypeScript).

### Added

- XML bodies in every client and server (`@typespec/xml`), operations sharing a verb and path, `@server` variables, paging
  links and continuation tokens in response headers, `bytes` parameters in Go and Python, `@summary` and examples in generated docs, `version: all`.
- Opt-in features: `retry`, `page-links`, `head-as-boolean`, `package-files`, `mocks`, `swagger-ui`, `request-helpers`.
- Kotlin request helpers also cover streams, WebSockets and paged operations.
- `version: all` adds the version to Go, Kotlin and Python package names; clashing version names are an error.
- Label, matrix and mixed path segments on the Go, Python and Kotlin servers.
- `e2e/conformance`: generates and compiles (imports, for Python) Microsoft's conformance specs with every emitter.

### Fixed

- TypeScript and Kotlin no longer send other formats labelled as XML; members of extensible unions work as discriminators;
  `never` properties are left out; operations named `constructor` compile.

## 0.5.1 — 2026-12-03

### Added

- **TypeScript** (`-typescript`, `-ts-nextjs-client`):
  - `@abhigyakrishna/tspgen-typescript/invalid-name` diagnostic rejecting non-identifier or path-traversal `@TS.name` values.
  - `@abhigyakrishna/tspgen-ts-nextjs-client/invalid-error-class` diagnostic rejecting invalid `error-class` identifiers.
- **Kotlin** (`-kotlin-ktor-client`, `-kotlin-ktor-server`):
  - Bounded JSON Lines reading (`readBoundedLine` / `JsonLineTooLongException`, default `maxLineLength` 64 KiB client / 100 KiB server, answering HTTP 413 on the server when exceeded).
- **Python** (`-python-httpx-client`, `-python-fastapi-server`):
  - `max-response-size` option on `-python-httpx-client` (bytes, default `0`: unlimited): buffered response bodies above it raise `ApiError`.
  - `max-body-size` option on `-python-fastapi-server` (bytes, default 1 MiB): non-streamed request bodies above it get HTTP 413.

### Fixed

Security, correctness, and performance fixes from a full audit across all 15 packages, each with regression tests:

- **Core (`@abhigyakrishna/tspgen-core`)**:
  - Reject output paths escaping the output directory (`..`, absolute paths, NUL bytes, manifest overwrites) in `writeOutputs` and `runPipeline`, and clear stale `outputDirs` when all files are removed.
  - Prevent prototype pollution in `mergeMeta` and guard feature lookups with `Object.hasOwn`.
  - Preserve extra properties on anonymous models spreading one named model; collect multi-level `@discriminator` inheritance; collect `paging.itemType` under response visibility (`payloadVisibility`).
  - Fix generic template collection: stop permanently caching failed mutually recursive generic declarations, stop leaking first-instance scalar constraints onto template properties, and include literal arguments in `templateArgsName`.
  - Fix `collectDefault` for union-typed arrays/tuples and empty `fromISO` arguments; guard recursive union defaults against cycles.
  - Handle `{/path}.json` and literal `?query` components in `pathTemplateSegments`, normalize JSON media-type detection, report `file-in-json` and `unsupported-multipart-base` on response bodies, and disambiguate multiple response content-type hints.
  - Make `lineComments` linear-time with CR/LS/PS handling, strip trailing punctuation in `pascal`, report formatter failures via diagnostics, and resolve ESM conditional `exports` in the module loader.
- **Kotlin (`@abhigyakrishna/tspgen-kotlin`, `-kotlin-ktor-client`, `-kotlin-ktor-server`)**:
  - Models: treat `decimal`/`decimal128` as JSON numbers in untagged unions under `precise-numbers`; wrap `java.time`, `BigDecimal`, and `ULong` deserializers to throw `SerializationException`; format `BigDecimalAsStringSerializer` with `toPlainString()`; avoid invalid `TSerializer.nullable` on unconstrained generic `json-class` models; propagate `@file:UseSerializers` for `OptionalValue` and `List` of `java.time` typealiases; deduplicate colliding enum and open-enum constant names; escape nested `/*` and `*/` in KDoc comments; hoist regexes, date formatters, `knownKeys`, and untagged-union literals.
  - Ktor client: guard cross-origin `nextLink` requests with `isSameOrigin` so credentials and `Authorization`/`Cookie` headers are not leaked; reject `.`/`..` path segments; validate `file.contentType` in multipart headers; qualify `this@<Group>Client` references against parameter shadowing; clamp SSE retry delays, guard `MAX_SSE_SIZE` overflow, and sanitize `Last-Event-ID`; sort sealed success variants by specificity, disambiguate shared statuses by `Content-Type`, and preserve declared `problem+json` typed errors (including in scoped streams); install `modelSerializersModule` in `paramJson`; escape `/*`/`*/` in `apiVersion` doc comments; implement `readBoundedLine` over `readLineTo` for Ktor 3 compatibility.
  - Ktor server: check `Content-Type` before parsing JSON bodies; sanitize multipart response `contentType` against CRLF/NUL injection; scope `installAuthCombinations` per service/route-set, evaluate delegates lazily, and replay failed delegates onto the outer context to preserve challenges without accessing Ktor internals; enforce `api-version` on WebSocket handshakes; install `modelSerializersModule` in `paramJson`; route non-exploded query lists via DSL in `resources` style and skip unused `@Resource` classes; reject empty required `{+path}` tailcards; validate `file.contentTypes` and support optional file bodies in `receiveFile`; qualify `Flow` when a model is named `Flow`.
- **TypeScript (`@abhigyakrishna/tspgen-typescript`, `-ts-nextjs-client`, `-ts-express-server`)**:
  - Models: escape import specifiers and reject path-traversal `@TS.name` values; reject huge-exponent integers in `toIntegerText` without OOM/`RangeError` and harden the `stringifyJson` fallback against injection; fix `bigint` bounds (exclusive, fractional, exact, non-numeric) and preserve array bounds on `exactKeys`; avoid stack overflow on recursive unions in `isStructured()` and recursive models in `objectDefaultable()`; deduplicate colliding enum keys and emit valid code for empty enums; escape `*/` and newlines in JSDoc comments and banners.
  - Next.js client: strip credentials and `Authorization`/`Cookie` headers on cross-origin `nextLink` URLs and fix flat-client `resolveAuth` URL handling; escape `pathExpr` literals and server-client env values; account for header and cookie parameters in flat Effect client `optionsIndex` so `AbortSignal` cancels fetches; preserve `Date` and `bigint` values in React Query `keyPart` and `useInfiniteQuery` keys; import union-variant codec schemas in flat clients, encode constrained codec path params and SSE bodies, and support Effect clients with `big-numbers` without `zod`; clamp SSE retry delays and remove WebSocket abort listeners on close.
  - Express server: enforce `maxLineLength` (413) in `jsonLinesBody`, reject empty multipart boundaries and excessive part counts (413), and strip CR/LF/NUL from multipart filenames and SSE events; validate structured JSON parameters, `Date[]` codecs/constraints/unix timestamps, and `@encode(string)` `int64` params with `big-numbers: bigint`; reject `Infinity`/`-Infinity` and invalid UTF-8/charsets on raw streams; fix compound auth (`[ApiKey, Basic] | NoAuth`) and ignore `Object.prototype` properties in `authorize`; enforce `apiVersion` on WebSocket handshakes, fix WebSocket and root optional wildcard route sorting, and allow commas in single-variable WebSocket paths; hoist Effect body/response schemas and fix `close` listener leaks across backpressure drains.
- **Go (`@abhigyakrishna/tspgen-go`, `-go-nethttp-client`, `-go-nethttp-server`, `-go-gin-server`)**:
  - Models & runtime: reject huge decimal exponents, handle case-variant JSON keys, fix wire durations, delimited array defaults, and union `jsonKinds`; reserve parameter runtime helpers and API version constants against identifier clashes; quote `modelsDir` paths with spaces in `go.mod` `replace` directives; escape `/*`/`*/` in comments.
  - net/http client: guard `FromLink` against cross-origin credential leaks, map paging errors, and handle paging edge cases; support custom-only auth schemes in HTTP and WebSocket clients; reject `.`/`..` path segments; handle bare CR in SSE and bound streamed bodies; support multi-variable RFC 6570 path templates.
  - net/http & Gin servers: support `CustomAuth` combined with `NoAuth`; fix grouped `net/http` server compilation with `features.opentelemetry`; fix `ServeMux` cross-length catch-all conflict detection while allowing `{x}` + `{+rest}`; guard nil branches on shared-status responses and handle model response headers; fix Gin OpenTelemetry status and byte counting; bound request bodies and JSON Lines.
- **Python (`@abhigyakrishna/tspgen-python`, `-python-httpx-client`, `-python-fastapi-server`, `-python-django-server`)**:
  - Models & runtime: generate unique names for duplicate namespace interfaces and colliding `Client.__init__` parameters; enforce timezone-aware `utcDateTime`; fix scalar shadowing, recursive unions, wrapper bases, `@encode(string)` integer bounds, and snake_case/camelCase alias clashes; sanitize SSE frames/headers/IDs against CR/LF injection, reject non-ASCII SSE retry values, bound JSON Lines and SSE parser buffers, reject extreme timestamp/duration and deeply nested JSON payloads, strictly validate `Base64UrlBytes`, percent-encode `.`/`..` path segments, and format exact `Decimal` parameters without float rounding.
  - httpx client: strip credentials and `Authorization`/`Cookie` headers on cross-origin `nextLink` URLs, detect repeated paging links/tokens, percent-encode cookie values, clamp SSE retry delays, and handle SSE reconnect failures cleanly.
  - FastAPI & Django servers: decode all FastAPI parameters after authentication (answering 400 on invalid values) and serve `HEAD` routes; route Django operations by positional path shape regardless of parameter names.

## 0.5.0 — 2026-12-02

### Added

- Python: `@abhigyakrishna/tspgen-python` (Pydantic v2 models, operation tables and a shared HTTP runtime) with three
  targets: `-python-httpx-client` (sync and async httpx clients), `-python-fastapi-server` and
  `-python-django-server` (abstract service classes plus routers / URL patterns). They cover the compatibility matrix
  like the other languages: discriminated hierarchies and unions, generics, tuples, exact decimals and big integers,
  wire encodings, defaults, constraints, `enum-unknown` and lifecycle models; path, query, header, cookie and JSON
  parameters, RFC 6570 paths, JSON/text/bytes/file/multipart bodies and responses, replies with headers, typed errors,
  auth (bearer, basic, API keys, custom schemes, refresh on 401), SSE (with opt-in client reconnection), JSON Lines,
  raw streams, pagination, API versions and WebSockets (client and FastAPI). See [Python](docs/python.md).
- Python optional libraries (all off by default): emitter `uuid: uuid` (`@format("uuid")` strings as `uuid.UUID`) and
  `email: email-validator` (`@format("email")` strings as `pydantic.EmailStr`); httpx client `features.http2` and
  `features.opentelemetry` (instrumented default client); FastAPI `features.opentelemetry` (`create_app` instrumented)
  and Django `features.opentelemetry` (server span per view). See [Python optional libraries](docs/python.md#optional-libraries).
- Kotlin optional libraries (off by default): emitter `uuid: java | kotlin` types `@format("uuid")` string scalars as
  `java.util.UUID` (generated canonical-text `UUIDSerializer`) or `kotlin.uuid.Uuid` (kotlinx's serializer; files opt in to
  `ExperimentalUuidApi`) in models, parameters and services, rejecting malformed values (400 on the server). Ktor client and
  server `features.opentelemetry` install `opentelemetry-ktor-3.0` (`KtorClientTelemetry` in `<svc>Defaults(…)`,
  `KtorServerTelemetry` in `<svc>Module(…)`), each with an `openTelemetry` parameter defaulting to `GlobalOpenTelemetry.get()`.
- TypeScript optional libraries (off by default): emitter `features.format-checks` makes zod/Effect schemas check
  `@format("uuid")`/`@format("email")` strings and `url` (models, flat-client validation, Server Actions, Express 400s); types
  stay `string`. Next.js client and Express server `features.opentelemetry` trace with `@opentelemetry/api` only: a CLIENT span
  per request named by its route template with injected trace context, and a SERVER span per Express route continuing it.
- Go: `features.validator` also emits go-playground `email`, `uuid` and `url` tags for `@format("email")` strings,
  `@format("uuid")` strings that stay `string`, and the `url` scalar.
- `e2e/spec/libraries.tsp`: optional-library e2e suites for every language.
- `e2e/python`: pytest suite running the generated clients against both generated servers for the shared contracts.

## 0.4.1 — 2026-12-01

### Breaking

- Next.js client and Express server diagnostics moved from `@abhigyakrishna/tspgen-typescript/*` to their target
  packages: `@abhigyakrishna/tspgen-ts-nextjs-client/` (`duplicate-operation-name`, `flat-client-unsupported`,
  `unknown-error-model`, `flat-client-name-clash`, `effect-client-name-clash`, `flat-react-query-name-clash`,
  `flat-react-query-skipped`, `non-json-body`) and `@abhigyakrishna/tspgen-ts-express-server/express-server-unsupported`.
  Update any `#suppress` directives or diagnostic filters that name them.
- Language authors: core no longer chooses `ApiIR` shapes by language name. A `LanguageModule` declares them with
  `ir` (`IrCapabilities`). Without it, a language gets none of the optional shapes.

### Added

- [Architecture guide](docs/architecture.md) and a test that enforces the core → language → framework layers.
- Core helpers shared by languages and targets: `camel`, `typeName`, `pagingStrategy` (with `PagingStrategy`) and the
  `IrCapabilities` type. The Kotlin and TypeScript packages re-export `camel`/`typeName`. The Go `authKind` now
  builds on core's.

## 0.4.0 — 2026-12-01

### Breaking

- Go HTTP targets: a declared `content-type` header parameter no longer becomes a request field (`HeaderContentType`);
  the body sets `Content-Type` itself.
- Go models: multipart body models (models with `HttpPart` properties) are no longer declared in the models package;
  each operation gets a form struct in the HTTP packages instead.
- Go target authors: `goServerFiles(ir, ctx, "nethttp" | "gin")` is replaced by `planServerFiles(ir, ctx, transport)`
  with a `GoServerTransport`; the net/http and Gin transports, route rules and templates moved into their target
  packages (`serveMuxTransport`, `ginTransport`), and the client options/features (`goClientOptionsSchema`,
  `goClientFeatures`, `GoClientOptions`) into `@abhigyakrishna/tspgen-go-nethttp-client`.

### Added

- Go HTTP targets (net/http client, net/http and Gin servers) now cover the HTTP features of the Kotlin and TypeScript
  targets (see [Go HTTP features](docs/go.md#http-features)):
  - Cookie, array (exploded or delimited) and model/record/union (JSON text) parameters.
  - Several success responses and response headers through `<Op>Response` (`StatusCode`, typed header fields, a body
    field per status).
  - Success responses sharing a status told apart by media type (`Body200JSON`, `Body200OctetStream`).
  - Text, `bytes`, `Http.File` and model- and tuple-form multipart request and response bodies (`File`, `<Op>Form`).
  - Server-sent events (typed `<Op>Event` and untyped `SSEMessage`), JSON Lines and, with the new Go emitter
    `features.raw-streams`, raw streams: iterators on the server, `Stream[T]` on the client. Opt-in client
    reconnection (`SSEReconnect`) with `Last-Event-ID`; servers expose `LastEventID(ctx)`.
  - `@useAuth`: client credential providers (`TokenSource`, `BasicCredentials`), `OnUnauthorized` refresh-and-retry-once
    and `CustomAuth`; server verifiers as `With<Scheme>` options of `NewHandler`/`RegisterRoutes` (which now take
    `opts ...Option`), with 401 challenges.
  - Pagination: `<Op>Pages`, `<Op>Items` and `<Op>FromLink` client iterators for `@list` operations.
  - The `api-version` target option: clients send the version (`APIVersion` override), servers validate it
    (`WithoutAPIVersionValidation`).
  - WebSockets with `@meta("go", #{ webSocket: true })`, using `github.com/coder/websocket` (Go 1.23+).
  - Servers route optional path parameters (one route per combination) and trailing `{+path}` catch-alls.
- Go optional libraries (see [Go](docs/go.md#optional-libraries)): `decimal: shopspring` (`shopspring/decimal`, exact JSON
  numbers), `uuid: google` (`google/uuid` for `@format("uuid")` scalars), `plain-date: civil` (`golang-sql/civil`) and
  `features.opentelemetry` on the net/http client and both servers (`otelhttp`, Go 1.26+). Generated go.mod files require a
  library only when it is used; `CustomScalarIR.format` records `@format`.
- Go models: tuple types, mixed string/numeric enums, `@encode(string)` on numbers and booleans, opt-in
  `features.optional-presence` (`Optional[T]`, Go 1.24+) and `features.lifecycle-models`.

- Go models: nested `@discriminator` hierarchies and discriminated unions of them; `@encode` wire forms (RFC 7231 and
  Unix-timestamp dates, ISO 8601/seconds/milliseconds durations, base64url bytes, delimited arrays) in models and
  parameters through `HTTPDate`, `UnixTime`, `ISODuration`, `DurationSeconds`, `DurationMilliseconds`, `Base64URL` and
  `PipeDelimited[T]`-style runtime types; a `duration: string | time.Duration` option; doc comments with `Deprecated:`
  paragraphs on types, fields, enum constants, union variants, request fields, client and service methods.

### Fixed

- Go models: an anonymous model used as a union variant (`union U { obj: { … } }`) no longer clashes with the
  union's variant constructor (`NewUObj`); the union keeps the constructor and the model is built with `&UObj{}`.
- Go e2e suite: paging (`paging.tsp`) and server-sent events (`pet-feed.tsp`) run against both Go servers.

## 0.3.2 — 2026-12-01

### Breaking

- Kotlin emitter: `precise-numbers`, `numeric-enums`, `open-enums`, `strict-optionals` and `untagged-unions` now
  default to `true`. `integer`/`numeric` become `BigInteger`/`BigDecimal` and decimals are sent as JSON numbers;
  numeric and mixed enums become enum classes; open string unions become value classes; optional model fields become
  `OptionalValue<T>`; untagged unions become sealed wrappers instead of `JsonElement`. Set any of them to `false` for
  the previous output (see [upgrading](docs/upgrading.md)).
- Express server: an operation whose only auth schemes are unsupported was served without any check; it now answers
  401 unless a `CustomAuthVerifier` is supplied.

### Added

- Pagination: `@list` operations (`@pageItems`, `@nextLink`, `@continuationToken`, `@offset`, `@pageIndex`,
  `@pageSize`) are described in `OperationIR.paging`; unsupported shapes warn `unsupported-paging`. The Ktor client
  generates `<op>Pages` / `<op>Items` Flows; the Next.js client `<op>Pages` / `<op>Items` async iterators and
  `<op>FromLink` (grouped and flat), Effect Streams and TanStack `useInfinite…` hooks. A repeated link or token fails
  the iteration. `features.paging` (default on) on both clients. See [pagination](docs/pagination.md).
- SSE reconnection (opt-in): Ktor (`SseReconnect`) and Next.js (`sseReconnect`, also Effect Streams) clients reopen
  dropped streams with `Last-Event-ID`, honour `retry:`, back off exponentially, retry 5xx but not 4xx, stop at terminal
  events and 204, respect cancellation, and reconnect only GET/HEAD unless `allowUnsafeMethods`. `SseMessage` gains
  `retry`. Express SSE handlers get `ctx.lastEventId` and may yield `id`/`retry` (`SseFields`); Ktor server
  `features.sse-resume` adds a `lastEventId` parameter and `Flow<SseEnvelope<T>>` results.
- `api-version` target option (`{ in: header | query, name }`): Ktor and Next.js clients send the selected version of a
  `@versioned` service (runtime override, `null`/`false` sends none); Ktor and Express servers validate it (400;
  `validateApiVersion` switches it off).
- Authentication: client credentials may be static values or per-request (async) providers; `onUnauthorized` refreshes
  after a 401 and resends once (not streamed bodies or WebSockets); schemes without built-in support go through a
  `customAuth` hook instead of being dropped (Ktor and Next.js clients). Express accepts a `CustomAuthVerifier` per
  unsupported scheme, with `WWW-Authenticate` challenges for custom http schemes.
- TypeScript `big-numbers` option (`number` default, `bigint`, `string`): exact `int64`/`uint64`/`integer` (and
  `numeric`/`decimal` as exact text) while the wire stays a JSON number, decoded and encoded losslessly by the zod and
  Effect codecs; exact `@minValue`/`@maxValue` checks. Supported by the Next.js client (grouped, flat, Server Actions,
  React Query with bigint-safe query keys, Effect) and the Express server. In big mode decimals are sent as JSON numbers.

### Changed

- The publish workflow runs the e2e suites before publishing; the unit-test timeout is 120 s.

## 0.3.1 — 2026-11-30

### Added

- `@abhigyakrishna/tspgen-ts-express-server`: an Express 5 server target for the TypeScript emitter. Per group a
  `<Group>Handlers` interface and `<Group><Op>Params` types; per service `create<Service>Router(handlers, options)`
  returning a `Router`, `<Service>Auth` verifiers for `@useAuth` schemes (bearer, basic, API keys; `NoAuth`
  alternatives), and `attach<Service>WebSockets` (`ws`) for WebSocket operations. Every RFC 6570 path operator but
  fragments is routed; parameters are decoded and, with `features.zod`, validated (`features.validate`) together with
  JSON bodies, multipart JSON parts and JSON Lines items. Serves JSON, text, binary, file, multipart (form-data and
  mixed) and JSON Lines / raw stream request bodies; writes JSON, text, bytes, files, multipart, server-sent events
  (typed and untyped), JSON Lines and raw stream responses, result variants with headers (also several sharing a
  status), and thrown `HttpError`s with codec-encoded bodies. `features.validate-responses` checks handler results.
  Validation uses the generated zod or Effect schemas (`schema-library`, default zod when `features.zod` is on).

## 0.3.0 — 2026-11-30

### Added

- TypeScript models: tuple types (`z.tuple` / `Schema.Tuple`), typed additional properties (index signatures,
  zod `.catchall`, Effect rest records), exclusive numeric bounds, constrained scalar array items, and wire-form
  types for RFC 7231 / Unix-timestamp dates, numeric durations, base64url bytes, string-encoded numbers/booleans and
  delimited arrays. `date-type: date` adds `httpDateCodec` and `unixTimestampCodec` alongside `dateTimeCodec`.
- TypeScript `features.defaults` (default false): zod and Effect schemas fill missing properties with their
  declared defaults.
- TypeScript `features.raw-streams`, `features.lifecycle-models` and `features.enum-unknown`: raw HTTP stream chunks
  (bytes or charset-decoded text, both directions), lifecycle payload models, and enums open to unknown values.
- Next.js client WebSockets: `@meta("typescript:ts-nextjs-client", #{ webSocket: true })` operations open a `WebSocket`
  with query parameters, credentials and handshake headers through a configurable `WebSocketFactory`.
- Flat client: header and cookie parameter objects, result unions for several success responses or response headers,
  and scalar text bodies.
- TypeScript JSDoc for enum member, parameter, request body, union variant, hook, Server Action and client
  documentation/deprecation; flat methods get `@param` lines.
- Next.js client: raw binary request/response bodies (`Uint8Array`), file downloads (`Blob`/`File` named by
  `Content-Disposition`), model and tuple multipart responses (form-data and mixed), tuple multipart uploads, JSON
  Lines request/response streams, SSE and JSON Lines result variants with status and headers, structured
  parameters as JSON, delimited array parameters and RFC 7231 / Unix-timestamp date parameters and headers. The
  flat client gains the raw, file, multipart and JSON Lines transports.

### Changed

- TypeScript: a `bytes` response with a non-JSON media type is now a `Uint8Array` (previously decoded as text), and
  streamed responses with headers or several successes are result variants instead of text bodies. Operations
  returning raw bodies get no Server Actions.
- Variants sharing a status code are matched by `Content-Type`; previously the first one always won.
- Scalar text responses (`text/plain`) are read as their declared scalar: an `int32` is now a number (previously its text,
  which also failed zod validation).
- The flat client no longer rejects header/cookie parameters, several success responses, response headers, text bodies
  or optional path parameters (passed positionally, `undefined` to omit).

### Fixed

- TypeScript JSDoc `@default` of exact numbers beyond a JavaScript number shows the exact value.
- Client paths follow the RFC 6570 URI template in every language: an absent optional path parameter expands to
  nothing (TypeScript sent `undefined`; the Ktor and Go clients a null value), and `{/id}`, `{+path}`, `{.ext}` and
  `{;name}` expressions keep their separators and reserved characters (Ktor sent them literally, Go lost the
  separators). Core exposes the template as `OperationIR.uriTemplate` and parses it with `pathTemplateSegments`.
- Ktor server routes optional path parameters as `{name?}` (earlier optional segments as two routes) and a trailing
  `{+path}` as a `{path...}` tailcard; expressions Ktor cannot route now fail with `unsupported-path-expression`
  instead of registering a wrong route. Go servers reject optional and operator path expressions
  (`unsupported-operation`) instead of routing them as plain segments.

## 0.2.4 — 2026-10-26

### Added

- Kotlin `features.raw-streams`: custom HTTP request/response streams as raw byte or text flows, with
  incremental charset codecs, streaming writes, response metadata and cancellation. Existing buffered APIs
  remain the default; declared SSE request streams now fail with an explicit unsupported diagnostic.
- Documented TypeSpec feature compatibility across Kotlin, TypeScript and Go, with implementation and test evidence.
- Kotlin models: typed additional properties, tuple JSON codecs, object-envelope discriminated unions, nested and
  exact numeric defaults, and preserved encoded generic arguments. Opt-in numeric/mixed enums, open string enums,
  arbitrary-precision numbers, strict optional field presence and HTTP lifecycle payload models preserve existing generated APIs by default.
- Kotlin wire codecs for standard date/time, duration, string primitive and delimited-array encodings.
- Ktor transports: JSON Lines request/response flows, typed file/multipart downloads, tuple multipart uploads,
  exact compound server authentication and scoped server WebSocket sessions.
- Ktor SSE/JSON Lines responses retain declared statuses, headers and alternate success variants through
  scoped client callbacks. Streaming uploads validate required and duplicate single parts; positional tuples
  support trailing repeated parts and reject ambiguous layouts.

### Changed

- End-to-end tests share central TypeSpec contracts across languages, with separate Go and Kotlin client/server
  suites and a TypeScript client suite. Remove copied entrypoints and the house-style e2e project.

### Fixed

- Ktor client: encode slashes in path parameter values for HTTP, streaming and WebSocket requests instead of
  treating them as route separators.
- Restore discovery of the real-connection SSE runtime test by giving its coroutine-backed test method a Unit return type.
- Decode structured parameters without losing JSON shapes, preserve encoded scalar arguments in nested generic
  model properties, validate literals and HTTP parameters, and retain inherited scalar and collection constraints.
- Preserve exact numeric and temporal bounds, decimal JSON-number versus explicit string encodings in precise
  mode, and documentation/deprecation on custom-codec members and API declarations. Validate WebSocket
  handshake parameters before upgrading the connection.

## 0.2.3 — 2026-10-25

### Added

- Ktor client: `webSocket: true` operation metadata generates scoped WebSocket methods with normal URL/auth handling
  and typed JSON frame conversion. Sessions close on return, failure or cancellation.
- Core: opt-in reachable-model generation with exact service/operation filters and explicit extra type roots.
- Kotlin: opt-in optional nullable field presence and untagged JSON union wrappers with ambiguity rejection.
- Ktor client: shared HTTP execution and cached authentication plans for all generated clients, opt-in scoped raw
  binary streaming methods, and configurable buffered success/error body limits. Credential providers remain dynamic;
  streaming cleanup follows callback scope.
- A large-client generation benchmark and generated Kotlin wire tests for client features.

### Fixed

- Ktor client: preserve structural brackets in nested query names while encoding values, including array queries.
- Raw non-JSON HTTP bytes now use `ByteArray`; JSON bytes continue to use base64 strings.
- Literal null types retain their wire meaning instead of warning and widening to arbitrary JSON.

## 0.2.2 — 2026-10-15

### Added

- Go emitter and net/http client, net/http server and Gin server targets, each generating an independent Go
  module. Models support generics, enums, unions, additional properties, defaults, validation and optional
  go-playground/validator tags; HTTP targets support typed errors and scalar, enum and scalar-union parameters.
  See the [Go guide](docs/go.md) for configuration and the supported HTTP subset.
- TypeScript: optional Effect 4 schemas (`<Name>EffectSchema`) with `features.effect`, independently of Zod.
  Schemas support recursive and generic models, enums, unions and property constraints.
- Next.js client: optional companion Effect clients for both grouped and flat styles with target
  `features.effect`. Methods return lazy Effects, SSE methods return Streams, and interruption aborts requests.
  Enabling the emitter's Effect schemas also validates successful responses and SSE elements. Both switches
  default to false; generated Effect code requires `effect >=4.0.4 <5`.

### Changed

- **Breaking** — Core: per-instance names of nested template instances (`features.generics: false`, or templates that
  cannot be generic) now include every argument level: `Page<Box<Cat>>` → `PageBoxCat` (was `PageBox`),
  `Page<Pet[]>` → `PageArrayPet`, `Box<Record<string>>` → `BoxRecordString`. This fixes collisions such as
  `Page<Pet[]>` and `Page<Tag[]>` both being named `PageArray`; generated class names and files change accordingly.
- **Breaking** — Core: templates spreading a `Record<T>` of a type parameter (`model Bag<T> { ...Record<T> }`) are
  generated per instance (`Bag<string>` → `BagString`) instead of as one generic model, so each instance keeps its
  additional properties.

## 0.2.1 — 2026-09-28

### Added

- Ktor server: `ServerError` (`status`, safe `detail`, `kind`, `cause`), `ServerErrorKind` and
  `ServerErrorResponder` in `ServerSupport.kt`; `<svc>Errors(responder)` sends every error without a declared body
  (unmapped `ApiException`, 400, 413, 415) through the responder, so an API can answer them in its own error model.
  The default follows `error-body` (problem+json, or status only with `none`).
- Ktor server: `ApplicationCall.serverErrorOf(cause)` classifies the same errors for a hand-written StatusPages;
  `respondProblem()` is public and emitted whatever `error-body` says.
- Ktor server: `features.errors` (default `true`); `false` skips `<Service>Errors.kt` and the module's StatusPages
  install, so no StatusPages dependency is needed.
- Ktor server: `features.explicit-nulls` (default `true`); `false` sets `explicitNulls = false` on `serverJson`.

### Changed

- Kotlin: generated model checks (constraint decorators, `notBlank`) throw `ModelCheckException`, an
  `IllegalArgumentException` emitted in the models package when a model has a check, instead of calling `require`;
  messages are unchanged. The Ktor server reports only it as `FailedCheck`; any other `IllegalArgumentException` from
  decoding a body (a `decimal` that does not parse, …) is `MalformedBody` and its message is not sent.
- Ktor server: with `error-body: none`, `<svc>Errors()` now also registers the `BadRequestException`,
  `PayloadTooLargeException` and `ContentTransformationException` handlers, answering the status with an empty body,
  so a custom responder receives them too. In 0.2.0 `none` left them to Ktor, which answers a `text/plain` body with
  the exception's message (which can name model classes) and debug-logs them.

### Breaking

- Ktor server: because of the above, with `error-body: none` and `features.status-pages: false`, a hand-written
  `install(StatusPages) { exception<BadRequestException> { … } }` (or `PayloadTooLargeException` /
  `ContentTransformationException`) registered *before* your call to `<svc>Errors()` is now replaced by the
  generated handler for the same exception class (Ktor's rule: the later registration wins for the same class) —
  register yours after `<svc>Errors()` instead, or pass it a `responder`.
- Ktor server: `respondProblem` is now `public` (previously `internal`, and only emitted with `error-body: problem`);
  a function of the same name elsewhere in the server package now clashes with it.
- Ktor server template overrides: `ServerError`, `ServerErrorKind`, `ServerErrorResponder` and the now-always-emitted
  `respondProblem` live in `ServerSupport.kt`, so a 0.2.0 override of `ktor-server/support` no longer satisfies the
  new `ktor-server/errors` template, which needs all four — add them to your override. The `problem` context
  variable `ktor-server/support` used to receive (to gate emitting `respondProblem`) is gone; `ktor-server/errors`
  still receives it, to choose its default responder.

## 0.2.0 — 2026-09-28

Generated output changes for existing specs are listed in the README under
[Upgrading from 0.1.x](README.md#upgrading-from-01x), each with how to restore the old behaviour.

### Breaking

- On/off options moved under a `features:` block (per language emitter and per target); the old keys fail with
  `option-moved` naming the new location: `generics`, Kotlin `validation`, TypeScript `zod`, Ktor server
  `module`, `generate-auth` (now `features.auth`), `call-access`, `nest-routes`, Next.js client `react-query`,
  `server-actions`, `validate`.
- New defaults: Kotlin `features.validation: true`; flat Next.js client `features.react-query: true` (needs
  `@tanstack/react-query`, now an optional peer dependency of `@abhigyakrishna/tspgen-ts-nextjs-client`) and
  `features.validate: true`.
- Peer dependency ranges: `@abhigyakrishna/tspgen-ts-nextjs-client` declares `@tanstack/react-query` `>=5.0.0 <6`
  and `react` `>=18` (both optional), and bounds its optional `zod` peer to `>=4.3.0 <5`.
- For every `@meta` key, an operation or interface now inherits from every namespace enclosing it: Kotlin
  previously stopped inheriting at the service namespace, and TypeScript did not inherit namespace `@meta` onto
  operations or interfaces at all; models, enums and unions still only inherit the `features` key from enclosing
  namespaces.
- `unsupported-in-flat-style`, `validate-requires-zod` and `validate-flat-only` are replaced by the
  `unsupported-feature` warning; the combinations they reported are ignored.
- Kotlin `decimal`/`decimal128` map to `java.math.BigDecimal` by default (`decimal: string` restores `String`); the
  wire stays a JSON string.
- Kotlin `JavaTimeSerializers.kt` / `javaTimeSerializersModule` are renamed `ModelSerializers.kt` /
  `modelSerializersModule`; so is their template, `kotlin/model/java-time-serializers` →
  `kotlin/model/model-serializers` (an override under the old name is ignored).
- Kotlin `uint64` maps to `ULong`.
- TypeScript model-level `readonly` meta moved to `@meta("typescript", #{ features: #{ readonly: true } })`.
- `@encode(string)` on `int64`, `uint64`, `integer` and `safeint` is honoured: the value is a JSON string in both
  languages (TypeScript `string`; Kotlin `LongAsStringSerializer` / `ULongAsStringSerializer`), wherever it
  travels — properties, parameters, whole bodies, `List`/`Map` bodies, typed error bodies, event payloads and
  multipart JSON parts (0.1.x ignored it in both languages and sent numbers). Kotlin bodies whose JSON form their
  type does not carry are (de)serialized with an explicit serializer, bypassing content negotiation's Json: the
  server's `receiveJson`/`respondJson` through `serverJson`, the client through the `<svc>Defaults(format)` Json.
  Other encodings warn `unsupported-encoding`.
- TypeScript `decimal` zod schemas check the number format.
- ts-nextjs-client (grouped): `client/actions/server-client.ts` imports `server-only`; alias it in vitest/jest if
  tests call Server Actions (`features.server-only: false` restores 0.1.x behaviour).
- ts-nextjs-client (flat): `error-class` defaults to `<Service>Error` (the first service's name when there are
  several) instead of `ApiError`, which clashed with a spec model named `ApiError` (`error-class: ApiError`
  restores it).
- ts-nextjs-client (flat): methods' trailing parameter is `RequestOptions`; `ClientOptions.headers` is
  `HeadersInput`; `client.ts` exports `RequestOptions`, `RequestDefaults`, `NextFetchOptions`, `HeadersInput`
  and uses `Omit` (generated types with those names now clash); operations with `@meta` `next` now send it.
- **Ktor server JSON**: one `serverJson` in `ServerSupport.kt` (Ktor's `DefaultJson`, `encodeDefaults = false`;
  public, following `visibility`) for bodies, multipart JSON parts and events, generated with or without the module
  (with `features.module: false`, install `json(serverJson)` in your own `ContentNegotiation`). Unset optional
  properties (and optional ones equal to their default) are omitted instead of written as `null`
  (`features.encode-defaults: true` restores them); required properties with a default are always written
  (`@EncodeDefault(EncodeDefault.Mode.ALWAYS)` on the Kotlin models, which the Ktor client's
  `encodeDefaults = false` Json honours too).
- **Ktor server errors**: `<svc>Errors()` moves to `<Service>Errors.kt` (emitted without the module too), rendered
  by the new `ktor-server/errors` template (a 0.1.x `ktor-server/module` override declaring it now duplicates it);
  unmapped `ApiException`, 400, 413 and 415 answer an RFC 9457 `application/problem+json` body where 0.1.x sent
  Ktor's defaults without one (`error-body: none` restores them). The `detail` is the exception's message; a body
  that does not decode gets `Malformed request body` (plus the missing fields and JSON path when known, never model
  class names or the body), one Ktor cannot read (`ContentTransformationException`) a 415 naming only the content
  type.
- **Ktor client JSON**: `<Service>Json` ignores unknown response keys (`features.ignore-unknown-keys: false`
  restores strict decoding); multipart JSON parts use the `<svc>Defaults(format)` Json.
- **Ktor client requests** set `expectSuccess = false`; `ApiException.message` is a problem body's `detail`.
- **Problem responses in the clients**: an `application/problem+json` error response is never decoded as a declared
  error model (0.1.x decoded it as one: the Ktor client threw a decoding exception, the grouped Next.js client
  returned a wrongly-typed error). The Ktor client throws `ApiException(status, detail)`; the grouped Next.js
  client an `HttpError` whose message is the problem's `detail` (else `title`) and `body` the problem; the flat
  client its error class with that message, `body` `undefined` (with `error-model`) and the new `problem` field
  (a model field named `problem` no longer gets its own error-class field).
- **`auth-header-conflict` from the Next.js clients** is core's `@abhigyakrishna/tspgen-core/auth-header-conflict`
  (was `@abhigyakrishna/tspgen-typescript/auth-header-conflict`, now removed; same message), one code for both
  clients; both now report it on the operation, so `#suppress` works. It also warns when an API key sent in the
  query replaces a query parameter of the same name (both clients).

### Added

- **Next.js client features**: `features.server-only` (grouped; `import "server-only"` in the Server Actions'
  server client, default on), `features.hooks` (both styles; `false` keeps only `queries.ts`),
  `features.error-getters` (flat; the error class's status getters), and `query-key-prefix` (both styles; first
  element of every generated query key).
- **Next.js request options**: per-call `RequestOptions` take every `RequestInit` field but method/body/window,
  plus `headers` and `next`, in both styles; `init` in `ClientConfig`/`ClientOptions` sets client-wide defaults;
  flat `headers` may be a (sync or async) function and per-call `headers` are sent; flat operations honour
  `@meta` `next` like grouped ones. Middleware stays a `fetch` wrapper (README recipe).
- `features:` for every emitter and target, `@meta(scope, #{ features: #{ … } })` per declaration for `docs` and
  `generics`, plugin features (`TspGenPlugin.features`), target features (`Target.features`), `it.features` in
  every template, `features` in plugin, language and target contexts.
- Output hygiene: `features.header` and `header-text` (custom, multi-line banner), `features.docs`,
  `features.api-version`, per-template `features.generics`, TypeScript `features.barrel`, Kotlin
  `visibility: internal` (targets included) and `file-annotations`.
- README Options reference generated by `pnpm docs:options` (kept current by a test).
- Diagnostics `option-moved`, `unknown-feature`, `duplicate-feature`, `unsupported-feature`.
- TypeScript `enum-style` (`union-const`, `union`, `enum`, `const-array`; `enumStyle` meta), `declaration: type`,
  `features.readonly` (declaration override) and `date-type: date` (`Date` via zod codecs in models and both
  Next.js client styles).
- Kotlin `features.enum-unknown` (UNKNOWN fallback member; declaration override) and `scalar-style`
  (`typealias`, `value-class`; `scalarStyle` meta).
- Diagnostics `unsupported-encoding` (core), `unsupported-bounds` (TypeScript).
- Ktor server: `features.status-pages`, `features.ignore-unknown-keys`, `features.encode-defaults`, `error-body`,
  `sse-headers`.
- Ktor client: generated `<Service>Auth` credential providers from `@useAuth` (bearer, basic, OAuth2/OpenID Connect
  tokens, API keys in header, query or cookie; `features.auth`), `features.ignore-unknown-keys`,
  `features.encode-defaults`, `sse-max-size`.
- Core: `auth-header-conflict` warning for the Ktor client; client auth helpers (`authKind`, …) shared by both clients.
- Core: `authQueryConflicts` and `operationTarget` helpers; `auth-header-conflict`'s `parameter` message takes a
  `location` (`header` / `query`).

### Fixed

- Kotlin `uint64` values above 2^63−1 no longer overflow (`ULong`, see Breaking).
- Ktor server: buffered multipart models failing their `require` checks answer 400 instead of 500.
- Ktor server: with java.time types, the module's Json keeps Ktor's `DefaultJson` settings instead of a plain
  `Json` with the serializers module.
- An `@error` model whose body is an explicit non-model `@body` (an array, map/`Record`, or scalar, e.g.
  `@body ids: int64[]`) no longer generates an invalid exception/error class name (Kotlin's `List<Long>` produced
  `ListLong>Exception`; TypeScript's `number[]` produced `Number[]Error`). Kotlin now names it after the body's
  shape (`ListOfLongException`, `MapOfLongException`); TypeScript likewise (`ArrayOfNumberError`,
  `RecordOfNumberError`). Named-model error bodies are unaffected.
- The generated Next.js clients (both styles) type-check under `noPropertyAccessFromIndexSignature`
  (`safeInit`, error factory lookup, the Server Actions' `process.env` base URL).

### For plugin and target authors

- `OperationGroupIR.container` (`"interface" | "namespace"`, new): where a group's `id`/`decorators`/`docs` come
  from — `"namespace"` for operations declared directly in a namespace, with no interface.
- `namespaceDecorators?: DecoratorData[]` on named IR types (models, enums, unions; new), outermost first,
  excluding the global namespace; `OperationGroupIR.namespaceDecorators` likewise now covers the group's whole
  enclosing chain (0.1.x started at the service namespace).
- `Target.features` (a `FeatureSet`, merged into `optionsSchema.properties.features`) and `Target.movedOptions`
  (checked before the target's own options are validated) let a target declare its own on/off gates and renamed
  option keys.
- `FileSpec.features` (per-file feature values on top of the producing target's own; `features` is a reserved
  key in `FileSpec.data`, overwritten by the pipeline).
- `LanguageModule.emitter` (package name, for diagnostics and the default header text), `LanguageModule.features`
  and `LanguageModule.movedOptions`.
- `it.features` (resolved feature values) and `it.ctx.headerText` (the resolved banner text, or `undefined`)
  in every template.
- `BuildOptions.generics` accepts a function (`(declaration: Model) => boolean`), not just a boolean.
- `ApiIR.customScalars: CustomScalarIR[]` (new, required): every distinct user-declared scalar referenced
  anywhere in `services`/`types`, one entry per TypeSpec `Scalar` — every `TypeRef.custom` pointing at the same
  scalar is the very same object, so mutating an entry (e.g. deleting its `docs`) is visible through every
  reference. `CustomScalarIR` gains `namespace`, `root` (the std scalar it ultimately extends),
  `encoding?: "string"` (its own nearest `@encode(string)`, independent of a use's), `constraints?`, `docs?` /
  `deprecated?` (now extends `DocInfo`) and `namespaceDecorators?` (for `@meta` feature overrides, e.g. `docs`).
- `TypeRef` of kind `"scalar"` gains `encoding?: "string"`: `@encode(string)` on `int64`, `uint64`, `integer`,
  `safeint`, `decimal`, `decimal128` (property, then the scalar chain).
- `FeatureNodeKind` (new): the declarations a `features.<key>` override with `override: "declaration"` may sit on
  (namespaces, interfaces, operations, models, enums, unions and scalars), resolved by `ResolvedFeatures.at`.
- Kotlin `KotlinIR.javaTime` / `javaTimeModule` are renamed `serializers` / `serializersModule` (generalized past
  java.time to every class `ModelSerializers.kt` generates a serializer for); new `KotlinIR.ulongAsString?: boolean`
  (`@encode(string)` on `uint64` is used).
- Kotlin `KtDecl` gains a `"value-class"` kind (`KtValueClass`: `scalar-style: value-class`, `@JvmInline value
  class` with `init { require }` checks); user scalars with `scalar-style: typealias` reuse the existing
  `"typealias"` kind (`KtTypeAlias`, previously only for numeric enums and union fallbacks).
- Kotlin `KtTypeUse` gains `underlying?`/`wrapper?: "value-class"` (a typealias/value-class scalar's base type and
  how to wrap/unwrap it), `serializer?`/`serialImports?`/`serialText?` (a scalar's `@encode(string)` serializer,
  and its rendering inside `List`/`Map` elements), `needs?` (generated serializers a typealias needs though it
  doesn't name them), `element?` (a `List`'s item type, for parameter codecs), `value?` (a `Map`'s value type) and
  `generic?` (a generic type's base and arguments).
- Kotlin `KtEnum` gains `unknown?`/`serializerName?` (`features.enum-unknown`: the fallback member name and its
  nested serializer object name).
- Kotlin exports from `@abhigyakrishna/tspgen-kotlin`: `paramDecode`, `paramEncode`, `listElement`,
  `codecImports`, `SERIALIZED_CLASSES`, `serializedIn`, `serializerExpr` / `serializerImports` (an explicit
  `KSerializer` expression for a type use whose JSON form needs one, else undefined) and `isJsonContentType`.
- Ktor server `it.exceptionSerializers` in the `ktor-server/errors` template (exception name → serializer of its
  body, when it needs one); `ktorServerHelpers.respond(status, type, value)` renders the respond statement.
- TypeScript `TsTypeUse` gains `codec?: true` (its schema decodes/encodes, e.g. contains `dateTimeCodec`) and
  `date?: true` (a direct `dateUse` result, so a model literally named `Date` cannot cause a false match).
- TypeScript `TsIR` gains `dateType: "string" | "date"` and `codecsFile?: string` (the module declaring
  `dateTimeCodec`, when some type use is a `Date`).
- TypeScript `TsEnum.style: EnumStyle` (`"union-const" | "union" | "enum" | "const-array"`) and
  `TsInterface.declaration: "interface" | "type"`.
- `unsupported-feature`'s `option` message id (as opposed to `default`, for a `features.<key>` gate): for a
  value-choice option that has no effect given another setting, e.g. `date-type: date` without `features.zod`.

## 0.1.4 — 2026-09-27

Generated output changes for existing specs are listed in the README under
[Upgrading from 0.1.3](README.md#upgrading-from-013), each with how to restore the old behaviour.

### Added

- **Validation in zod schemas.** With `zod: true`, `@minLength`/`@maxLength`, `@pattern`, `@minItems`/`@maxItems`
  and `@minValue`/`@maxValue` refine the schemas of model properties, operation parameters and `@body`
  parameters; `@meta("*" | "typescript", #{ notBlank: true })` rejects blank strings. `@pattern` is compiled with
  the `u` flag when valid; an unparsable pattern is skipped with an `invalid-pattern` warning.
- **Flat client `validate` option.** Checks the body, query object and constrained path parameters with zod before
  `fetch` and rejects with `ZodError`; `undefined`-valued keys are ignored and the original value is sent.
- **Multipart and file uploads** (`@multipartBody` with `HttpPart<T>` parts — text, JSON, file, repeated, `bytes`,
  envelope parts — and `Http.File` bodies) in every target:
  - Ktor server: `multipart: buffered | streaming | raw` (+ per-operation `@meta`), `max-upload-size` with 413,
    400 for missing, duplicated or filename-less file parts.
  - Ktor client: `MultiPartFormDataContent` with Ktor-quoted filenames; file bodies as bytes.
  - Next.js clients: `Blob` file fields sent as `FormData`, declared content types honoured.
- **Generated auth from `@useAuth`** (service, interface, namespace or operation level, `NoAuth`, `A | B`,
  `[A, B]`):
  - Ktor server: `authenticate(...)` wrappers, `auth-providers` to map schemes to provider expressions,
    `generate-auth: false` to opt out; unsupported combinations fail closed.
  - Next.js clients: a `<Service>Auth` credential-provider option (bearer, basic, OAuth2/OpenID Connect tokens,
    API keys in header, query or cookie).
- **TanStack Query hooks for the flat client** (`react-query: true`, off by default): `queries.ts` (keys and
  `queryOptions` factories) and `hooks.ts` (provider, `use<Op>Query`, `use<Op>Mutation` taking one vars object).
  Flat methods take an optional trailing `init?: { signal?: AbortSignal }`.
- **`@typespec/versioning` support.** Generates one version of a `@versioned` service (`version` option, latest by
  default) and an `API_VERSION` constant.
- **Server-sent events.** `SSEStream<Events>` / `text/event-stream` responses: typed `@events` unions, Ktor server
  `sse: text-writer | plugin`, `Flow` in the Ktor client, `AsyncIterable` in the Next.js clients.
- Diagnostics for the new features, e.g. `validate-requires-zod`, `unsupported-multipart-tuple`,
  `unsupported-auth-combination`, `unknown-version`, `unsupported-sse-response`.

### Changed

- Optional properties in zod schemas use `.exactOptional()` so they type-check under `exactOptionalPropertyTypes`;
  **zod ≥ 4.3 is required** (optional peer dependency).
- The flat client passes `fetch` a `Headers` object and lets a request's own `content-type` replace a configured one.
- `Http.File` is a built-in file type (`HttpFile` in Kotlin, `Blob` in TypeScript) instead of a generated `File` model.
- `@typespec/versioning`, `@typespec/streams`, `@typespec/events` and `@typespec/sse` are optional peer dependencies,
  loaded only when a spec uses them.

### Fixed

- The grouped Next.js client type-checks under `exactOptionalPropertyTypes` (request init, optional response headers).
- React Query options for void GET/HEAD operations resolve `null` (TanStack Query v5 rejected `undefined`).
- Flat methods with parameters named like reserved words (`class`) now compile.
- Kotlin `validation: true` applies scalar-level constraints to `Scalar | null` properties.

## 0.1.3 — 2026-09-27

### Added

- Template models are emitted once as generics (`Page<T>`); `generics: false` restores one model per instance.
- Kotlin `date-time` option: `java.time` by default, with generated ISO-8601 serializers and Ktor parameter codecs.
- Kotlin `union-variants` option: single-use sealed-union variants are nested inside the union by default.
- Per-target `output-dir` and `models-output-dir`, with a manifest per directory.
- `notBlank` meta for Kotlin string validation.
- CI: build, typecheck, unit and e2e tests on every push and pull request.

### Changed

- Kotlin enum members get `@SerialName` only when the wire value differs.
- `@minLength(1)` validates `isNotEmpty()` instead of `isNotBlank()`.

## 0.1.2 — 2026-09-27

### Added

- Plugins and targets can be written in TypeScript (loaded through Node's type stripping).

## 0.1.1 — 2026-09-27

- MIT license.

## 0.1.0 — 2026-09-27

Initial release.

- Core: TypeSpec IR, template engine, plugin API and pipeline; `@meta` decorator with scoped metadata.
- Kotlin: models, Ktor server and Ktor client targets, house-style options.
- TypeScript: models and the Next.js client (grouped and flat styles), house-style options.
- Published as `@abhigyakrishna/tspgen-*` on GitHub Packages.
