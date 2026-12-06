# @tspgen/go-nethttp-server

Target plugin for `@tspgen/go` that generates a standalone **Go `net/http`** server module with service interfaces, routing, parameter/body validation, auth verifiers, SSE/streams, and WebSockets.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/go @tspgen/go-nethttp-server
```

## Usage

Add to `tspconfig.yaml`:

```yaml
emit:
  - "@tspgen/go"

options:
  "@tspgen/go":
    module: example.com/pets/models
    targets:
      - "@tspgen/go-nethttp-server":
          module: example.com/pets/server
```

Then run:

```bash
npx tsp compile main.tsp
```

## Documentation

- [Go Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/go.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
