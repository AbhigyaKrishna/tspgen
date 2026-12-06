# @tspgen/ts-nextjs-client

Target plugin for `@tspgen/typescript` that generates typed **Next.js** `fetch` clients (grouped or flat), optional **Effect 4** clients, **TanStack Query** keys/options/hooks, and Next.js Server Actions.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/typescript @tspgen/ts-nextjs-client
```

## Usage

Add to `tspconfig.yaml`:

```yaml
emit:
  - "@tspgen/typescript"

options:
  "@tspgen/typescript":
    features:
      zod: true
    targets:
      - "@tspgen/ts-nextjs-client":
          client-style: grouped
```

Then run:

```bash
npx tsp compile main.tsp
```

## Documentation

- [TypeScript / Next.js Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/typescript.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
