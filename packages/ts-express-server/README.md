# @tspgen/ts-express-server

Target plugin for `@tspgen/typescript` that generates typed **Express 5** service interfaces, routers, request validation, authentication middleware, multipart uploads, SSE/streams, and `ws` WebSockets.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/typescript @tspgen/ts-express-server
```

## Usage

Add to `tspconfig.yaml`:

```yaml
emit:
  - "@tspgen/typescript"

options:
  "@tspgen/typescript":
    import-extension: ".js"
    features:
      zod: true
    targets:
      - "@tspgen/ts-express-server": {}
```

Then run:

```bash
npx tsp compile main.tsp
```

## Documentation

- [TypeScript Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/typescript.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
