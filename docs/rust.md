[← Documentation](README.md) · [Options](options.md#tspgenrust) · [Compatibility](compatibility.md) · [Decorators](decorators.md)

# Rust (Axum, Actix Web, `reqwest` & `ureq`)

The Rust emitter generates typed `serde`/`serde_json` models, enums, open enums, discriminated and untagged unions, tuples, automatic `Box<T>` cycle breaking for recursive types, zero-dependency XML codecs, and a shared HTTP runtime (`<module>::runtime`). Companion targets add an async [reqwest](https://docs.rs/reqwest) client, a blocking [ureq](https://docs.rs/ureq) client, an [Axum](https://docs.rs/axum) 0.8 server, and an [Actix Web](https://docs.rs/actix-web) 4 server.

```mermaid
flowchart LR
  SPEC["main.tsp"] --> EM["@tspgen/rust (Edition 2021 / 2024 · serde)"]
  EM --> MOD["Models + runtime (BigInt · Decimal · OptionalValue · XmlCodec)"]
  MOD --> C1["rust-reqwest-client (async reqwest + tokio-tungstenite WS)"]
  MOD --> C2["rust-ureq-client (blocking ureq 3)"]
  MOD --> S1["rust-axum-server (Axum 0.8 + WS)"]
  MOD --> S2["rust-actix-server (Actix Web 4)"]
```

**Jump to:**
[Configuration](#configuration) ·
[Models](#models) ·
[HTTP clients](#http-clients-rust-reqwest-client-and-rust-ureq-client) ·
[Servers](#servers-rust-axum-server-and-rust-actix-server) ·
[XML, versioning & package files](#xml-versioning-and-package-files) ·
[Diagnostics](#diagnostics)

## Configuration

```yaml
emit:
  - "@tspgen/rust"
options:
  "@tspgen/rust":
    module: models                    # files go to models/
    edition: "2021"                   # "2021" (default) | "2024"
    extra: ignore                     # ignore (default) | allow | forbid
    uuid: string                      # string (default) | uuid
    date-time: string                 # string (default) | chrono
    targets:
      - "@tspgen/rust-reqwest-client":
          module: reqwest_client
      - "@tspgen/rust-ureq-client":
          module: ureq_client
      - "@tspgen/rust-axum-server":
          module: axum_server
      - "@tspgen/rust-actix-server":
          module: actix_server
```

```bash
npm install -D @tspgen/rust \
  @tspgen/rust-reqwest-client @tspgen/rust-ureq-client \
  @tspgen/rust-axum-server @tspgen/rust-actix-server
```

Runtime Cargo dependencies depend on the chosen options and targets:

- **Models (always)**: `serde = { version = "1", features = ["derive"] }`, `serde_json = { version = "1", features = ["raw_value"] }`
- **Models (optional)**: `regex` (when `@pattern` is used), `uuid = { version = "1", features = ["serde"] }` (`uuid: uuid`), `chrono = { version = "0.4", features = ["serde"] }` (`date-time: chrono`)
- **`rust-reqwest-client`**: `reqwest = { version = "0.12", features = ["json", "stream"] }`, `tokio`, `async-trait`, `bytes`, `futures-core`, `futures-util` (`tokio-tungstenite` only for WebSocket operations)
- **`rust-ureq-client`**: `ureq = "3"` (zero async runtime required)
- **`rust-axum-server`**: `axum = "0.8"` (`features = ["ws"]` only for WebSocket operations), `http`, `tokio`, `async-trait`, `bytes`, `futures-core`, `futures-util`
- **`rust-actix-server`**: `actix-web = "4"`, `tokio`, `async-trait`, `bytes`, `futures-core`, `futures-util`
- **`features.opentelemetry`**: `opentelemetry`

All options are listed in the [options reference](options.md).

## Models

Models are emitted under `<module>/` (`mod.rs`, `types.rs`, `runtime/`, and any `@Rust.moduleName` submodules). Targets resolve the models module automatically via a relative `super::` re-export (or an explicit `models-path` option for multi-crate layouts), making the generated tree relocatable at any module depth.

| TypeSpec | Rust |
|---|---|
| model | `pub struct Pet` with `#[derive(Debug, Clone, PartialEq)]`, custom `Serialize`/`Deserialize`, and `validate(&self) -> Result<(), ValidationError>` |
| `extends` | flattened struct fields (derived overrides base) |
| recursive / mutually recursive models | automatic Tarjan SCC cycle detection inserts `Box<T>` on direct value-size cycles (`Vec<T>` and `BTreeMap<String, T>` stay unboxed) |
| `@discriminator` base | `pub enum Animal { Cat(Cat), Dog(Dog) }` dispatching via `RawValue` (supports nested discriminators) |
| `@discriminated` union | `pub enum` with envelope (`object`) or inline (`none`) `Serialize`/`Deserialize` |
| untagged / mixed union | `pub enum` with strict single-match `RawValue` decoding |
| enum / closed literal union | `pub enum` (string, int, bigint, float, or mixed preserving JSON primitive kinds); adds `Unknown(String)` with `features.enum-unknown` |
| open string union (`"a" \| string`) | newtype `pub struct Color(pub String)` with constants, constructors, `From<&str>`, and `Display` |
| `...Record<T>` | `pub additional_properties: BTreeMap<String, T>` |
| `extra: "allow"` / `"forbid"` | `pub extra_properties: BTreeMap<String, serde_json::Value>` or strict unknown-field error |
| template `Page<T>` | generic `pub struct Page<T>` with `impl<T: Serialize>` / `impl<'de, T: Deserialize<'de>>` |
| tuple `[A, B]` | named struct (`item1`, `item2`, …) serialized as a fixed-length JSON array |
| `int8`..`int64`, `uint8`..`uint64` | native `i8`, `i16`, `i32`, `i64`, `u8`, `u16`, `u32`, `u64` |
| `integer` | `runtime::BigInt` (exact unquoted JSON number via `serde_json::value::RawValue`) |
| `decimal` / `decimal128` / `numeric` | `runtime::Decimal` (exact unquoted JSON number via `RawValue`, never rounded to `f64`) |
| `float32` / `float64` | `f32` / `f64` |
| `utcDateTime`, `offsetDateTime`, `plainDate`, `plainTime`, `duration` | `String` (default) or `chrono` types (`date-time: chrono`) |
| `bytes` | `Vec<u8>` (base64 / base64url in JSON, raw bytes in binary bodies) |
| `unknown` | `serde_json::Value` |
| `@encode` | string-encoded numbers/booleans, RFC 7231 HTTP dates, Unix timestamps, numeric durations, `base64url` bytes, delimited arrays |
| constraints | `features.validation` (default on) generates `validate()` checks returning `ValidationError` (400 on servers) |
| optional nullable presence | `features.optional-presence` wraps optional nullable fields in `OptionalValue<T>` (`Absent`, `Null`, `Value(T)`) |

`@Rust.name`, `@Rust.derive`, `@Rust.attr`, `@Rust.type`, and `@Rust.moduleName` customize identifiers, derives, attributes, external types, and submodules (see [Decorators](decorators.md)).

## HTTP clients (`rust-reqwest-client` and `rust-ureq-client`)

Both clients expose the same fluent builder and operation-group API (`async` for `reqwest`, synchronous/blocking for `ureq`):

```rust
// Async reqwest client
let client = PetStoreClient::builder("https://api.example.com")
    .bearer_auth("secret-token")
    .on_unauthorized(|| refresh_token())
    .retry_policy(RetryPolicy::of_max_retries(3))
    .build();

let pet = client.pets().get(1, None).await?;
let all = client.pets().list_items(None).await?;
let mut events = client.feed().watch(None, None).await?;
while let Some(ev) = events.next().await {
    println!("{:?}", ev?);
}
```

```rust
// Blocking ureq 3 client (zero async runtime)
let client = PetStoreClient::builder("https://api.example.com")
    .bearer_auth("secret-token")
    .build();

let pet = client.pets().get(1, None)?;
for ev in client.feed().raw(3)? {
    println!("{}", ev?.data);
}
```

- Pass your own configured `reqwest::Client` (`.http_client(...)`) or `ureq::Agent` (`.agent(...)`), or inject a custom `AsyncTransport`/`SyncTransport`.
- `@server` URLs generate `<Service>Servers` and `default_builder()` when every variable has a default (`features.server-url`).
- `@list` operations generate `<op>_from_link`, `<op>_pages`, and `<op>_items`; `features.page-links` adds `<op>_prev_page`, `<op>_first_page`, and `<op>_last_page`.
- `features.head-as-boolean` makes bodyless/headerless HEAD operations return `Result<bool, ApiError>` (`true` for 2xx, `false` for 404).
- `features.request-helpers` adds automatic Repeatability headers and `<op>_with_nulls` for `application/merge-patch+json`.
- `features.retry` enables `RetryPolicy` with exponential backoff and `Retry-After`.
- `features.opentelemetry` records OpenTelemetry client spans.
- `@meta("rust", #{ webSocket: true })` opens a `tokio_tungstenite::WebSocketStream` on `rust-reqwest-client` (`rust-ureq-client` warns `unsupported-operation`).

## Servers (`rust-axum-server` and `rust-actix-server`)

Both server targets generate `#[async_trait::async_trait]` `<Group>Service` traits and a shared `ApiDispatcher` handling RFC 6570 routes, `@sharedRoute` Content-Type/Accept negotiation (415/406), `@useAuth` verification (401 + `WWW-Authenticate`), `api-version` validation (400), body size limits (`max-body-size`, 413), XML, multipart, files, SSE, JSON Lines, and raw streams.

- **Axum 0.8 (`rust-axum-server`)**: generates `router(Arc<ApiDispatcher>) -> axum::Router`, `mock_router()` (`features.mocks`), and native `axum::extract::ws::WebSocket` upgrade routes.
- **Actix Web 4 (`rust-actix-server`)**: generates `configure(&mut web::ServiceConfig, Arc<ApiDispatcher>)` and `configure_mock(&mut web::ServiceConfig)` (`features.mocks`). WebSocket operations warn `unsupported-server-route`.
- `features.mocks` generates `Mock<Group>Service` structs answering with schema-valid samples and `MockAuthenticator`.
- `features.swagger-ui` serves `/docs` and `/openapi` (`openapi-path`, `docs-route`, `openapi-route`), loading `swagger-ui-dist` from jsDelivr with SRI integrity hashes.
- `features.opentelemetry` records OpenTelemetry server spans.

## XML, versioning and package files

- **XML**: operations with `application/xml`, `text/xml`, or `+xml` model or root-array bodies use the generated zero-dependency `runtime::xml` codec (rejects `<!DOCTYPE` and `<!ENTITY` declarations).
- **`version: all`**: emits each version into its own versioned directory and module segment so multiple API versions coexist in one crate.
- **`features.package-files`**: emits `Cargo.toml` and `README.md` matching `edition`, optional crates, and configured targets.

## Diagnostics

| Diagnostic | Level | Trigger |
|---|---|---|
| `unsupported-operation` | Warning | Operation skipped (file/`unknown`/nullable params, streamed error responses, WebSockets on `ureq`, unsupported XML shapes) |
| `unsupported-server-route` | Warning | Route skipped by a server (fragment routes, unresolvable `@sharedRoute` clash, WebSockets on Actix Web) |
| `unsupported-paging` | Warning | `@list` operation keeps its plain method without paging helpers |
| `unsupported-mock` | Warning | Mock operation answers `501` when no schema-valid sample exists |
| `unsupported-encoding` | Warning | Unrecognized wire encoding falls back to the default wire representation |
| `duplicate-name`, `duplicate-version`, `invalid-module`, `unsupported-type` | Error | Invalid identifier/module/type configuration; generation fails |

See the [compatibility matrix](compatibility.md) for the full feature comparison.
