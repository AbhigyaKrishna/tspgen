[← Back to README](../README.md) · [Documentation](../docs/README.md) · [Compatibility](../docs/compatibility.md)

# End-to-End & Conformance Tests

`spec/` owns the shared TypeSpec contracts for **all six languages** (Go, Python, Java, Rust, Kotlin, and TypeScript). Add models, operations, and feature fixtures there. Language-specific emitter metadata and options live in `config/`. Generation reads the shared sources directly without copies or forwarding entrypoints.

Each language has separate suites for the targets it supports:

| Language   | Client suite                                                                         | Server suite                           |
| ---------- | ------------------------------------------------------------------------------------ | -------------------------------------- |
| Go         | `go/client` — net/http client, models and validation                                 | `go/server` — net/http and Gin servers |
| Python     | `python/tests` — httpx clients (sync and async) against both servers                 | `python/tests` — FastAPI and Django servers |
| Java       | `java/src/test/java/e2e` — JDK `HttpClient` and OkHttp clients (Jackson and Gson)    | `java/src/test/java/e2e` — Spring Web MVC and Jakarta REST (JAX-RS) servers |
| Rust       | `rust/tests/e2e_test.rs` — async `reqwest` and blocking `ureq` clients               | `rust/tests/e2e_test.rs` — Axum 0.8 and Actix Web 4 servers            |
| Kotlin     | `kotlin/client` — Ktor client and models                                             | `kotlin/server` — Ktor server          |
| TypeScript | `typescript/client` — Next.js clients, models, Zod, Effect, hooks and Server Actions | `typescript/server` — generated Next.js client against the generated Express server |

Each suite's `generated/` directory contains its emitted target code. Go and
Kotlin keep shared model output in the language's `generated/` directory. Go's
`internal/testsupport` and Kotlin's `src/testFixtures` provide HTTP services and
assertions shared by the client and server suites. Kotlin uses separate Gradle
projects with independent test tasks and reports.

## Shared features

[`spec/features.tsp`](spec/features.tsp) is generated and exercised across all six languages (Go, Python, Java, Rust, Kotlin, and TypeScript), round-tripping generated clients against generated servers (and a local HTTP test server for the TypeScript client suite).

The contract covers constrained models, enums, encoded JSON names, timestamps,
decimals, defaults, nullability, generic pages, typed errors, escaped paths,
query/header parameters, collection bodies, discriminated inheritance, scalar
unions, and additional properties. Tests follow each emitter's supported
behavior: every language retains additional properties (TypeScript through
index signatures and Zod `.catchall`). TypeScript fills property defaults only
when `features.defaults` is enabled; the shared suite leaves it off, so defaults
remain schema documentation there. See the
[compatibility matrix](../docs/compatibility.md) for the per-language detail.

The pet-store and versioning contracts are shared across languages as well.
Other fixtures in `spec/` cover uploads, streaming, authentication, model mapping,
and target options. Import these fixtures as emitter support expands; do not
copy or independently redefine them.

`spec/package.json` declares the compiler libraries and emitters needed to compile
the central sources. Each language suite depends on that workspace package.

## Microsoft's conformance specs

`conformance/` generates every spec of the pinned `@typespec/http-specs` with all six emitters and their targets, then
compiles the Go, Java, Rust, Kotlin, and TypeScript output and imports the Python output. An error, or a warning not listed in
`conformance/allowed.json`, fails the run; so does a listed warning that no longer appears. It does not call Microsoft's
mock server.

```sh
pnpm --filter tspgen-e2e-conformance test
node e2e/conformance/run.mjs --generate-only   # skip compiling
```

## Run

From the repository root:

```sh
pnpm e2e
```

After `pnpm build`, run a single language with `pnpm --filter tspgen-e2e-go test`, `pnpm --filter tspgen-e2e-python test`,
`pnpm --filter tspgen-e2e-java test`, `pnpm --filter tspgen-e2e-rust test`, `pnpm --filter tspgen-e2e-kotlin test`, or
`pnpm --filter tspgen-e2e-typescript test`.

The Go suite also generates `spec/paging.tsp`, `spec/pet-feed.tsp` (server-sent events) and its own
[`go/spec-go/secure.tsp`](go/spec-go/secure.tsp) (bearer, basic, API-key, optional, either and both auth
requirements, multipart and file uploads and downloads, and an authenticated WebSocket), each into its own module
under `go/config/`. Every contract runs the generated net/http client against both generated servers.

Go and Kotlin also expose `test:client` and `test:server`, including generation:

```sh
pnpm --filter tspgen-e2e-go test:client
pnpm --filter tspgen-e2e-go test:server
pnpm --filter tspgen-e2e-kotlin test:client
pnpm --filter tspgen-e2e-kotlin test:server
```

For TypeScript, `pnpm --filter tspgen-e2e-typescript test` generates and runs both
suites. `generate` and `test:client` cover the client suite; `generate:server` and
`test:server` cover the server suite, which emits the Next.js client and the Express
server in one emitter run per contract (`config/server-*.yaml`, output in
`typescript/server/generated/`), serves the generated router (and, for WebSockets, an
`http.Server`) on an ephemeral port and calls every operation through the generated
client. It covers `features`, `upload-edges` (multipart, files, SSE), `pet-feed`,
`raw-streams`, `websocket`, `versioned` (both versions), `paths`, `secure` and `errors`,
and runs `features` and `upload-edges` again with `date-type: date`:

```sh
pnpm --filter tspgen-e2e-typescript generate:server
pnpm --filter tspgen-e2e-typescript test:server
```
