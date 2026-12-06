# @tspgen/kotlin

TypeSpec emitter generating idiomatic **Kotlin** models (`kotlinx.serialization`, sealed unions, value classes, constraint validation, XML/JSON codecs, and `@Kotlin.*` decorators) with pluggable Ktor client and server targets.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/kotlin
```

## Usage

Add to `tspconfig.yaml`:

```yaml
emit:
  - "@tspgen/kotlin"

options:
  "@tspgen/kotlin":
    package: "com.acme.pets"
    targets:
      - "@tspgen/kotlin-ktor-server": {}
      - "@tspgen/kotlin-ktor-client": {}
```

Then run:

```bash
npx tsp compile main.tsp
```

## Companion Targets

- `@tspgen/kotlin-ktor-client` — Ktor `HttpClient` SDK
- `@tspgen/kotlin-ktor-server` — Ktor server interfaces, routing, and module wiring

## Documentation

- [Kotlin Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/kotlin.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
