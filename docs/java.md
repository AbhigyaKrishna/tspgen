[← Documentation](README.md) · [Options](options.md#abhigyakrishnatspgen-java) · [Compatibility](compatibility.md) · [Decorators](decorators.md)

# Java (JDK `HttpClient`, OkHttp, Spring & JAX-RS)

The Java emitter generates typed models, enums, unions, tuples, zero-dependency XML codecs, and the shared HTTP runtime (`<package>.runtime`). Targets add a JDK `java.net.http.HttpClient` client, an [OkHttp](https://square.github.io/okhttp/) client, a [Spring Web MVC](https://spring.io/projects/spring-framework) server, and a [Jakarta REST (JAX-RS 3.1)](https://jakarta.ee/specifications/restful-ws/) server.

Both the **target Java language level** (`java-version: "11" | "17" | "21"`, default `"17"`) and the **JSON serializer** (`serializer: "jackson" | "gson"`, default `"jackson"`) are configurable emitter options.

```mermaid
flowchart LR
  SPEC["main.tsp"] --> EM["tspgen-java (Java 11 / 17 / 21 · Jackson 2 / Gson)"]
  EM --> MOD["Models + runtime (JVal · ModelCodec · XmlCodec)"]
  MOD --> C1["java-httpclient (JDK HttpClient)"]
  MOD --> C2["java-okhttp-client (OkHttp)"]
  MOD --> S1["java-spring-server (Spring Web MVC + WS)"]
  MOD --> S2["java-jaxrs-server (Jakarta REST 3.1)"]
```

**Jump to:**
[Java versions](#java-versions-java-version) ·
[Serializers](#serializers-serializer) ·
[Models](#models) ·
[HTTP clients](#http-clients-java-httpclient-and-java-okhttp-client) ·
[Servers](#servers-java-spring-server-and-java-jaxrs-server) ·
[XML, versioning & package files](#xml-versioning-and-package-files) ·
[Diagnostics](#diagnostics)

```yaml
emit:
  - "@abhigyakrishna/tspgen-java"
options:
  "@abhigyakrishna/tspgen-java":
    package: com.acme.pets.models     # files go to com/acme/pets/models/
    java-version: "17"                # "11" | "17" (default) | "21"
    serializer: jackson               # jackson (default) | gson
    targets:
      - "@abhigyakrishna/tspgen-java-httpclient":
          package: com.acme.pets.client
      - "@abhigyakrishna/tspgen-java-okhttp-client":
          package: com.acme.pets.okhttp
      - "@abhigyakrishna/tspgen-java-spring-server":
          package: com.acme.pets.spring
      - "@abhigyakrishna/tspgen-java-jaxrs-server":
          package: com.acme.pets.jaxrs
```

```bash
npm install -D @abhigyakrishna/tspgen-java \
  @abhigyakrishna/tspgen-java-httpclient @abhigyakrishna/tspgen-java-okhttp-client \
  @abhigyakrishna/tspgen-java-spring-server @abhigyakrishna/tspgen-java-jaxrs-server
```

Runtime dependencies depend on the chosen `serializer` and targets:

- `serializer: jackson` (default): `com.fasterxml.jackson.core:jackson-databind`
- `serializer: gson`: `com.google.code.gson:gson`
- `java-httpclient`: none (uses JDK `java.net.http.HttpClient`)
- `java-okhttp-client`: `com.squareup.okhttp3:okhttp`
- `java-spring-server`: `org.springframework:spring-webmvc` (+ `jakarta.servlet:jakarta.servlet-api`; `spring-websocket` only for WebSocket operations)
- `java-jaxrs-server`: `jakarta.ws.rs:jakarta.ws.rs-api` (runnable on Jersey, RESTEasy, Quarkus, Helidon, etc.)
- `features.opentelemetry`: `io.opentelemetry:opentelemetry-api`

All options are listed in the [options reference](options.md).

## Java versions (`java-version`)

- **`"17"` (default)**: uses `sealed interface` for discriminated model hierarchies and unions, `record` for union variant
  wrappers, tuples and `SseEvent`, and `final` / `non-sealed` on concrete subtypes of sealed interfaces.
- **`"21"`**: emits Java 17/21 sealed interfaces and records, and configures `java-httpclient` with
  `Executors.newVirtualThreadPerTaskExecutor()` and `HttpClient.close()`.
- **`"11"`**: avoids `sealed`, `record` and Java 21 APIs, emitting standard `public interface` and `public final class`
  declarations with `equals`, `hashCode` and `toString` so generated code compiles cleanly on JDK 11+.

## Serializers (`serializer`)

Both `serializer: jackson` (default) and `serializer: gson` share the same exact-number JSON AST (`JVal`) and per-type
`ModelCodec<T>` codecs, so wire fidelity is identical across serializers:

- `serializer: jackson`: `ModelJson.objectMapper()` returns a configured Jackson `ObjectMapper` with codecs registered
  for every generated model, enum, union, tuple, `java.time` type, and generic model (e.g. `new TypeReference<Page<Pet>>() {}`).
- `serializer: gson`: `ModelJson.gson()` returns a configured `Gson` instance with `TypeAdapter`s registered for every
  generated model, enum, union, tuple, `java.time` type, and generic model (e.g. `new TypeToken<Page<Pet>>() {}.getType()`).

## Models

Every public declaration is emitted in its own `.java` file under `<packagePath>/`; runtime and HTTP helpers live in
`<package>.runtime` so user models named `Error`, `Record`, `String`, `Object` or `Duration` never collide.

| TypeSpec | Java |
|---|---|
| model | `public class Pet` with getters, setters, fluent `Builder`, `toBuilder()`, `validate()`, `withNull(...)`, `equals`/`hashCode`/`toString`, and `CODEC` |
| `extends` | subclass (`class Cat extends Pet`) with covariant `Builder` and `toBuilder()` |
| `@discriminator` base | `sealed interface` (Java 17/21) or `interface` (Java 11); leaf classes implement it and populate every enclosing discriminator value |
| `@discriminated` union | `sealed interface` (Java 17/21) or `interface` (Java 11) with nested variant wrappers (`record` on 17/21, `final class` on 11) and `of<Variant>(...)` factories |
| untagged / mixed union | same interface + variant wrappers with strict single-match JSON decoding |
| enum / closed literal union | `public enum` (string, `Long`, `Double`, or mixed `Object`), or extensible value class with `isUnknown()` when `features.enum-unknown` is enabled |
| open string union (`"a" \| string`) | extensible `public final class` with constants and `of(String)` |
| `...Record<T>` | `Map<String, T> additionalProperties` with collision checks against declared wire names |
| `extra: "allow"` | `Map<String, Object> extraProperties` retaining unknown JSON properties on models without `...Record<T>` |
| template `Page<T>` | `public class Page<T>` with parameterized `Page.codec(itemCodec)` and Jackson `TypeReference` / Gson `TypeToken` support |
| tuple `[A, B]` | named `record` (Java 17/21) or `final class` (Java 11) serialized as a fixed-position JSON array |
| `int8` / `int16` / `int32` | `Byte` / `Short` / `Integer` |
| `uint8` / `uint16` / `uint32` | `Integer` / `Integer` / `Long` (range-checked) |
| `int64` / `safeint` | `Long` |
| `uint64` / `integer` | `BigInteger` (exact JSON numbers) |
| `float32` / `float64` | `Float` / `Double` |
| `decimal` / `decimal128` / `numeric` | `BigDecimal` (exact JSON numbers, never rounded to float) |
| `utcDateTime`, `offsetDateTime`, `plainDate`, `plainTime`, `duration` | `Instant`, `OffsetDateTime`, `LocalDate`, `LocalTime`, `Duration` |
| `bytes` | `byte[]` (base64 in JSON, raw bytes in binary bodies) |
| `unknown` | `Object` |
| `@encode` | string-encoded numbers/booleans, RFC 7231 HTTP dates, Unix timestamps, numeric durations (`seconds`/`milliseconds`), `base64url` bytes, delimited arrays |
| constraints | `features.validation` (default on) generates `validate()` checks throwing `ModelCheckException` (400 on servers) |
| optional nullable presence | `features.optional-presence` wraps optional nullable fields in `OptionalValue<T>` (`absent()`, `of(v)`, `ofNull()`) |

`@Java.name`, `@Java.annotate`, `@Java.type` and `@Java.packageName` customize identifiers, annotations, external types
and per-type packages (see [Decorators](decorators.md)).

## HTTP clients (`java-httpclient` and `java-okhttp-client`)

Both client targets expose the same fluent builder and group API:

```java
try (PetStoreClient client = PetStoreClient.builder("https://api.example.com")
        .bearerAuth(() -> tokenStore.current())
        .onUnauthorized(() -> tokenStore.refresh())
        .retryPolicy(RetryPolicy.ofMaxRetries(3))
        .build()) {
    Pet pet = client.pets().get(1L);
    for (Pet item : client.pets().listItems()) { ... }
    try (ApiStream<SseEvent<Object>> events = client.feed().watch()) {
        for (SseEvent<Object> ev : events) { ... }
    }
}
```

- Pass your own configured `java.net.http.HttpClient` (for `java-httpclient`) or `okhttp3.OkHttpClient` (for `java-okhttp-client`) via `.httpClient(...)`.
- `@server` URLs generate `<Service>Servers` and default `baseUrl` when every variable has a default (`features.server-url`).
- `@list` operations generate `<op>Pages`, `<op>Items` and `<op>FromLink`; `features.page-links` adds `<op>PrevPage`, `<op>FirstPage` and `<op>LastPage`.
- `features.head-as-boolean` makes bodyless/headerless HEAD operations return `boolean` (`true` for 2xx, `false` for 404).
- `features.request-helpers` adds `RequestConditions` overloads (throwing `IllegalArgumentException` if a condition header is supplied that the operation does not declare), automatic Repeatability headers and merge-patch `withNull(...)`.
- `features.retry` enables `RetryPolicy` with exponential backoff, jitter and `Retry-After`.
- `features.opentelemetry` records `SpanKind.CLIENT` spans and injects W3C trace context headers.
- `@meta("java", #{ webSocket: true })` opens a `CompletableFuture<java.net.http.WebSocket>` (`java-httpclient`) or `okhttp3.WebSocket` (`java-okhttp-client`).

## Servers (`java-spring-server` and `java-jaxrs-server`)

Both server targets generate one `<Group>Service` interface per operation group and a shared `ApiDispatcher` handling
RFC 6570 routes, `@sharedRoute` Content-Type/Accept negotiation (415/406), `@useAuth` verification (401 + `WWW-Authenticate`),
`api-version` validation (400), body size limits (`max-body-size`, 413), XML, multipart, files, SSE, JSON Lines and raw streams.

- **Spring Web MVC (`java-spring-server`)**: generates `@RestController` (`<Service>Controller`) ready for Spring Boot
  autowiring or manual registration, plus `<Service>WebSocketConfig` (`WebSocketConfigurer`) when WebSocket operations exist.
- **Jakarta REST (`java-jaxrs-server`)**: generates `@Path("/")` resource `<Service>Resource` and `jakarta.ws.rs.core.Application`
  subclass `<Service>Application` compatible with Jersey, RESTEasy, Quarkus and Helidon. WebSocket operations warn `unsupported-server-route`.
- `features.mocks` generates `Mock<Group>Service` classes answering with schema-valid samples, `MockAuthenticator`, and a runnable `<Service>MockServer` (`start(host, port)` and `main(String[] args)` backed by the JDK HTTP server).
- `features.swagger-ui` serves `/docs` and `/openapi` (`openapi-path`, `docs-route`, `openapi-route`), loading `swagger-ui-dist` from jsDelivr with SRI integrity hashes.
- `features.opentelemetry` records `SpanKind.SERVER` spans continuing the propagated trace context.

## XML, versioning and package files

- **XML**: operations with `application/xml`, `text/xml` or `+xml` model or root-array bodies use the generated zero-dependency JDK SAX/StAX
  `XmlCodec` (DTDs and external entities disabled).
- **`version: all`**: appends `.v<version>` to every generated package so multiple versions coexist in one JVM classpath.
- **`features.package-files`**: emits `build.gradle.kts`, `settings.gradle.kts` and `README.md` matching `java-version`, `serializer` and configured targets.

## Diagnostics

| Diagnostic | Level | Trigger |
|---|---|---|
| `unsupported-operation` | Warning | Operation skipped (file/`unknown` parameters, streamed error responses, unsupported XML shapes) |
| `unsupported-server-route` | Warning | Route skipped by a server (fragment routes, unresolvable `@sharedRoute` clash, WebSockets on JAX-RS) |
| `unsupported-paging` | Warning | `@list` operation keeps its plain method without paging helpers |
| `unsupported-mock` | Warning | Mock operation answers `501` when no schema-valid sample exists |
| `unsupported-encoding` | Warning | Unrecognized wire encoding falls back to the default wire representation |
| `duplicate-name`, `duplicate-version`, `invalid-package`, `unsupported-type` | Error | Invalid identifier/package/type configuration; generation fails |

See the [compatibility matrix](compatibility.md) for the full feature comparison.
