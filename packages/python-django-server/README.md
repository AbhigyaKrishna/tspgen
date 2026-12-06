# @tspgen/python-django-server

Target plugin for `@tspgen/python` that generates typed **Django** service classes, views, URL patterns, Pydantic request/response validation, auth hooks, uploads, and streaming responses.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/python @tspgen/python-django-server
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
      - "@tspgen/python-django-server":
          package: petstore.web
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
