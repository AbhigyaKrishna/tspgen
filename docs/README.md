[← Back to README](../README.md)

# tspgen Documentation

Welcome to the **tspgen** documentation. Use this index to find setup guides for your target language, deep-dives on HTTP and TypeSpec protocol features, customization APIs, and exact compatibility matrices.

---

## Start Here

- **[Quick Start](../README.md#quick-start)** — Install emitters from npm and run your first `tsp compile`.
- **[Implementation Compatibility Matrix](compatibility.md)** — Audited feature-by-feature breakdown across Kotlin, TypeScript, Go, Python, Java, and Rust.
- **[Options Reference](options.md)** — Every emitter option, target option, feature gate, default value, and `@meta` override (auto-generated from package schemas).

---

## Language Guides

Each guide covers `tspconfig.yaml` setup, runtime dependencies, generated output layout, model fidelity, clients, servers, optional libraries, and diagnostics.

| Language | Generated Output | Guide |
|---|---|---|
| **Kotlin** | `kotlinx.serialization` models, Ktor `HttpClient`, Ktor Server (`dsl` & `resources`) | [Kotlin Guide →](kotlin.md) |
| **TypeScript** | Interfaces / type aliases, Zod 4 & Effect 4 schemas, Next.js client (grouped & flat), TanStack Query, Server Actions, Express 5 server | [TypeScript / Next.js Guide →](typescript.md) |
| **Go** | Standalone Go modules, `net/http` client & server, Gin server, optional `validator/v10` & OpenTelemetry | [Go Guide →](go.md) |
| **Python** | Pydantic v2 models, sync/async `httpx` client, FastAPI & Django servers | [Python Guide →](python.md) |
| **Java** | Java 11/17/21 models (Jackson 2 or Gson), JDK `HttpClient`, OkHttp, Spring Web MVC, Jakarta REST (JAX-RS 3.1) | [Java Guide →](java.md) |
| **Rust** | `serde` / `serde_json` models, async `reqwest`, blocking `ureq`, Axum 0.8, Actix Web 4 | [Rust Guide →](rust.md) |

---

## Protocol & Feature Guides

| Guide | What you'll learn |
|---|---|
| **[Type Mapping](type-mapping.md)** | How TypeSpec scalars, exact numbers, dates, enums, tuples, unions, and `@encode` wire formats map across all 6 languages |
| **[Authentication (`@useAuth`)](authentication.md)** | Bearer, Basic, API key, OAuth2/OIDC, compound AND/OR/optional rules, `onUnauthorized` 401 refresh-and-retry, and custom schemes |
| **[Uploads (Multipart & Files)](uploads.md)** | `@multipartBody` (buffered, streaming, raw) and binary `Http.File` uploads & downloads with size limits |
| **[Server-Sent Events & Streams](server-sent-events.md)** | Typed `@events` SSE streams, `Last-Event-ID` reconnection, JSON Lines (`JsonlStream`), and raw `HttpStream` bodies |
| **[Pagination (`@list`)](pagination.md)** | `@nextLink`, `@continuationToken`, `@offset`, and `@pageIndex` page/item iterators, prev/first/last links, and TanStack infinite queries |
| **[Versioning (`@versioned`)](versioning.md)** | Single-version output, side-by-side `version: all` builds, and wire `api-version` header/query enforcement |

---

## Customization, Architecture & Extending

| Guide | What you'll learn |
|---|---|
| **[Decorators](decorators.md)** | `@Kotlin.*`, `@TS.*`, `@Java.*`, and `@Rust.*` decorators for renaming, external type mapping, derives/annotations, and packages/modules |
| **[Language-Specific Metadata (`@meta`)](language-metadata.md)** | Attaching scoped per-language/per-target hints (`wrap`, `context`, `routeSet`, `webSocket`, `next`, `staleTime`, feature overrides) without polluting your core API contract |
| **[Customizing Output](customizing-output.md)** | Overriding individual [Eta](https://eta.js.org) templates, writing zero-build TypeScript plugins, and adding custom features or routing styles |
| **[Architecture](architecture.md)** | The three-layer design (`core → language → framework`), `ApiIR` capabilities, helper placement, and diagnostics |
| **[Adding a Language or Library](extending.md)** | Step-by-step instructions to build a new framework target or language emitter on top of `@tspgen/core` |

---

## Maintenance & Verification

- **[Changelog](../CHANGELOG.md)** — Complete release history across all 25 packages.
- **[E2E & Conformance Testing](../e2e/README.md)** — Shared TypeSpec contracts, per-language client↔server round-trip suites, and Microsoft's `@typespec/http-specs` conformance runner.
