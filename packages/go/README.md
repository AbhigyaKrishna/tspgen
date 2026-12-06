# @tspgen/go

TypeSpec emitter generating standalone **Go** models modules (structs, enums, unions, tuples, optional `validator/v10` tags, and JSON/XML codecs) with pluggable `net/http` and Gin client/server targets.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/go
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
      - "@tspgen/go-nethttp-client":
          module: example.com/pets/client
      - "@tspgen/go-nethttp-server":
          module: example.com/pets/server
```

Then run:

```bash
npx tsp compile main.tsp
```

## Companion Targets

- `@tspgen/go-nethttp-client` — Go `net/http` client module
- `@tspgen/go-nethttp-server` — Go `net/http` server module
- `@tspgen/go-gin-server` — Go Gin server module

## Documentation

- [Go Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/go.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
