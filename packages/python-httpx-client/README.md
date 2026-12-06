# @tspgen/python-httpx-client

Target plugin for `@tspgen/python` that generates sync and async **Python `httpx`** client SDKs with authentication, multipart uploads, SSE/streams, pagination iterators, and typed errors.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/python @tspgen/python-httpx-client
```

## Usage

Add to `tspconfig.yaml`:

```yaml
emit:
  - "@tspgen/python"

options:
  "@tspgen/python":
    package: petstore.models
    targets:
      - "@tspgen/python-httpx-client":
          package: petstore.client
```

Then run:

```bash
npx tsp compile main.tsp
```

## Documentation

- [Python Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/python.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
