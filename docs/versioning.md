[← Documentation](README.md) · [Options](options.md) · [Compatibility](compatibility.md)

# Versioning (`@versioned`)

Specs using [`@typespec/versioning`](https://typespec.io/docs/libraries/versioning/reference/) can generate code for **a single version** per emit (default: the latest) or **every version side by side** with `version: all`.

Install `@typespec/versioning` next to the compiler (it is an optional peer dependency of `@tspgen/core`, loaded only when a spec imports it):

```bash
npm install -D @typespec/versioning
```

```tsp
@service @versioned(Versions) namespace PetStore;
enum Versions { v1: "2024-01-01", v2: "2024-06-01" }

model Pet {
  id: int64;
  @renamedFrom(Versions.v2, "title") name: string;
  @added(Versions.v2) age?: int32;
  @madeOptional(Versions.v2) tag?: string;
}
```

## Selecting a Version

```mermaid
flowchart LR
  SPEC["@versioned(Versions) Service"] --> OPT{"version option"}
  OPT -- "unset (default)" --> LATEST["Latest version only"]
  OPT -- "v1 or 2024-01-01" --> ONE["Single projected version"]
  OPT -- "all" --> ALL["v1/ and v2/ side by side"]
  LATEST & ONE & ALL --> WIRE["Optional api-version header/query enforcement"]
```

- Set `version` by enum member name (`v1`) or value (`"2024-01-01"`; member name wins). Omitted defaults to the **latest** version.
- Set `version: all` to emit every version in parallel; see [Every version at once](#every-version-at-once).
- Types, properties, operations, parameters, enum members, and union variants follow `@added`, `@removed`, `@renamedFrom`, `@madeOptional` / `@madeRequired`, `@typeChangedFrom`, and `@returnTypeChangedFrom` at that version; docs, routes, `@encodedName`, `@meta`, and `@Kotlin.*` / `@TS.*` / `@Java.*` / `@Rust.*` decorators are preserved. Plugins and targets receive the projected IR.
- An unknown `version` fails with `unknown-version` (listing valid versions) and **writes nothing**, leaving previous output and manifests untouched. The same holds if `@typespec/versioning` cannot be loaded (`module-load-failed`).

### Generated Version Constants

When `features.api-version` is enabled (default `true`), versioned services expose a constant (unversioned services never get one):

- **Kotlin:** `const val API_VERSION = "2024-06-01"` in `models/<pkg>/models/ApiVersionConstants.kt` (avoiding clashes with a version enum named `ApiVersion`).
- **TypeScript:** `export const API_VERSION = "2024-06-01"` in `models/index.ts` (or `types.ts` with `layout: single-file`). A generated type named `API_VERSION` fails with `api-version-name-clash`.
- **Go / Python / Java / Rust:** Exposed in the generated models package/module (`APIVersion`, `API_VERSION`, `ApiVersion.API_VERSION`, `pub const API_VERSION: &str`).

With multiple versioned services, each receives `<SERVICE>_API_VERSION` (e.g. `PET_STORE_API_VERSION`). The version enum itself is generated only if referenced by a model or parameter.

### Edge Cases & Diagnostics

- **Multiple services:** `version` applies to every versioned service (a versioned service missing that version fails with `unknown-version`). Unversioned services emit as-is. Setting `version` with no versioned services warns `unused-version`. Services pinning a library with `@useDependency` use that pinned version.
- **Generics:** Template models stay generic (`Page<T>`) when instances retain all declared properties at the selected version; otherwise they specialize per instance (`PagePet`).
- **Version conflicts:** A shared type used by two services at different versions emits once from the first service with a `version-conflict` warning.
- **Route replacements:** `@typespec/http` validates routes across all versions at once, so replacing an operation at the same verb and path (`@removed` + `@added`) triggers `@typespec/http/duplicate-operation`. Mark both `@sharedRoute`, or evolve one operation using `@returnTypeChangedFrom`, `@typeChangedFrom`, or `@added` parameters.

---

## Every version at once

```yaml
options:
  "@tspgen/kotlin":
    version: all
```

Each version is written into its own subdirectory named after the enum member (`v1/`, `v2/`) under every output directory so **multiple versions coexist cleanly in a single application**:

| Language | How Versions Stay Isolated |
|---|---|
| **Kotlin** | Package names embed the version: `com.acme.v2.models` (lowercased, punctuation → `_`, prefixed with `v` unless already `v<digit>`, e.g. `preview` → `vpreview`) |
| **TypeScript** | Directory path: import `./v1` and `./v2`. React Query keys, package names, and default Swagger UI paths (`/docs/v2`) carry the enum member name |
| **Go** | Module and package names end with the version: `modelsv2` (leading digits get an underscore: `models_2024_01_01`) |
| **Python** | Package names end with the version: `app.models_v2` (leading digits get `v`: `models_v2024_01`); place each version directory on `sys.path` |
| **Java** | Package names append `.v<version>` (e.g. `com.acme.pets.models.v2`) so multiple versions coexist on one JVM classpath |
| **Rust** | Emitted into versioned directories and module segments (`v1/`, `v2/`) so multiple versions coexist in one Cargo crate |

> [!WARNING]
> - Mount each version under its own path prefix. Only Express can dispatch multiple versions on the same path using `api-version` (mismatched versions fall through to the next router, ending in 404 if none match; missing versions return 400).
> - Version names that collide after normalization (e.g. `1.0` and `1_0`) fail with `version-name-clash` / `duplicate-version`.
> - Switching `version` to or from `all` changes output paths—delete files left at the previous location.

---

## Sending the Version on the Wire (`api-version`)

By default, clients do not send the version and servers do not check it. Configure `api-version` on client and server targets to transmit and enforce the selected version (the enum member's value, e.g. `"2024-06-01"`, or member name if valueless) in a `header` or `query` parameter:

```yaml
targets:
  - "@tspgen/kotlin-ktor-client":     { api-version: { in: header, name: X-Api-Version } }
  - "@tspgen/kotlin-ktor-server":     { api-version: { in: header, name: X-Api-Version } }
  - "@tspgen/ts-nextjs-client":       { api-version: { in: query,  name: api-version } }
  - "@tspgen/ts-express-server":      { api-version: { in: header, name: X-Api-Version } }
  - "@tspgen/go-nethttp-client":      { api-version: { in: header, name: X-Api-Version } }
  - "@tspgen/go-gin-server":          { api-version: { in: header, name: X-Api-Version } }
  - "@tspgen/python-httpx-client":    { api-version: { in: header, name: X-Api-Version } }
  - "@tspgen/java-httpclient":        { api-version: { in: header, name: X-Api-Version } }
  - "@tspgen/rust-reqwest-client":    { api-version: { in: header, name: X-Api-Version } }
```

### Client Behavior

| Language | How to Override or Omit |
|---|---|
| **Kotlin (Ktor)** | Trailing `apiVersion: String? = "2024-06-01"` constructor parameter on group clients and `<Service>ApiClient`; pass `null` to omit |
| **TypeScript (Next.js)** | `apiVersion?: string \| false` on `ClientConfig` / `ClientOptions` (and Effect wrapper); `false` sends none; overrides static `headers` |
| **Go (`net/http`)** | `Client.APIVersion` (`*string`): `nil` sends generated version, pointer to `""` sends none |
| **Python (`httpx`)** | `api_version=` argument on `Client` / `AsyncClient`; `None` sends none |
| **Java (`HttpClient` / OkHttp)** | `.apiVersion("...")` on `<Service>Client.Builder`; `null` omits it |
| **Rust (`reqwest` / `ureq`)** | `.api_version("...")` on `<Service>ClientBuilder` (defaults to generated `API_VERSION`) |

Operations that declare a parameter of the same name (case-insensitive for headers) do not get a duplicate—the operation's parameter is used instead. WebSocket operations send the version on their upgrade handshake.

### Server Behavior

| Language | Validation & Opt-Out |
|---|---|
| **Kotlin (Ktor)** | Checks every HTTP route and WebSocket handshake (400 `BadRequestException` on missing/mismatch); pass `validateApiVersion = false` to `<svc>Module(...)` or set `<Service>ApiVersionValidation` attribute to `false` |
| **TypeScript (Express)** | Checks every HTTP route and WebSocket handshake (400 `RequestValidationError`); pass `validateApiVersion: false` in router options |
| **Go (`net/http` & Gin)** | Answers 400 on missing/mismatch; pass `server.WithoutAPIVersionValidation()` to `NewHandler` / `RegisterRoutes` |
| **Python (FastAPI & Django)** | Answers 400 on missing/mismatch; pass `validate_api_version=False` |
| **Java (Spring & JAX-RS)** | Answers 400 on missing/mismatch; pass `validateApiVersion = false` to `ApiDispatcher` |
| **Rust (Axum & Actix Web)** | Answers 400 on missing/mismatch; call `.without_api_version_validation()` on `ApiDispatcher` |

> [!NOTE]
> Authentication runs before the version check in Kotlin, Express, Go, and Java, so unauthenticated requests return `401` first. Python and Rust check the version first. Express with `version: all` routes mismatched versions to the next router before authentication.
