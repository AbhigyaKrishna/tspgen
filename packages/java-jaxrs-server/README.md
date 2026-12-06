# @tspgen/java-jaxrs-server

Target plugin for `@tspgen/java` that generates **Jakarta REST (JAX-RS 3.1)** resource classes, service interfaces, `Application` wiring, validation, authentication, uploads, and SSE/streams.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/java @tspgen/java-jaxrs-server
```

## Usage

Add to `tspconfig.yaml`:

```yaml
emit:
  - "@tspgen/java"

options:
  "@tspgen/java":
    package: com.acme.pets.models
    targets:
      - "@tspgen/java-jaxrs-server":
          package: com.acme.pets.jaxrs
```

Then run:

```bash
npx tsp compile main.tsp
```

## Documentation

- [Java Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/java.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
