# @tspgen/typescript

TypeSpec emitter generating **TypeScript** interfaces, enums, unions, optional **Zod 4** and **Effect 4** validation schemas, and `@TS.*` decorators, with pluggable Next.js client and Express 5 server targets.

Part of [**tspgen**](https://github.com/AbhigyaKrishna/tspgen) — a TypeSpec-native code generator targeting Kotlin, TypeScript, Go, Python, Java, and Rust.

## Install

```bash
npm install -D @typespec/compiler @typespec/http @tspgen/typescript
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
      - "@tspgen/ts-express-server": {}
```

Then run:

```bash
npx tsp compile main.tsp
```

## Companion Targets

- `@tspgen/ts-nextjs-client` — Next.js `fetch` / Effect client, TanStack Query hooks, and Server Actions
- `@tspgen/ts-express-server` — Express 5 typed handlers, routers, auth, SSE, and `ws` WebSockets

## Documentation

- [TypeScript Guide](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/typescript.md)
- [Options Reference](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/options.md)
- [Implementation Compatibility Matrix](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/compatibility.md)
- [Full Documentation Hub](https://github.com/AbhigyaKrishna/tspgen/blob/main/docs/README.md)

## License

[MIT](https://github.com/AbhigyaKrishna/tspgen/blob/main/LICENSE)
