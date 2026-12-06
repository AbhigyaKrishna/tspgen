# @tspgen/core

Shared core library powering the **tspgen** TypeSpec emitter suite: compiles TypeSpec ASTs into a language-neutral `ApiIR`, manages layered [Eta](https://eta.js.org) template overrides, runs user plugins, validates emitter/target options, and tracks `.generated-manifest.json` cleanup.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @tspgen/core @typespec/compiler @typespec/http
```

## Usage

Most users install a language emitter (such as `@tspgen/typescript`, `@tspgen/kotlin`, `@tspgen/go`, `@tspgen/python`, or `@tspgen/java`), which pulls in `@tspgen/core` automatically.

Install `@tspgen/core` directly when authoring custom targets, plugins, or new language emitters, or when using the `@meta` / `@tspgen` decorators in TypeSpec:

```tsp
import "@tspgen/core";
```

See [Architecture](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/architecture.md) and [Adding a Language or Library](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/extending.md) for the full extension API.

## Documentation

- [Architecture Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/architecture.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
