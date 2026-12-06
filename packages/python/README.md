# @tspgen/python

TypeSpec emitter generating **Python** Pydantic v2 models, tagged unions, exact `Decimal` scalars, validation constraints, and shared HTTP codecs with pluggable `httpx`, FastAPI, and Django targets.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/python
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
      - "@tspgen/python-fastapi-server":
          package: petstore.api
```

Then run:

```bash
npx tsp compile main.tsp
```

## Companion Targets

- `@tspgen/python-httpx-client` — Sync & async `httpx` client SDK
- `@tspgen/python-fastapi-server` — FastAPI service classes and routers
- `@tspgen/python-django-server` — Django service classes and URL patterns

## Documentation

- [Python Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/python.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
