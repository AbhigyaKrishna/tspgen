[← Documentation](README.md) · [Options](options.md) · [Changelog](../CHANGELOG.md)

# Implementation Compatibility Matrix

This matrix describes **tspgen 0.6.1**, audited against implementation and tests on 2026-12-06.
It covers the shipped **Kotlin, TypeScript, Go, Python, and Java** emitters rather than the capabilities of the
TypeSpec compiler or third-party emitters. All packages declare peer ranges for
`@typespec/compiler` and `@typespec/http` **`^1.16.0`**, and optional peer ranges for
`@typespec/events`, `@typespec/sse`, `@typespec/streams`, `@typespec/versioning`, and
`@typespec/xml` **`>=0.86.0 <1.0.0`**; the monorepo and CI test against **`1.18.0`** / **`0.88.0`**
(see [`packages/core/package.json`](../packages/core/package.json)).

**Jump to:**
[Languages & targets](#languages-and-generated-targets) ·
[Models & language features](#models-and-typespec-language-features) ·
[Scalars, serialization & validation](#scalars-serialization-and-validation) ·
[HTTP operations & transports](#http-operations-and-transports) ·
[Metadata, versioning & extensions](#shared-metadata-versioning-and-extension-points)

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
| Python | Yes: Pydantic v2 models, enums and tagged unions | Yes: httpx, sync and async | Yes: FastAPI routers or Django URL patterns with abstract service classes | [Python](python.md) |
| Java | Yes: Java 11/17/21 classes, sealed interfaces, enums, tuples, Jackson 2 or Gson codecs | Yes: JDK `java.net.http.HttpClient` or OkHttp | Yes: Spring Web MVC `@RestController` (+ WebSockets) or Jakarta REST (JAX-RS 3.1) resource & `Application` | [Java](java.md) |
| C#, Rust, Swift, C/C++, Ruby, PHP | No shipped emitter | No | No | [Adding a language](extending.md) |

The [README package list](../README.md) identifies the emitter and target packages.
Kotlin's JVM output is not a Java source emitter, and TypeScript output is not a
separate JavaScript source target. The Go HTTP targets share the same supported
operation subset; choosing Gin does not expand TypeSpec feature coverage. The Python FastAPI and Django servers share
one server kit and operation tables; Django differs only where noted (no WebSockets, sync services). The Java JDK
`HttpClient` and OkHttp clients share one client runtime; the Spring Web MVC and Jakarta REST (JAX-RS 3.1) servers share
one service interface and dispatcher (JAX-RS differs only where noted: no WebSockets).

## Models and TypeSpec language features

| Feature | Kotlin | TypeScript | Go | Python | Java |
|---|---|---|---|---|---|
| Named, anonymous and recursive models | Yes: data classes | Yes: interfaces or `declaration: type`; lazy recursive schemas | Yes: structs and pointer references | Yes: Pydantic v2 models (`_rt.Model`), postponed annotations and `model_rebuild` | Yes: POJO classes with builders, getters/setters and JSON codecs |
| Model `extends`, `is`, spread and intersections | Yes: ordinary inherited properties flattened; discriminated bases become sealed interfaces | Yes: inherited properties flattened; discriminated bases become unions | Yes: ordinary inherited properties flattened; discriminated bases become union wrappers | Yes: subclasses; discriminated bases get an `Any<Base>` tagged-union alias | Yes: subclasses with covariant builders; discriminated bases become sealed interfaces (Java 17/21) or interfaces (Java 11) |
| Arrays and pure `Record<T>` dictionaries | Yes: `List<T>`, `Map<String, T>` | Yes: `T[]`, `Record<string, T>` | Yes: slices, `map[string]T` | Yes: `list[T]`, `dict[str, T]` | Yes: `List<T>`, `Map<String, T>` |
| Declared properties plus additional `Record<T>` properties | Yes: typed additional-properties map and JSON codec; declared-key collisions rejected | Yes: index signature (widened by declared property types); zod `.catchall`, Effect rest record checking undeclared keys | Yes: `AdditionalProperties` map and JSON codecs | Yes: `extra="allow"` with a typed `__pydantic_extra__`, validated and written after the declared properties | Yes: typed `additionalProperties` map and JSON codec (declared-key collisions rejected); `extra: "allow"` retains unknown keys in `extraProperties` |
| Optional properties (`?`) | Yes (default since 0.3.2): `features.strict-optionals` emits `OptionalValue<T>` fields that preserve absence and reject null for non-nullable fields; `false` restores legacy nullable defaults | Yes: optional keys distinct from nullable values; schemas reject present `undefined` | Partial: pointers by default; `optional-fields: values` loses zero-value presence | Yes: `T \| None = None`, omitted from output while unset or None; an explicit null for a non-nullable optional property reads as absent | Yes: nullable reference fields omitted when unset; rejects null for non-nullable properties |
| Nullable types (`T \| null`) | Yes: `T?` | Yes: `T \| null` | Yes: pointer/nullability-aware JSON codecs | Yes: `T \| None` | Yes: nullable reference types with explicit-null JSON encoding |
| Distinguishing absent vs explicit null for optional nullable properties | Opt-in: `features.optional-presence` emits `OptionalValue<T?>` | Yes: absent key vs key containing `null` | Opt-in: `features.optional-presence` emits `Optional[T]` (Go 1.24+ `omitzero`); otherwise optional and nullable values share pointers | Yes: `model_fields_set`; an explicitly set None is written as null, an unset one is omitted | Opt-in: `features.optional-presence` emits `OptionalValue<T>` (`absent()`, `of(v)`, `ofNull()`); models also support `withNull(...)` |
| String / boolean / numeric property literals | Yes: base scalar types with literal checks when validation is enabled | Yes: literal types and schemas | Yes: base scalar types with generated literal validation | Yes: `typing.Literal` (discriminator literals default to their value) | Yes: base scalar types (`String`, `Boolean`, `Long`, `BigInteger`, `Double`) with literal defaults and validation |
| String enums and closed string-literal unions | Yes: enum classes | Yes: configurable enum/union/const output | Yes: named scalar types, constants and codecs | Yes: `str` enums and `Literal` unions | Yes: Java `enum` classes |
| Numeric enums | Yes (default since 0.3.2): `features.numeric-enums` emits closed enums and numeric JSON codecs; `false` restores the legacy alias | Yes: numeric values and schemas | Yes: numeric enums and validation | Yes: `int` / `float` enums | Yes: `Long`, `BigInteger` and `Double` enums preserving JSON numbers |
| Mixed string/numeric enum values | Yes (default since 0.3.2): `features.numeric-enums` preserves string/numeric primitive kinds | Yes: mixed literals and schemas | Yes: string type with member constants; JSON codec preserves string/numeric kinds | Yes: plain `Enum` keeping each value's JSON kind | Yes: `Object`-backed `enum` keeping each value's JSON kind |
| Extensible string unions (`"a" \| string`) | Yes (default since 0.3.2): `features.open-enums` emits string value classes with known constants; `false` restores the legacy alias | Yes: literals plus `(string & {})` | Yes: open enum accepts arbitrary strings | Yes: `Literal["a"] \| str` unions | Yes: `final` value classes with known constants and `of(String)` |
| Untagged / mixed unions | Yes (default since 0.3.2): `features.untagged-unions` emits sealed JSON wrappers; `false` restores `JsonElement` with an `unsupported-union` warning | Yes: native unions and union schemas | Yes: variant structs with JSON codecs | Yes: `typing.Union` aliases (Pydantic smart-mode matching) | Yes: sealed interfaces (17/21) or interfaces (11) with variant wrappers and strict single-match JSON decoding |
| `@discriminator` model hierarchies | Yes: sealed interfaces and derived classes | Yes: discriminated unions | Yes: union wrappers with tagged codecs; nested hierarchies (a derived model with its own `@discriminator`) dispatch level by level and leaves write every enclosing discriminator | Yes: `Any<Base>` aliases with `Discriminator`; nested hierarchies dispatch level by level | Yes: sealed interfaces (17/21) or interfaces (11); nested hierarchies dispatch level by level and leaves write every enclosing discriminator |
| `@discriminated` unions | Yes: model variants with `envelope: "none"` become sealed interfaces; object envelopes retain discriminator and payload names | Yes: envelope and non-envelope unions | Yes: envelope and non-envelope codecs, including variants that are themselves discriminated hierarchies | Yes: one wrapper class per variant (the variant subclass with the discriminator, or a `kind`/`value` envelope) in a tagged union | Yes: envelope and non-envelope sealed interfaces with nested `record` (17/21) or `final class` (11) variant wrappers |
| Template models / generic models | Yes: safe templates remain generic | Yes: generic types and schema factories | Yes: generic structs | Yes: `Generic[T]` models (`Page[Pet]`) | Yes: generic classes (`Page<T>`) with `Page.codec(...)` and Jackson `TypeReference` / Gson `TypeToken` support |
| Complex template models and template unions | Yes: concrete specializations retain inherited, tuple and union shapes; union representation uses the gates above | Partial: concrete instances where generic output is unsafe | Partial: concrete instances where generic output is unsafe | Partial: concrete instances where generic output is unsafe | Partial: concrete specializations where generic output is unsafe |
| Custom scalars extending built-ins | Yes: inline, type alias or value class; `@Kotlin.type` overrides | Yes: underlying type; `@TS.type` overrides | Yes: inline or alias; `type-names` configures names | Yes: underlying type with the scalar's constraints inline | Yes: underlying type with inherited constraints; `@Java.type` overrides |
| `unknown` | Yes: `JsonElement` | Yes: `unknown` | Yes: `any` | Yes: `typing.Any` | Yes: `Object` |
| Tuple value types (`[string, int32]`) | Yes: named classes with fixed-position JSON array codecs | Yes: named tuple aliases with `z.tuple` / `Schema.Tuple` | Yes: named structs with fixed-position JSON array codecs | Yes: named `tuple[...]` aliases (JSON arrays) | Yes: named `record` (17/21) or `final class` (11) with fixed-position JSON array codecs |
| Type aliases (`alias`) | Yes: compiler-resolved type; no separate alias declaration promised | Yes: same | Yes: same | Yes: same | Yes: same |

Implementation: [shared type collection](../packages/core/src/ir/type-collector.ts)
(`TypeCollector.ref`, `collectModel`, `genericRef`) and [generic analysis](../packages/core/src/ir/generics.ts),
[Kotlin declarations](../packages/kotlin/src/transform/declarations.ts)
(`DeclarationBuilder`, [unions](../packages/kotlin/src/transform/unions.ts)), [TypeScript declarations](../packages/typescript/src/transform/declarations.ts),
[Go declarations](../packages/go/src/transform/declarations.ts),
[Go unions](../packages/go/src/transform/unions.ts),
[Python declarations](../packages/python/src/transform/declarations.ts) and
[Java declarations](../packages/java/src/transform/declarations.ts).
Tests: [shared types](../packages/core/test/ir/types.test.ts),
[Kotlin lifecycle payloads](../packages/kotlin/test/lifecycle.test.ts),
[Kotlin model fidelity](../packages/kotlin/test/complete-models.test.ts),
[Kotlin transforms](../packages/kotlin/test/transform.test.ts),
[Kotlin client model fidelity](../packages/kotlin/test/client-models.test.ts),
[TypeScript transforms](../packages/typescript/test/transform.test.ts),
[Go unions](../packages/go/test/unions.test.ts),
[Go additional properties](../packages/go/test/additional.test.ts),
[Go model parity](../packages/go/test/model-parity.test.ts),
[Python models](../packages/python/test/emitter.test.ts),
[Python model e2e](../e2e/python/tests/test_models.py),
[Java models and parity](../packages/java/test/parity.test.ts) and
[Java model e2e](../e2e/java/src/test/java/e2e/FeaturesE2ETest.java).

Kotlin's opt-in untagged-union decoder requires exactly one matching variant;
overlapping shapes fail with `SerializationException`. It is not a replacement for
the discriminator/envelope wire contract of a tagged union. Enums in one union that share
a value are the exception: the first declared one wins.

## Scalars, serialization and validation

| Feature | Kotlin | TypeScript | Go | Python | Java |
|---|---|---|---|---|---|
| Fixed-width signed / unsigned integers | Yes: JVM numeric types, widened unsigned types and `ULong` | Partial: `number` by default (64-bit precision lost); opt-in `big-numbers: bigint \| string` keeps `int64`/`uint64` exact as `bigint` or decimal text (wire stays a JSON number) | Yes: fixed-width Go numeric types | Yes: `int` with range-checked `Int8`…`UInt64` aliases | Yes: `Byte`/`Short`/`Integer`/`Long`, range-checked widened unsigned types and `BigInteger` for `uint64` |
| Unbounded `integer` / `numeric` | Yes (default since 0.3.2): `features.precise-numbers` uses exact `BigInteger` / `BigDecimal` JSON numbers; `false` restores legacy `Long` / `Double` | Opt-in: `big-numbers: bigint` (`integer` as `bigint`, `numeric` as exact text) or `string`; `number` (default) has JavaScript precision limits | Yes: `json.Number` by default; `integer: int64` narrows the range | Yes: exact `int`; `numeric` as `Decimal` (exact JSON numbers through generated clients and servers) | Yes: `BigInteger` / `BigDecimal` as exact JSON numbers (never rounded to float) |
| `decimal` / `decimal128` | Yes (default since 0.3.2): `features.precise-numbers` preserves exact JSON numbers and explicit string encodings with either `decimal` mapping; `false` restores legacy JSON strings | Partial: strings by default (numeric min/max bounds warn `unsupported-bounds`); with `big-numbers` exact text sent as JSON numbers, bounds checked exactly | Yes: `json.Number` (default) or `decimal: shopspring` (`shopspring/decimal`) keep exact JSON numbers; `string` and `float64` options trade wire form or precision | Yes: `Decimal` written as exact JSON numbers by generated clients and servers (`model_dump_json` writes a float unless given `context=EXACT`); long numbers decode without rounding | Yes: `BigDecimal` written and read as exact JSON numbers through `JVal` (both Jackson and Gson) |
| Date/time/duration scalars | Yes: `java.time` by default, configurable `kotlin.time` mapping | Yes: strings (wire form per encoding); `utcDateTime` as `Date` (ISO, RFC 7231 and Unix-timestamp codecs) requires `date-type: date` and `features.zod` | Yes: timestamp strings or `time.Time`; plain date/time as strings or `plain-date: civil`; duration as ISO 8601 strings or `duration: time.Duration` (`ISODuration`) | Yes: `datetime`, `date`, `time`, `timedelta` (ISO 8601) | Yes: `java.time` (`Instant`, `OffsetDateTime`, `LocalDate`, `LocalTime`, `Duration`) |
| JSON `bytes` | Yes: base64 `String` | Yes: base64 `string` | Yes: `[]byte` with JSON base64 encoding | Yes: `bytes` with base64 JSON encoding | Yes: `byte[]` with base64 JSON encoding |
| `@encode(string)` on supported integers and decimals | Yes: explicit serializers preserve encodings in bodies, collections and generic properties | Yes: string representation and schemas | Yes: runtime `String*` types (e.g. `StringInt64`) encode JSON strings in properties, collections and generic properties | Yes: `IntString` / `Decimal` string codecs in properties, collections and generic properties | Yes: explicit string codecs preserve encodings in properties, collections and generic fields |
| Other `@encode` forms | Yes: standard date/time, duration, base64url, string-encoded numbers/booleans and delimited arrays; custom names warn | Yes: RFC 7231/Unix-timestamp dates, numeric durations, base64url, string-encoded numbers/booleans typed as their wire form; delimited arrays are strings in models and joined arrays in parameters; custom names warn | Yes: RFC 7231 and Unix-timestamp dates (`HTTPDate`, `UnixTime` with `time.Time`, else their wire type), ISO 8601/seconds/milliseconds durations, base64url bytes (`Base64URL`), delimited arrays in models (`PipeDelimited[T]`, …) and parameters, string-encoded numbers/booleans; custom names warn | Yes: RFC 7231 and Unix-timestamp dates (`HttpDate`, `UnixTimestamp`), seconds/milliseconds durations, base64url bytes, string-encoded numbers/booleans, delimited arrays in parameters; custom names warn | Yes: RFC 7231 and Unix-timestamp dates, ISO 8601/seconds/milliseconds durations, base64url bytes, string-encoded numbers/booleans, delimited arrays in models and parameters; custom names warn |
| `@encodedName("application/json", …)` | Yes: serial names | Yes: wire-name property keys | Yes: JSON tags | Yes: field aliases (snake_case Python names) | Yes: JSON wire property names |
| Property defaults | Yes: scalar, enum, tuple, collection, nested-model and unambiguous union constructor defaults; opaque type mappings remain application-owned | Opt-in: `features.defaults` fills missing keys in zod/Effect decoding (scalars, enums, collections, models); unions, date codecs and exact numbers stay JSDoc-only | Yes: generated constructors and missing-property initialization; `features.defaults` gate | Yes: scalar, enum, collection, nested-model, union and exact-number defaults (validated, copied per instance) | Yes: scalar, enum, collection, nested-model and discriminator defaults on builders and missing-key decode |
| `@minLength`, `@maxLength`, `@minItems`, `@maxItems`, `@minValue`, `@maxValue`, exclusive numeric bounds, `@pattern` | Opt-in: `features.validation` (default true) checks literals, parameters, models and scalar collection elements | Opt-in: `features.zod` and/or `features.effect` schemas; client validation varies by target | Yes: `features.validation` model checks; server validation default on, client validation opt-in | Yes: `annotated_types` bounds and Python `re` patterns, checked on every decode (servers answer 400/422) | Yes: `features.validation` (default on) generates `validate()` checks throwing `ModelCheckException` (400 on servers) |
| External validation library integration | No separate validator target | Opt-in: Zod or Effect schemas | Opt-in: `features.validator` emits validator/v10 tags; tags cover a subset of generated checks | Yes: Pydantic v2 is the model layer | No separate validator target |
| Optional third-party libraries | Opt-in: `kotlin.time`/kotlinx-datetime mapping; `uuid: java | kotlin` (`java.util.UUID`, `kotlin.uuid.Uuid`); OpenTelemetry (`opentelemetry-ktor-3.0`) on client and server | Opt-in: Zod, Effect, TanStack Query; `features.format-checks` (uuid/email/url checks in zod/Effect schemas); OpenTelemetry (`@opentelemetry/api`) on the Next.js client and Express server | Opt-in: `shopspring/decimal`, `google/uuid` (`@format("uuid")` scalars), `golang-sql/civil`, go-playground validator tags (including `email`/`uuid`/`url` formats), OpenTelemetry (`otelhttp`) on client and servers | Yes: httpx (client), FastAPI or Django (servers), `websockets` (client WebSockets, imported on use); opt-in: stdlib `uuid.UUID` and `pydantic.EmailStr` (`@format("uuid")`/`@format("email")` scalars), HTTP/2 (`h2`), OpenTelemetry on client and servers | Opt-in: Jackson 2 (default) or Gson; OkHttp, Spring Web MVC, Jakarta REST (JAX-RS 3.1); `uuid: java` (`java.util.UUID`); OpenTelemetry (`opentelemetry-api`) on clients and servers |
| Unknown string enum values | Opt-in: `features.enum-unknown` decodes to a sentinel that cannot be encoded | Opt-in: `features.enum-unknown` widens enum types (`(string & {})` / `(number & {})`) and schemas to pass unknown values through (no sentinel; not for `enum-style: enum`) | Opt-in: `features.enum-unknown` sentinel; serialization rejects it | Opt-in: `features.enum-unknown` decodes to pseudo-members named `UNKNOWN` that keep and re-encode the received value | Opt-in: `features.enum-unknown` emits extensible enum classes with `isUnknown()` preserving unknown wire values |

Shared limits: the IR collects the nine constraint decorators listed above, not
every TypeSpec validation decorator. Inherited scalar constraints use the nearest declaration
for each bound or pattern. Kotlin retains exact numeric bounds and logical date/time/duration bounds,
including scalar collection elements; other targets have
their own validation coverage. Validation also depends on the mapped type. Custom opaque type mappings require
application-owned serialization/validation where generated schemas cannot know the
mapped type. See [type mapping](type-mapping.md) for encoding, date codecs and numeric
precision details, and [Go](go.md) for validator tag limits.

Implementation: [constraint collection](../packages/core/src/ir/constraints.ts),
[encoding resolution](../packages/core/src/ir/encodings.ts),
[Kotlin scalar mapping](../packages/kotlin/src/transform/type-map.ts),
[Kotlin validation checks](../packages/kotlin/src/transform/checks.ts),
[TypeScript scalar mapping](../packages/typescript/src/transform/type-map.ts),
[TypeScript property rendering](../packages/typescript/src/transform/declarations.ts),
[Go scalar mapping](../packages/go/src/transform/type-map.ts),
[Go validation](../packages/go/src/validation.ts),
[Python scalar mapping](../packages/python/src/transform/types.ts),
[Python runtime](../packages/python/templates/python/runtime.eta),
[Java scalar mapping](../packages/java/src/transform/types.ts) and
[Java JSON codecs](../packages/java/templates/java/runtime/model-json-shared.eta).
Tests: [Kotlin encoding](../packages/kotlin/test/encoding.test.ts),
[Kotlin model checks](../packages/kotlin/test/model-check.test.ts),
[Kotlin wire encodings](../packages/kotlin/test/wire-encodings.test.ts),
[Kotlin contract runtime tests](../e2e/kotlin/client/src/test/kotlin/ContractsE2ETest.kt),
[TypeScript constraints](../packages/typescript/test/constraints.test.ts),
[TypeScript Effect](../packages/typescript/test/effect.test.ts),
[Go options](../packages/go/test/options.test.ts),
[Go validator tags](../packages/go/test/validator.test.ts),
[Java versions and serializers](../packages/java/test/versions.test.ts) and
[Java extended parity e2e](../e2e/java/src/test/java/e2e/ExtendedParityE2ETest.java).

## HTTP operations and transports

Here **Kotlin** means the Ktor client and server unless qualified; **TS grouped**
and **TS flat** are styles of the Next.js client; **Express** is the Express 5 server target, which
serves what both client styles send (see [Express server](typescript.md#express-server)). Go covers
the net/http client, net/http server and Gin server. Python covers the httpx client and the FastAPI and Django servers.
Java covers the JDK `HttpClient` and OkHttp clients and the Spring Web MVC and Jakarta REST (JAX-RS 3.1) servers.

| TypeSpec / transport feature | Kotlin | TS grouped | TS flat | Express | Go | Python | Java |
|---|---|---|---|---|---|---|---|
| Services, namespaces, interfaces and HTTP operations | Yes | Yes | Yes | Yes: one router per service, handler interface per group | Yes: net/http client, net/http and Gin servers | Yes: httpx sync and async clients; FastAPI router / Django URL patterns per service, an abstract service class per group | Yes: JDK `HttpClient` and OkHttp clients; Spring `@RestController` and JAX-RS Resource/`Application` with `<Group>Service` interfaces |
| URI-template paths (optional path parameters, `{/id}`, `{+path}`, `{.ext}`, `{;name}`) | Yes: client expands every operator; server routes optional (`{id?}`, mid-path segments as two routes) and trailing reserved (`{path...}`, DSL routing) parameters, and reports label/matrix routes `unsupported-path-expression` | Yes: RFC 6570 expansion | Yes: same | Yes: every operator, optional parameters anywhere (Express path strings or RegExp routes); required fragment parameters `unsupported-path-expression` | Yes: client expands every operator; servers route optional whole-segment parameters (`{id}`, `{/id}`, one route per combination) and a trailing `{+path}` catch-all, and report label/matrix/fragment and mid-segment expressions `unsupported-operation` | Yes: client expands every operator; servers route optional whole-segment parameters (one route per combination) and a trailing `{+path}` catch-all, and report label/matrix/fragment and mid-segment optional expressions `unsupported-server-route` | Yes: client expands every operator; servers route optional parameters and trailing `{+path}` via shared `ApiDispatcher`; fragment routes report `unsupported-server-route` |
| Scalar path / query parameters | Yes | Yes | Yes | Yes, also enums and scalar unions; 400 when a value does not decode | Yes, also enums and text-compatible scalar unions; 400 when a value does not decode | Yes, also enums and text-compatible scalar unions; 400 (Django) / 422 (FastAPI) when a value does not decode | Yes, also enums and text-compatible scalar unions; 400 when a value does not decode |
| Header / cookie parameters | Yes | Yes: RFC 7231/Unix dates and delimited arrays in their wire form | Yes: `headers` / `cookies` objects after the query object | Yes: RFC 7231/Unix dates and delimited arrays decoded from their wire form | Yes: scalar, enum and list headers and cookies | Yes: scalar, enum, date (incl. RFC 7231) and delimited list headers and cookies | Yes: scalar, enum, date (incl. RFC 7231) and delimited list headers and cookies |
| Array / model parameters | Yes: structured JSON parameter codecs, arrays and query serialization | Yes: structured (record/model/tuple) parameters as JSON text, delimited and exploded arrays | Yes: same encodings in query, header and cookie objects | Yes: exploded and delimited arrays; structured (record/model/tuple) parameters parsed from JSON text | Yes: exploded and delimited arrays; model, record and non-text union parameters as JSON text | Yes: exploded and delimited arrays; model, record and tagged-union parameters as JSON text | Yes: exploded and delimited arrays; model, record and union parameters as JSON text |
| JSON request and response bodies | Yes | Yes | Yes | Yes: validated with zod or Effect schemas (`features.validate`, optional `validate-responses`) | Yes | Yes: decoded by the generated codecs (exact numbers) and validated | Yes: decoded by generated Jackson or Gson codecs (exact numbers) and validated |
| Bodyless success (`void`, e.g. 204) | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Several success responses / response headers | Yes: generated result types | Yes: generated result types; same-status variants picked by `Content-Type` | Yes: same result types | Yes: handlers return `{ status, body, headers }` variants; same-status variants told apart by the returned body | Yes: `<Op>Response` with `StatusCode`, typed header fields and a body field per status; same-status variants get a field per media type (`Body200JSON`, `Body200OctetStream`), read by `Content-Type` and written from the field the service sets | Yes: clients return `Reply` (status, headers, body); services return a value for the default status or a `Reply`; same-status variants are told apart by `Content-Type` | Yes: clients and services use `Reply<T>` (status, headers, body); same-status variants dispatched by `Content-Type` |
| Declared `@error` responses | Yes: typed results/exceptions | Yes: typed error classes, configurable | Partial: single configured error class, optional `error-model` | Yes: thrown generated error classes or any `HttpError`, bodies encoded with their codecs | Yes: raw or typed HTTP errors; fixed/range/default error statuses | Yes: `ApiError` with the decoded error model; services raise `ApiError` (status inferred from the body type); fixed/range/default statuses | Yes: `ApiException` with decoded error model; fixed/range/default statuses |
| Non-JSON text bodies | Yes | Yes: scalar text bodies sent as text, read as the declared scalar | Yes: same | Yes | Yes: scalar text bodies through the parameter text codecs | Yes: scalar text bodies through the parameter text codecs | Yes: scalar text bodies through the parameter text codecs |
| Raw binary `bytes` bodies | Yes: `ByteArray`; client has opt-in scoped streaming download | Yes: sends `Uint8Array \| ArrayBuffer \| Blob`, reads `Uint8Array` | Yes: same | Yes: `Uint8Array` request and response bodies | Yes: `[]byte` request and response bodies | Yes: `bytes` request and response bodies | Yes: `byte[]` request and response bodies |
| `Http.File` request bodies / model-form `@multipartBody` uploads | Yes: configurable server buffering/streaming | Yes: `Blob` / `FormData` | Yes: `Blob` / `FormData` | Yes: buffered (`bodyLimit`); files as `File`/`Blob`, JSON parts validated, `form-data` and `mixed` | Yes: `File` (name, content type, contents) and per-operation form structs (file, text and JSON parts, repeated parts); buffered within `max-body-size` | Yes: `File` (contents, file name, content type) and form dataclasses (file, text and JSON parts, repeated parts); buffered | Yes: `ApiFile` and per-operation form classes (file, text, JSON and repeated parts); buffered within `max-body-size` |
| `Http.File` / multipart responses | Yes: buffered files and typed model/tuple multipart responses | Yes: `Blob`/`File` downloads; model and tuple multipart responses (form-data and mixed) | Yes: same | Yes: files with `Content-Disposition` names; model and tuple multipart (form-data and mixed) | Yes: `File` downloads and form structs (model and tuple form), written and read as `multipart/form-data` or `multipart/mixed` | Yes: `File` downloads (`Content-Disposition` names) and form dataclasses as `multipart/form-data` or `multipart/mixed` | Yes: `ApiFile` downloads (`Content-Disposition` names) and form classes as `multipart/form-data` or `multipart/mixed` |
| Tuple-form `@multipartBody` | Yes: named and positional tuple parts | Yes: `item1`, `item2`, … object; named or positional parts | Yes: same | Yes: same `item1`, `item2`, … object; named or positional parts | Yes: form structs with `Item1`, `Item2`, … fields; unnamed parts travel as `part1`, `part2`, … (matched by name, not position) | Yes: form dataclasses with `item1`, `item2`, … fields; unnamed parts travel as `part1`, `part2`, … | Yes: form classes with `item1`, `item2`, … fields; unnamed parts travel as `part1`, `part2`, … |
| `@useAuth` | Yes: per-request credential providers, `onUnauthorized` refresh-and-retry-once, `customAuth` for unsupported schemes; server maps any scheme to an installed provider via `auth-providers` | Yes: static or async per-request credentials, `onUnauthorized` refresh-and-retry-once (not streamed bodies or WebSockets), `customAuth` for unsupported schemes | Yes: same | Yes: bearer (also OAuth2/OpenID Connect tokens), basic and API key verifiers plus `CustomAuthVerifier`s for other schemes, OR-of-AND alternatives and 401 challenges; without a verifier, alternatives needing an unsupported scheme fail closed (401) | Yes: client credential providers (bearer, basic, API keys in header/query/cookie), `OnUnauthorized` refresh-and-retry-once, `CustomAuth` hook; servers verify each scheme through `With<Scheme>` options with 401 challenges | Yes: client credentials (bearer, basic, API keys in header/query/cookie; values or callables), `on_unauthorized` refresh-and-retry-once, `custom_auth` hook for other schemes; servers verify OR-of-AND alternatives through one `Authenticator` (sync, or async on FastAPI) with 401 challenges | Yes: client credential suppliers (bearer, basic, API keys in header/query/cookie), `onUnauthorized` refresh-and-retry-once, `customAuth` hook; servers verify OR-of-AND alternatives via `ApiAuthenticator` with 401 challenges |
| Typed SSE (`SSEStream<@events union>`) and untyped `text/event-stream` | Yes: `Flow`; opt-in client reconnection (`SseReconnect`) with `Last-Event-ID` and `retry:`; server `features.sse-resume` exposes `lastEventId` and per-event `id`/`retry` | Yes: `AsyncIterable`; opt-in `sseReconnect` with `Last-Event-ID` and `retry:` | Yes: same | Yes: handlers return `AsyncIterable` / `Iterable` events, typed by event name, terminal events; `ctx.lastEventId` and `id`/`retry` fields (`SseFields`) | Yes: client `*Stream[<Op>Event]` / `*Stream[SSEMessage]` with opt-in reconnection (`SSEReconnect`); servers write `func(yield …)` iterators and expose `LastEventID(ctx)` | Yes: client `Stream` / `AsyncStream` of `SseEvent` (payload decoded by event name, terminal events end it); services return iterables (async on FastAPI) and read `ctx.last_event_id`; `id`/`retry` fields; opt-in client reconnection (`SseReconnect`) with `Last-Event-ID` and `retry:` | Yes: client `ApiStream<SseEvent<...>>` with opt-in `SseReconnect` (`Last-Event-ID` and `retry:`); servers return `Iterable<SseEvent<...>>` and read `ctx.lastEventId()` |
| JSON Lines (`JsonlStream<T>`, `application/jsonl` / `application/x-ndjson`) | Yes: request/response `Flow<T>` | Yes: request/response `AsyncIterable<T>`; streams with headers or other successes are result variants | Yes: same | Yes: request/response `AsyncIterable<T>`, items validated | Yes: client `*Stream[T]` responses and iterator request bodies; servers read request items lazily and write iterator responses | Yes: client streams and iterable request bodies; servers read request items lazily (async iterators on FastAPI) and write iterable responses | Yes: client `ApiStream<T>` responses and `Iterable<T>` request bodies; servers read request streams lazily and write `Iterable<T>` responses |
| Custom/raw HTTP streams (`HttpStream`, wire body `bytes` / `string`) | Opt-in: `features.raw-streams` generates request/response `Flow<ByteArray>` / `Flow<String>` chunks; application owns record framing | Opt-in: `features.raw-streams` (TypeScript emitter) yields `AsyncIterable<Uint8Array>` / `AsyncIterable<string>` (response/declared charset, UTF-16 BOM) and streams iterable or `ReadableStream` request chunks | Opt-in: same | Opt-in: `features.raw-streams` reads `AsyncIterable<Uint8Array>` / `AsyncIterable<string>` (request charset) and writes iterables or `ReadableStream`s | Opt-in: `features.raw-streams` uses `io.Reader` request bodies and `io.ReadCloser` (client) / `io.Reader` (server) responses, flushed as they are written | Opt-in: `features.raw-streams` streams `bytes` / `str` chunks both ways | Opt-in: `features.raw-streams` streams `byte[]` / `String` chunks via `ApiStream` / `Iterable` both ways |
| Additional framed protocols (e.g. JSON text sequences) | No built-in codec; Kotlin raw streams can carry their wire bytes/text | No built-in codec; raw streams can carry their wire bytes/text | Same | Same | No | No | No built-in codec; raw streams carry wire bytes/text |
| SSE-encoded request streams | No: `unsupported-request-stream` error | No | No | No | No | No | No |
| WebSockets | Opt-in: Ktor client/server `webSocket` metadata and scoped sessions; frame protocols are application-owned | Opt-in: `@meta("typescript:ts-nextjs-client", #{ webSocket: true })` methods open a `WebSocket` (URL, query, credentials, handshake headers via a configurable factory; browsers cannot send headers) | Opt-in: same | Opt-in: `@meta("typescript:ts-express-server", #{ webSocket: true })` (or the client key) serves `ws` handlers through `attach<Service>WebSockets` | Opt-in: `@meta("go", #{ webSocket: true })` methods dial or accept a `github.com/coder/websocket` connection after parameters and auth; `WithWebSocketOptions` configures the server handshake | Opt-in: `@meta("python", #{ webSocket: true })` client methods open a `websockets` connection (sync or async) after parameters and auth; FastAPI serves them (`fastapi.WebSocket`); Django reports `unsupported-server-route` (needs Channels) | Opt-in: `@meta("java", #{ webSocket: true })` opens JDK `WebSocket` / OkHttp `WebSocket` on clients; Spring serves via `WebSocketConfigurer`; JAX-RS reports `unsupported-server-route` |
| Automatic pagination (`@list`) | Yes: client `<op>Pages` / `<op>Items` Flows (next link, continuation token, offset, page index; body-located values); `features.paging` | Yes: `<op>Pages` / `<op>Items` async iterators, `<op>FromLink`, Effect Streams, `useInfinite…` hooks; `features.paging` | Yes: same | Not needed: paging operations are served as ordinary operations | Yes: client `<Op>Pages` / `<Op>Items` iterators and `<Op>FromLink` (next link, continuation token, offset, page index) | Yes: client `<op>_pages` / `<op>_items` iterators (sync and async; next link, continuation token, offset, page index) | Yes: client `<op>Pages` / `<op>Items` iterables and `<op>FromLink` (next link, continuation token, offset, page index) |
| API version on the wire (`api-version` option) | Yes: client sends the version (header or query, `apiVersion` constructor override); server validates it (400; `validateApiVersion = false`) | Yes: sent by grouped, flat and Effect clients (`apiVersion` config override) | Yes: same | Yes: validated (400; `validateApiVersion: false`) | Yes: client sends the version (`APIVersion` override); servers validate it (400; `WithoutAPIVersionValidation`) | Yes: client sends the version (`api_version` override, `None` to omit); servers validate it (`validate_api_version=False` to skip) | Yes: client sends the version (`apiVersion` override); servers validate it (400; `validateApiVersion(false)` to skip) |
| XML bodies (`application/xml`, `text/xml`, `+xml`) | Yes: SAX, available on the JVM and Android (tested on the JVM only) | Yes: generated parser | Yes: same | Yes | Yes: `encoding/xml` | Yes: `xml.etree` | Yes: zero-dependency JDK SAX/StAX `XmlCodec` (models and root arrays; DTDs disabled) |
| Operations sharing a verb and path | Yes: routed by `Content-Type` (415), then `Accept` (406) | Yes | Yes | Yes: routed by `Content-Type` (415), then `Accept` (406) | Yes: same | Yes: same | Yes: same |
| Automatic retries | Opt-in: client `features.retry` | Opt-in: same | Opt-in: same | Not applicable | Opt-in: same | Opt-in: same | Opt-in: same (`RetryPolicy`) |
| `@server` URL and variables | Yes: client default and generated URL builder; explicit URL wins | Yes: same | Yes: same | Not applicable | Yes: same | Yes: client default and keyword arguments | Yes: client default and `<Service>Servers` URL builder |
| Previous / first / last page helpers | Opt-in: client `features.page-links` | Opt-in: same | Opt-in: same | Not applicable | Opt-in: same | Opt-in: same | Opt-in: same |
| HEAD operations as a boolean | Opt-in: client `features.head-as-boolean` | Opt-in: same | Opt-in: same | Not applicable | Opt-in: same | Opt-in: same | Opt-in: same |
| Package files | Opt-in: `features.package-files` (Gradle) | Opt-in: `package.json` | Opt-in: same | Opt-in: same | Opt-in: README (`go.mod` is always written) | Opt-in: `pyproject.toml` | Opt-in: Gradle `build.gradle.kts`, `settings.gradle.kts` and `README.md` |
| Mock service and runnable server | Opt-in: server `features.mocks` | Not applicable | Not applicable | Opt-in: same | Opt-in: same | Opt-in: same | Opt-in: same (`Mock<Group>Service` + runnable `<Service>MockServer`) |
| Swagger UI page | Opt-in: server `features.swagger-ui` with `openapi-path` | Not applicable | Not applicable | Opt-in: same | Opt-in: same | Opt-in: same | Opt-in: same |
| Conditional, Repeatability and merge-patch helpers | Opt-in: client `features.request-helpers` | Opt-in: same | Opt-in: same | Not applicable | Opt-in: same | Opt-in: same | Opt-in: same |
| Long-running-operation polling | No generated helper | No generated helper | No generated helper | No generated helper | No generated helper | No generated helper | No generated helper |

Qualifications:

- Go's operation planning (`goOperations`) rejects, with `unsupported-operation`, nullable, `unknown`
  and file parameters, success responses sharing a status without distinct body media types, streamed
  responses next to other success responses, and streamed error responses. Server paths require
  whole-segment placeholders (or a trailing `{+path}`) and unambiguous router patterns. Go streams are
  iterators (`func(yield func(T, error) bool)`) on the server and `Stream[T]` values on the client; WebSockets
  use `github.com/coder/websocket` and raise the module's Go version to at least 1.23.
- Python operation planning rejects, with `unsupported-operation` (a warning; the operation is skipped), file
  and `unknown` parameters and streamed error responses. Python services are async on FastAPI (sync callables work too)
  and sync on Django; FastAPI passes streamed request bodies as async iterators, Django as iterators. A service raising
  `ApiError` before the first element of a streamed result still gets an error response (streams are primed). FastAPI
  decodes request bodies with the generated codecs, so they are documented in OpenAPI by responses only. Django reads a
  chunked (unsized) streamed request body only when the WSGI server terminates its input (`wsgi.input_terminated`).
  Path parameters containing `/` are not routed by either server (both route on the decoded path).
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
- Pagination helpers follow `@list` operations; links and continuation tokens are read from the response
  body or a response header. Shapes a client cannot follow warn `unsupported-paging` and keep only the plain method.
  See [pagination](pagination.md). Long-running-operation polling is not generated.
- XML parsers reject DTDs and entity declarations. A body offering both JSON and XML uses JSON. XML shapes a language
  cannot represent are reported (`unsupported-xml` or `unsupported-operation`).
- Header dates without `@encode` are HTTP dates (RFC 7231). Go reports unsupported operations as warnings and skips them.
- Generated mocks accept every credential; use them for development only.

Implementation: [shared HTTP IR](../packages/core/src/ir/services.ts),
[shared route ordering and grouping](../packages/core/src/routes.ts),
[shared Swagger UI metadata](../packages/core/src/swagger.ts),
[Ktor client planning](../packages/kotlin-ktor-client/src/plan.ts),
[Ktor server planning](../packages/kotlin-ktor-server/src/plan.ts),
[Kotlin WebSocket validation](../packages/kotlin/src/transform/operations.ts),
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
[Gin server](../packages/go-gin-server/test/emitter.test.ts),
[Python operations](../packages/python/src/transform/operations.ts),
[Python HTTP runtime](../packages/python/templates/python/api.eta),
[FastAPI routes](../packages/python-fastapi-server/templates/fastapi/routes.eta),
[Django views](../packages/python-django-server/templates/django/views.eta),
[httpx client](../packages/python-httpx-client/templates/httpx/transport.eta),
[Python packages](../packages/python-fastapi-server/test/server.test.ts),
[Python client/server e2e](../e2e/python/tests),
[Java operations](../packages/java/src/transform/operations.ts),
[Java dispatcher](../packages/java/templates/java/server/dispatcher.eta),
[Java JDK HttpClient](../packages/java-httpclient/test/client.test.ts),
[Java OkHttp client](../packages/java-okhttp-client/test/client.test.ts),
[Java Spring server](../packages/java-spring-server/test/server.test.ts),
[Java JAX-RS server](../packages/java-jaxrs-server/test/server.test.ts) and
[Java client/server e2e](../e2e/java/src/test/java/e2e).

## Shared metadata, versioning and extension points

| Feature | Kotlin | TypeScript | Go | Python | Java |
|---|---|---|---|---|---|
| `@versioned`, version selection and dependency mutation | Yes: one version per emit, or every version with `version: all` | Yes: one version per emit, or every version with `version: all` | Yes: one version per emit, or every version with `version: all` | Yes: one version per emit, or every version with `version: all` | Yes: one version per emit, or every version with `version: all` |
| Generated API version constant | Yes: `features.api-version` | Yes: `features.api-version` | Yes: `features.api-version` | Yes: `features.api-version` | Yes: `features.api-version` |
| `@doc` / deprecation metadata | Yes: KDoc and `@Deprecated` on declarations, properties, enum/union wrapper members, clients and services; parameter metadata becomes `@param` KDoc; shared sealed-variant metadata is documented on the union | Yes: JSDoc and `@deprecated` on declarations, properties, enum members, parameters, operations, hooks, actions and clients; union variant metadata listed on the union; flat methods get `@param` lines | Yes: doc comments on types, fields, enum members, union variants, request fields, client methods and service methods; `#deprecated` adds a `Deprecated:` paragraph (reported by gopls/staticcheck) | Yes: docstrings on classes, enums, services, client and service methods; field `description` / `deprecated`; `.. deprecated::` notes | Yes: Javadoc and `@Deprecated` on classes, interfaces, enums, members, services, clients and methods |
| `@friendlyName` and configured naming | Yes | Yes | Yes | Yes | Yes |
| TCGC (`@azure-tools/typespec-client-generator-core`, e.g. `@clientName`) | No: deliberately ignored in favor of `@Kotlin.*` / `@meta`; preserved on `ApiIR` for plugins | No: deliberately ignored in favor of `@TS.*` / `@meta`; preserved on `ApiIR` for plugins | No: deliberately ignored in favor of `@meta`; preserved on `ApiIR` for plugins | No: deliberately ignored in favor of `@meta`; preserved on `ApiIR` for plugins | No: deliberately ignored in favor of `@Java.*` / `@meta`; preserved on `ApiIR` for plugins |
| Arbitrary custom decorator semantics | No automatic behavior; captured for plugins/templates | Same | Same | Same | Same |
| Visibility/lifecycle-specific model projections | Opt-in: `features.lifecycle-models` creates HTTP lifecycle payload projections | Opt-in: same feature on the TypeScript emitter (`UserCreate`, `UserUpdate`, …) | Opt-in: same feature on the Go emitter; HTTP targets use the projections | Opt-in: same feature on the Python emitter | Opt-in: same feature on the Java emitter |
| `model-collection: reachable`, `include-services`, `include-operations`, `include-types` | Opt-in: shared selection before language transforms | Same | Same | Same | Same |
| `@meta`, plugins and layered template overrides | Yes: language/target-specific supported keys | Yes: language/target-specific supported keys | Yes: language/target-specific supported keys | Yes: language/target-specific supported keys | Yes: language/target-specific supported keys |

Versioning applies the selected version's additions/removals, renames, optionality
and type changes before targets run. Set the `api-version` target option to send (clients) or
validate (servers) the selected version as a header or query parameter; without it nothing is sent. Generate every version with `version: all`. Shared types
needed at incompatible versions warn `version-conflict`; see [versioning](versioning.md).

Enable Kotlin `features.lifecycle-models` to generate distinct read/create/update payloads
using HTTP lifecycle visibility, including recursive and collection references. PATCH fields
follow the HTTP library default: explicitly declare optional properties (implicit PATCH optionality
is disabled by default in TypeSpec 1.16+). TypeScript, Go, Python and Java accept the same feature on their emitters. Custom decorators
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
TypeScript, Go, Python and Java; see the [development prerequisites](../README.md#development).
Runtime evidence is linked to the generated-code fixtures above; the matrix does not
claim exhaustive TypeSpec conformance. No dedicated Markdown formatter or linter is configured in the root
[package scripts](../package.json).
