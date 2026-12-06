# @tspgen/java

TypeSpec emitter generating **Java 11/17/21** models with **Jackson 2** or **Gson** serialization, XML codecs, constraint validation, and `@Java.*` decorators, with pluggable JDK `HttpClient`, OkHttp, Spring Web MVC, and Jakarta REST targets.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/java
```

## Usage

Add to `tspconfig.yaml`:

```yaml
emit:
  - "@tspgen/java"

options:
  "@tspgen/java":
    package: com.acme.pets.models
    java-version: "17"
    serializer: jackson
    targets:
      - "@tspgen/java-httpclient":
          package: com.acme.pets.client
      - "@tspgen/java-spring-server":
          package: com.acme.pets.spring
```

Then run:

```bash
npx tsp compile main.tsp
```

## Companion Targets

- `@tspgen/java-httpclient` — JDK `java.net.http.HttpClient` SDK
- `@tspgen/java-okhttp-client` — OkHttp client SDK
- `@tspgen/java-spring-server` — Spring Web MVC `@RestController` + WebSockets
- `@tspgen/java-jaxrs-server` — Jakarta REST (JAX-RS 3.1) resource & `Application`

## Documentation

- [Java Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/java.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
