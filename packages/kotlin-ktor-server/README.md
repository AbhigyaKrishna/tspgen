# @tspgen/kotlin-ktor-server

Target plugin for `@tspgen/kotlin` that generates **Ktor Server** service interfaces, DSL or `@Resource` routing, authentication wiring, uploads/SSE/WebSockets, and `StatusPages` modules.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/kotlin @tspgen/kotlin-ktor-server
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
      - "@tspgen/kotlin-ktor-server":
          routing-style: dsl
```

Then run:

```bash
npx tsp compile main.tsp
```

## Documentation

- [Kotlin Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/kotlin.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
