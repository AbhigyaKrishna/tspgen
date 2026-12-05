# tspgen — multi-language SDK emitters for TypeSpec

Generate models, server stubs and typed clients from one [TypeSpec](https://typespec.io) definition.
The core is language-neutral; languages and server/client libraries plug in as separate packages.

| Package | Role |
|---|---|
| `@abhigyakrishna/tspgen-core` | TypeSpec → language-neutral IR, layered Eta templates, plugin API, pipeline, output manifest |
| `@abhigyakrishna/tspgen-kotlin` | The TypeSpec emitter for Kotlin: kotlinx.serialization models, result/error types, `@Kotlin.*` decorators |
| `@abhigyakrishna/tspgen-kotlin-ktor-server` | Target: Ktor server — service interfaces, routing, module with JSON + StatusPages |
| `@abhigyakrishna/tspgen-kotlin-ktor-client` | Target: Ktor `HttpClient` SDK |
| `@abhigyakrishna/tspgen-typescript` | The TypeSpec emitter for TypeScript: interfaces, literal-union enums, optional Zod and Effect schemas, result/error types, `@TS.*` decorators |
| `@abhigyakrishna/tspgen-ts-nextjs-client` | Target: Next.js client SDK — typed `fetch` client, optional Effect client, TanStack Query hooks, Server Actions |
| `@abhigyakrishna/tspgen-ts-express-server` | Target: Express 5 server — handler interfaces, routers, auth verifiers, uploads, streams, SSE and `ws` WebSockets; validation with the generated zod or Effect schemas |
| `@abhigyakrishna/tspgen-go` | Go emitter: JSON models (structs, enums, union, tuple and string-encoded codecs) in their own Go module |
| `@abhigyakrishna/tspgen-go-nethttp-client` | Target: Go `net/http` client in its own module — auth, uploads, streams, SSE, pagination, WebSockets |
| `@abhigyakrishna/tspgen-go-nethttp-server` | Target: Go `net/http` server in its own module — service interfaces, auth verifiers, uploads, streams, SSE, WebSockets |
| `@abhigyakrishna/tspgen-go-gin-server` | Target: Gin server in its own module, with service interfaces and route registration |
| `@abhigyakrishna/tspgen-python` | Python emitter: Pydantic v2 models, enums and tagged unions, plus the HTTP operation tables and runtime the Python targets share |
| `@abhigyakrishna/tspgen-python-httpx-client` | Target: httpx client, sync and async — auth, uploads, files, streams, SSE, pagination, WebSockets |
| `@abhigyakrishna/tspgen-python-fastapi-server` | Target: FastAPI server — abstract service classes, routers, auth, uploads, streams, SSE, WebSockets |
| `@abhigyakrishna/tspgen-python-django-server` | Target: Django server — abstract service classes, URL patterns, auth, uploads, streams, SSE |
| `@abhigyakrishna/tspgen-java` | Java emitter: models, enums, sealed/untagged unions, tuples, XML codecs and shared runtime (`java-version: 11\|17\|21`, `serializer: jackson\|gson`, `@Java.*` decorators) |
| `@abhigyakrishna/tspgen-java-httpclient` | Target: JDK `java.net.http.HttpClient` SDK — auth, uploads, streams, SSE, pagination, WebSockets, retries |
| `@abhigyakrishna/tspgen-java-okhttp-client` | Target: OkHttp client SDK — auth, uploads, streams, SSE, pagination, WebSockets, retries |
| `@abhigyakrishna/tspgen-java-spring-server` | Target: Spring Web MVC server — service interfaces, `@RestController`, auth, uploads, streams, SSE, WebSockets |
| `@abhigyakrishna/tspgen-java-jaxrs-server` | Target: Jakarta REST (JAX-RS 3.1) server — service interfaces, `@Path` resource and `Application`, auth, uploads, streams, SSE |

## Usage

The packages are published to GitHub Packages, not the public npm registry. Point the `@abhigyakrishna` scope at it
and authenticate with a GitHub token that has the `read:packages` scope (GitHub Packages requires a token even for
public packages). In your project's `.npmrc`:

```ini
@abhigyakrishna:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

Then install the emitters and targets you need:

```bash
npm install -D @typespec/compiler @typespec/http @abhigyakrishna/tspgen-kotlin \
  @abhigyakrishna/tspgen-kotlin-ktor-server @abhigyakrishna/tspgen-kotlin-ktor-client
# TypeScript: the emitters, plus the generated code's runtime dependencies (zod with features.zod; TanStack Query
# and React for the query hooks)
npm install -D @abhigyakrishna/tspgen-typescript @abhigyakrishna/tspgen-ts-nextjs-client
npm install zod @tanstack/react-query react
# Express server target (generated code needs express 5)
npm install -D @abhigyakrishna/tspgen-ts-express-server && npm install express ws   # ws only for WebSocket operations
# Python: the emitter and its targets (generated code needs pydantic>=2.11 and httpx / fastapi / django)
npm install -D @abhigyakrishna/tspgen-python @abhigyakrishna/tspgen-python-httpx-client \
  @abhigyakrishna/tspgen-python-fastapi-server @abhigyakrishna/tspgen-python-django-server
# Java: the emitter and its targets (Jackson or Gson, JDK HttpClient / OkHttp / Spring Web MVC / Jakarta REST)
npm install -D @abhigyakrishna/tspgen-java @abhigyakrishna/tspgen-java-httpclient \
  @abhigyakrishna/tspgen-java-okhttp-client @abhigyakrishna/tspgen-java-spring-server \
  @abhigyakrishna/tspgen-java-jaxrs-server
```

## Documentation

| Guide | Contents |
|---|---|
| [Architecture](docs/architecture.md) | Core, language and framework layers; where helpers and diagnostics live |
| [Implementation compatibility](docs/compatibility.md) | TypeSpec feature support across Kotlin, TypeScript, Go and Python, target differences, limits and implementation evidence |
| [Kotlin](docs/kotlin.md) | `tspconfig.yaml`, packages, output layout, generics, date/time, sealed unions, Ktor server and client |
| [TypeScript / Next.js](docs/typescript.md) | Models, zod schemas, grouped and flat Next.js clients, TanStack Query, Server Actions, Express server |
| [Go](docs/go.md) | Models, `net/http` client and server, Gin server |
| [Python](docs/python.md) | Pydantic models, httpx client, FastAPI and Django servers |
| [Java](docs/java.md) | Models (Java 11/17/21, Jackson or Gson), JDK `HttpClient` and OkHttp clients, Spring Web MVC and Jakarta REST servers |
| [Options reference](docs/options.md) | Every emitter and target option, with kinds and defaults |
| [Uploads](docs/uploads.md) | Multipart and file bodies |
| [Authentication](docs/authentication.md) | `@useAuth` |
| [Versioning](docs/versioning.md) | `@versioned` services, one version or all of them |
| [Server-sent events](docs/server-sent-events.md) | `text/event-stream` responses and `@events` unions |
| [Pagination](docs/pagination.md) | `@list` operations: page and item iterators, infinite queries |
| [Type mapping](docs/type-mapping.md) | TypeSpec → Kotlin / TypeScript / Go / Python types |
| [Decorators](docs/decorators.md) | `@Kotlin.*` and `@TS.*` decorators |
| [Language-specific metadata](docs/language-metadata.md) | `@meta` |
| [Customizing output](docs/customizing-output.md) | Templates, plugins, naming |
| [Adding a language or library](docs/extending.md) | Writing targets and language emitters |
| [Upgrading](docs/upgrading.md) | Breaking changes by version |

## Development

```bash
pnpm install
pnpm test        # build all packages, run unit + emitter tests (vitest)
pnpm e2e         # client/server suites for every language, then Microsoft's conformance specs
```

The e2e build needs JDK 17+, Go 1.27+ (with a C compiler for the Go race detector) and [uv](https://docs.astral.sh/uv/)
(the Python suite runs pytest in a uv-managed Python 3.13 environment; unit tests use `TSPGEN_PYTHON` or create
`.vitest/python` with uv, and skip their Python runtime checks when neither is available).
The Go suite generates models and a client (pet store, paging, server-sent event, and a Go-specific auth, upload and WebSocket spec), then exercises both
net/http and Gin servers over real HTTP.
Suites import their TypeSpec contracts from [`e2e/spec`](e2e/spec) (Go adds [`e2e/go/spec-go`](e2e/go/spec-go)); see the
[e2e guide](e2e/README.md) for the shared feature contract and coverage.
After `pnpm build`, run it alone with `pnpm --filter tspgen-e2e-go test`.
If Gradle cannot download over IPv6 on your network, run
`JAVA_TOOL_OPTIONS=-Djava.net.preferIPv4Stack=true pnpm e2e`.

## License

[MIT](LICENSE)
