[← Documentation](README.md) · [Extending](extending.md) · [Customizing Output](customizing-output.md)

# Architecture

**tspgen** is organized into **three strict package layers**. Each layer depends only on the layers below it, so you can swap, customize, or add a language or framework target without touching the rest of the ecosystem.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/pipeline-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/pipeline-light.svg" />
    <img alt="tspgen three-layer architecture pipeline" src="assets/pipeline-dark.svg" width="880" />
  </picture>
</p>

## Layer Responsibilities

| Layer | Owns | Exposes | Must Not |
|---|---|---|---|
| **Core** | TypeSpec → `ApiIR`, pipeline, Eta template engine, plugins, feature gates, option validation, output manifest | `ApiIR` types, `LanguageModule` / `Target` / `TspGenPlugin` contracts, and shared helpers (`pascal`, `camel`, `typeName`, `constantCase`, `authKind`, `pagingStrategy`, `pathTemplateSegments`, route helpers `routeVariants`/`compareRoutes`/`groupRouteSets`, Swagger UI constants & validation `SWAGGER_UI`/`validateSwaggerRoutes`, status helpers, `@meta` readers) | Reference any specific language or framework |
| **Language** | `ApiIR` → language IR, built-in models target, base templates, language options, features, and diagnostics | Language IR types, type mapping, naming, import rendering, and shared framework kits (Go: `httpOperationPlan` & server kit; Python: shared server/mocks/swagger kit; Java: shared server, client, mocks & swagger kits; Rust: shared runtime, client, server, mocks & swagger kits) | Import a framework package or declare framework-only options/diagnostics |
| **Framework** | One client or server library: its options, features, diagnostics, file planning, and templates | A default-exported `Target<LanguageIR>` (plus its `$lib` diagnostics) | Import another framework package |

> [!NOTE]
> These boundaries are enforced automatically by [`packages/core/test/architecture.test.ts`](../packages/core/test/architecture.test.ts). It infers each package's layer from its workspace dependencies, so new packages are checked automatically without editing the test.

## Where a Helper Goes

Place every helper in the **lowest layer whose concepts it uses**, and no lower:

1. **Core (`packages/core/src`, exported from `index.ts`)** — Reads only `ApiIR` or TypeSpec, and two or more languages need it.
2. **Language (`packages/<lang>/src`)** — Reads the language's IR or produces language source text, and two or more of its frameworks need it (Go keeps framework kits under `src/http` and `src/server`; Python, Java, and Rust keep shared server/client kits in their language packages; single-framework languages like Kotlin and TypeScript keep framework-only code in their framework packages).
3. **Framework (`packages/<framework>/src`)** — Everything specific to a single client or server library.

When a second package needs an existing helper, move it down a layer and keep a re-export at the old location (for example, `camel` and `typeName` in Kotlin and TypeScript re-export core's) so downstream imports keep working.

## How the Layers Talk

- **Core → Language:** A `LanguageModule` declares the language: `name`, `transform(apiIR) → IR`, `templates`, `helpers`, `features`, `format`, and `ir` (`IrCapabilities`: tuples, wire encodings, file/multipart/JSON-lines/streaming responses, raw streams, exact literals, payload visibility). Core emits only the IR shapes a language declares—it never branches on a language name.
- **Language → Framework:** A `Target<L>` receives the language IR and a `TargetContext`, rendering files through the layered Eta template engine (framework templates override language templates; `template-dir` and plugins override both).
- **Any Layer → User:** Plugins (`TspGenPlugin`) hook the pipeline at `setup`, `transformIR`, and `files` stages for any language; `template-dir` overrides any individual template partial.

## Diagnostics

Each layer reports diagnostics under its own TypeSpec library name:

- `@tspgen/core/*` — IR collection and pipeline issues.
- `@tspgen/<language>/*` — Type mapping and language-wide constraints.
- `@tspgen/<framework>/*` — Framework-specific limits (e.g. `@tspgen/ts-nextjs-client/flat-client-unsupported`).

Framework packages declare their diagnostics in `src/lib.ts` with `createTypeSpecLibrary`.

## Why Eta Templates Instead of Alloy / `@typespec/emitter-framework`?

Microsoft's `@typespec/emitter-framework` and Alloy (`@alloy-js/*`) are a strong choice for JSX/TSX-driven emitters in Alloy-supported languages. `tspgen` deliberately uses a shared `ApiIR` plus layered [Eta](https://eta.js.org) templates instead for two reasons:

1. **Uniform six-language coverage:** `tspgen` generates models, clients, and servers across Kotlin, TypeScript, Go, Python, Java, and Rust from one pipeline—without waiting on or maintaining JSX component libraries for every target language.
2. **Zero-friction user customization:** Teams can override any individual template partial via `template-dir` (or transform the IR with a zero-build TypeScript plugin via `plugins:`) without writing TSX or setting up a JSX compilation step.

---

**Next:** Read [Adding a language or library](extending.md) for step-by-step implementation instructions, or [Customizing output](customizing-output.md) to write templates and plugins.
