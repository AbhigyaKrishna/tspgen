# Architecture

tspgen is three layers of packages. Each layer depends only on the layers below it, so you can replace or add a
package at any level without touching the others.

```
core            @abhigyakrishna/tspgen-core
  └─ language   @abhigyakrishna/tspgen-kotlin | -typescript | -go | -python | -java | your own
       └─ framework   -kotlin-ktor-server, -ts-nextjs-client, -go-gin-server, -python-fastapi-server, -java-spring-server, … | your own
```

| Layer | Owns | Exposes | Must not |
|---|---|---|---|
| **Core** | TypeSpec → `ApiIR`, the pipeline, templates, plugins, features, options, manifest | `ApiIR` types, `LanguageModule`/`Target`/plugin contracts, and helpers every language needs (`pascal`, `camel`, `typeName`, `constantCase`, `authKind`, `pagingStrategy`, `pathTemplateSegments`, route helpers `routeVariants`/`compareRoutes`/`groupRouteSets`, Swagger UI constants & validation `SWAGGER_UI`/`validateSwaggerRoutes`, status helpers, `@meta` readers) | name a language or framework |
| **Language** | `ApiIR` → the language's IR, models target, base templates, the language's options, features and diagnostics | Its IR types, type mapping, naming, import rendering, and the kits its frameworks share (Go: `httpOperationPlan` and the server kit; Python: shared server/mocks/swagger kit; Java: shared server, client, mocks and swagger kits) | import a framework package or contain framework-only options or diagnostics |
| **Framework** | One server or client library: its options, features, diagnostics, planning and templates | A default-exported `Target<LanguageIR>` (plus its `$lib` diagnostics) | import another framework package |

`packages/core/test/architecture.test.ts` enforces the import rules and the "core names no language" rule. It reads
each package's layer from its workspace dependencies, so a new package is checked without editing the test.

## Where a helper goes

Put a helper in the lowest layer whose concepts it uses, and no lower:

- It reads only `ApiIR` or TypeSpec, and two or more languages need it: **core** (`packages/core/src`, exported from
  `index.ts`).
- It reads the language's IR or produces the language's source text, and two or more of its frameworks need it:
  **language** (Kotlin: `packages/kotlin/src`; Go keeps framework kits under `src/http` and `src/server`; Python and
  Java keep shared server/client kits in their language packages, while single-framework languages like Kotlin and
  TypeScript keep framework-only code in their framework packages).
- Everything else: **framework**.

When a second package needs a helper, move it down a layer and keep a re-export where it was (for example
`camel`/`typeName` in the Kotlin and TypeScript packages re-export core's), so existing imports keep working.

## How the layers talk

- **Core → language.** `LanguageModule` declares the language: `name`, `transform(apiIR) → IR`, `templates`,
  `helpers`, `features`, `format`, and `ir`, the optional `ApiIR` shapes the language can represent (`IrCapabilities`:
  tuples, wire encodings, file/multipart/JSON-lines/streaming responses, raw streams, exact literals, payload
  visibility). Core keeps only the shapes a language declares; it never branches on a language name.
- **Language → framework.** A `Target<L>` receives the language IR and a `TargetContext`. It renders through the
  layered template engine (framework templates override language templates; `template-dir` and plugins override both).
- **Any layer → user.** Plugins (`TspGenPlugin`) hook the pipeline at setup, IR transform and file stages for any
  language; `template-dir` overrides any template.

## Diagnostics

Each layer reports its own diagnostics under its own library name:

- `@abhigyakrishna/tspgen-core/*` for IR and pipeline problems.
- `@abhigyakrishna/tspgen-<language>/*` for type mapping and anything every target of the language shares.
- `@abhigyakrishna/tspgen-<framework>/*` for the framework's limits (for example `-ts-nextjs-client/flat-client-unsupported`).

A framework package declares its diagnostics in `src/lib.ts` with `createTypeSpecLibrary`.

See [Adding a language or library](extending.md) for step-by-step instructions.
