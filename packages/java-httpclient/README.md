# @tspgen/java-httpclient

Target plugin for `@tspgen/java` that generates a typed **JDK `java.net.http.HttpClient`** SDK with authentication, multipart uploads, SSE/streams, pagination, retries, and typed exceptions.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/java @tspgen/java-httpclient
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
      - "@tspgen/java-httpclient":
          package: com.acme.pets.client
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
