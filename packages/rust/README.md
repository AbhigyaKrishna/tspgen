# @tspgen/rust

TypeSpec emitter generating **Rust** models (`serde` + `serde_json`), exact `BigInt`/`Decimal` codecs, zero-dependency XML codecs, constraint validation, and `@Rust.*` decorators, with pluggable Axum, Actix Web, `reqwest`, and `ureq` targets.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/rust
```

## Usage

Add to `tspconfig.yaml`:

```yaml
emit:
  - "@tspgen/rust"

options:
  "@tspgen/rust":
    module: models
    edition: "2021"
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

Then run:

```bash
npx tsp compile main.tsp
```

## Companion Targets

- `@tspgen/rust-reqwest-client` — Async `reqwest` (Tokio/Hyper) HTTP + WebSocket client SDK
- `@tspgen/rust-ureq-client` — Blocking `ureq` 3 HTTP client SDK
- `@tspgen/rust-axum-server` — Axum 0.8 async HTTP + WebSocket server
- `@tspgen/rust-actix-server` — Actix Web 4 async HTTP server

## Documentation

- [Rust Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/rust.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
