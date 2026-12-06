<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg" />
    <img alt="tspgen — Multi-language SDK &amp; Server Emitters for TypeSpec" src="docs/assets/banner-dark.svg" width="880" />
  </picture>
</p>

<h3 align="center">One TypeSpec contract → idiomatic models, typed clients, and production servers across 6 languages.</h3>

<p align="center">
  <a href="https://github.com/AbhigyaKrishna/tspgen/actions/workflows/ci.yml"><img src="https://github.com/AbhigyaKrishna/tspgen/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/org/tspgen"><img src="https://img.shields.io/npm/v/%40tspgen%2Fcore?style=flat-square&amp;color=cb3837&amp;label=npm" alt="npm" /></a>
  <a href="https://github.com/AbhigyaKrishna/tspgen/releases"><img src="https://img.shields.io/github/v/release/AbhigyaKrishna/tspgen?style=flat-square&amp;color=4f46e5" alt="Release" /></a>
  <a href="https://typespec.io"><img src="https://img.shields.io/badge/TypeSpec-1.16%2B-0284c7?style=flat-square" alt="TypeSpec 1.16+ (tested on 1.18.0)" /></a>
  <a href="docs/compatibility.md"><img src="https://img.shields.io/badge/6%20Languages-18%20Targets-7c3aed?style=flat-square" alt="6 Languages, 18 Targets" /></a>
  <a href="e2e/README.md#microsofts-conformance-specs"><img src="https://img.shields.io/badge/http--specs-67%20Specs-0891b2?style=flat-square" alt="67 Microsoft http-specs Conformance Specs" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-16a34a?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="#write-once-ship-everywhere">See It in Action</a> ·
  <a href="#highlights">Highlights</a> ·
  <a href="#how-tspgen-compares">Compare</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#languages--targets">Targets</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="#faq">FAQ</a>
</p>

<br/>

## Write Once. Ship Everywhere.

```tsp
import "@typespec/http";
using Http;

@service(#{ title: "Pet Store" })
@useAuth(BearerAuth)
namespace PetStore;

enum Species { dog, cat, bird: "parrot" }

model Pet {
  id: int64;
  @minLength(1) name: string;
  species: Species;
  @encodedName("application/json", "born_at") bornAt?: utcDateTime;
}

model PetPage {
  @pageItems items: Pet[];
  @continuationToken nextToken?: string;
}

@error model NotFound { @statusCode _: 404; message: string; }

@route("/pets")
interface Pets {
  @list @get list(@query @continuationToken token?: string, @query @pageSize limit?: int32): PetPage;
  @get read(@path id: int64): Pet | NotFound;
  @post create(@body pet: Pet): { @statusCode _: 201; @body body: Pet };
}
```

```console
$ npx tsp compile main.tsp
tsp-output/
├── @tspgen/typescript/   # models/, api/, client/, react-query/, actions/, server/
├── @tspgen/kotlin/       # models/, server/, client/ + .generated-manifest.json
├── @tspgen/go/           # models/, client/, server/ (independent go.mod modules)
├── @tspgen/python/       # petstore/{models,client,api}/ (Pydantic v2 + py.typed)
├── @tspgen/java/         # com/acme/pets/{models,client,spring}/ (Java 11/17/21)
└── @tspgen/rust/         # {models,reqwest_client,axum_server}/ (serde + Tokio)
```

<details open>
<summary><strong>TypeScript / Next.js &amp; Express</strong> — Typed fetch, Zod 4 / Effect 4, TanStack Query, Server Actions</summary>

```ts
const api = createPetStoreClient({
  baseUrl: process.env.API_BASE_URL!,
  auth: { BearerAuth: () => getToken() },
});

const pet = await api.pets.read({ id: 1 }, { next: { revalidate: 60, tags: ["pets"] } });
for await (const item of api.pets.listItems({ limit: 50 })) {
  console.log(item.name, item.bornAt);
}

// React Client Component — generated TanStack Query hooks & keys
const { data } = usePetsReadQuery({ id: 1 });
const create = usePetsCreateMutation({
  onSuccess: () => queryClient.invalidateQueries({ queryKey: petStoreKeys.pets.all }),
});
```

</details>

<details>
<summary><strong>Kotlin &amp; Ktor</strong> — kotlinx.serialization models, Flow pagination, Ktor client &amp; server</summary>

```kotlin
// Ktor HttpClient SDK
val api = PetStoreApiClient(httpClient, "https://api.example.com", PetStoreAuth(bearerAuth = { session.token }))
val pet: Pet = api.pets.read(id = 1L)
api.pets.listItems(limit = 50).collect { println(it.name) }

// Ktor Server — implement the generated interface, mount generated routes
class PetsServiceImpl : PetsService {
    override suspend fun read(id: Long): Pet = repo.find(id) ?: throw NotFoundException(NotFound("Not found"))
    override suspend fun list(token: String?, limit: Int?): PetPage = repo.page(token, limit)
    override suspend fun create(body: Pet): Pet = repo.save(body)
}
```

</details>

<details>
<summary><strong>Go</strong> — Standalone Go modules, Go 1.23+ range iterators, net/http &amp; Gin servers</summary>

```go
api := client.NewClient("https://api.example.com")
api.BearerAuth = client.StaticToken(os.Getenv("API_TOKEN"))

pet, err := api.PetsRead(ctx, client.PetsReadRequest{ID: 1})
for item, err := range api.PetsListItems(ctx, client.PetsListRequest{Limit: ptr(int32(50))}) {
    if err != nil { return err }
    fmt.Println(item.Name)
}
```

</details>

<details>
<summary><strong>Python</strong> — Pydantic v2 models, sync/async httpx client, FastAPI &amp; Django servers</summary>

```python
async with AsyncClient("https://api.example.com", bearer_auth=get_token) as client:
    pet = await client.pets.read(1)
    async for item in client.pets.list_items(limit=50):
        print(item.name, item.born_at)

# FastAPI server
class Pets(PetsService):
    async def read(self, ctx: RequestContext, *, id: int) -> Pet:
        pet = await db.get(id)
        if pet is None:
            raise ApiError(404, NotFound(message="Not found"))
        return pet

app = create_app(pets=Pets(), authenticator=MyAuthenticator())
```

</details>

<details>
<summary><strong>Java 11 / 17 / 21</strong> — Jackson or Gson models, JDK HttpClient / OkHttp, Spring Web MVC &amp; JAX-RS</summary>

```java
try (PetStoreClient client = PetStoreClient.builder("https://api.example.com")
        .bearerAuth(() -> tokenStore.current())
        .onUnauthorized(() -> tokenStore.refresh())
        .retryPolicy(RetryPolicy.ofMaxRetries(3))
        .build()) {
    Pet pet = client.pets().read(1L);
    for (Pet item : client.pets().listItems(50)) {
        System.out.println(item.getName());
    }
}
```

</details>

<details>
<summary><strong>Rust</strong> — serde models, exact BigInt/Decimal, reqwest / ureq clients, Axum &amp; Actix Web servers</summary>

```rust
let client = PetStoreClient::builder("https://api.example.com")
    .bearer_auth(std::env::var("API_TOKEN")?)
    .retry_policy(RetryPolicy::of_max_retries(3))
    .build();

let pet = client.pets().read(1).await?;
let items = client.pets().list_items(None, Some(50)).await?;
```

</details>

---

## Highlights

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/highlights-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/highlights-light.svg" />
    <img alt="tspgen highlights: Direct TypeSpec AST, Full-Stack 5x14, Wire-Exact Fidelity, Real-Time &amp; Binary, Production Batteries, Verified &amp; Extensible" src="docs/assets/highlights-dark.svg" width="880" />
  </picture>
</p>

---

## How tspgen Compares

| | **tspgen** | OpenAPI Generator | Kiota | Hey API / Orval | Speakeasy / Fern |
|---|---|---|---|---|---|
| **Direct TypeSpec AST** | ✅ Native | ❌ OpenAPI hop | ❌ OpenAPI hop | ❌ OpenAPI hop | ⚠️ Partial |
| **Clients + Servers** | ✅ Both | ✅ Both | ❌ Clients only | ❌ Clients only | ⚠️ Mostly clients |
| **Polyglot (6 stacks)** | ✅ KT · TS · Go · Py · Java · Rust | ✅ 50+ | ✅ Polyglot | ❌ TS only | ✅ Polyglot |
| **SSE, JSONL, Raw Streams, WS** | ✅ First-class | ❌ Limited | ⚠️ Partial | ⚠️ Partial | ⚠️ Plan-gated |
| **Template & Plugin Hooks** | ✅ Eta + TS plugins | ⚠️ Mustache | ❌ Rigid | ✅ Plugins | ⚠️ Config/Hosted |
| **100% Open Source & Local** | ✅ MIT CLI | ✅ Apache-2.0 | ✅ MIT | ✅ MIT | ❌ Commercial |

---

## Architecture & Targets

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pipeline-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/pipeline-light.svg" />
    <img alt="tspgen architecture pipeline" src="docs/assets/pipeline-dark.svg" width="880" />
  </picture>
</p>

### Languages & Targets

| Language | Models & Validation | Client Targets | Server Targets | Guide |
|---|---|---|---|---|
| **Kotlin** | `kotlinx.serialization`, sealed unions, value classes | Ktor `HttpClient` | Ktor Server (`dsl` / `resources`) | [Kotlin →](docs/kotlin.md) |
| **TypeScript** | Interfaces, **Zod 4** & **Effect 4** schemas | Next.js `fetch`, TanStack Query, Server Actions, Effect | Express 5 (`ws` WebSockets) | [TypeScript →](docs/typescript.md) |
| **Go** | Standalone Go modules, `validator/v10` tags | `net/http` | `net/http` · Gin | [Go →](docs/go.md) |
| **Python** | Pydantic v2, tagged unions, exact `Decimal` | `httpx` (sync & async) | FastAPI · Django | [Python →](docs/python.md) |
| **Java** | Java 11/17/21, **Jackson 2** or **Gson** | JDK `HttpClient` · OkHttp | Spring Web MVC · Jakarta REST | [Java →](docs/java.md) |
| **Rust** | `serde` / `serde_json`, exact `BigInt`/`Decimal`, auto-`Box` cycles | `reqwest` (async) · `ureq` (sync) | Axum 0.8 · Actix Web 4 | [Rust →](docs/rust.md) |

<details>
<summary><strong>All 25 published npm packages</strong> (versioned in lockstep under <a href="https://www.npmjs.com/org/tspgen"><code>@tspgen</code></a>)</summary>

| Package | Layer | Role |
|---|---|---|
| [`@tspgen/core`](https://www.npmjs.com/package/@tspgen/core) | Core | TypeSpec → `ApiIR`, layered Eta templates, plugins, pipeline, manifest |
| [`@tspgen/kotlin`](https://www.npmjs.com/package/@tspgen/kotlin) | Language | `kotlinx.serialization` models, result/error types, `@Kotlin.*` |
| [`@tspgen/kotlin-ktor-server`](https://www.npmjs.com/package/@tspgen/kotlin-ktor-server) | Target | Ktor server — service interfaces, routing, module + StatusPages |
| [`@tspgen/kotlin-ktor-client`](https://www.npmjs.com/package/@tspgen/kotlin-ktor-client) | Target | Ktor `HttpClient` SDK |
| [`@tspgen/typescript`](https://www.npmjs.com/package/@tspgen/typescript) | Language | Interfaces, enums, optional Zod & Effect schemas, `@TS.*` |
| [`@tspgen/ts-nextjs-client`](https://www.npmjs.com/package/@tspgen/ts-nextjs-client) | Target | Next.js `fetch`, Effect client, TanStack Query, Server Actions |
| [`@tspgen/ts-express-server`](https://www.npmjs.com/package/@tspgen/ts-express-server) | Target | Express 5 handlers, routers, auth, uploads, streams, SSE, `ws` |
| [`@tspgen/go`](https://www.npmjs.com/package/@tspgen/go) | Language | Go models module (structs, enums, unions, tuples, XML/JSON codecs) |
| [`@tspgen/go-nethttp-client`](https://www.npmjs.com/package/@tspgen/go-nethttp-client) | Target | Go `net/http` client module |
| [`@tspgen/go-nethttp-server`](https://www.npmjs.com/package/@tspgen/go-nethttp-server) | Target | Go `net/http` server module |
| [`@tspgen/go-gin-server`](https://www.npmjs.com/package/@tspgen/go-gin-server) | Target | Go Gin server module |
| [`@tspgen/python`](https://www.npmjs.com/package/@tspgen/python) | Language | Pydantic v2 models, tagged unions, shared HTTP runtime |
| [`@tspgen/python-httpx-client`](https://www.npmjs.com/package/@tspgen/python-httpx-client) | Target | Sync & async `httpx` client |
| [`@tspgen/python-fastapi-server`](https://www.npmjs.com/package/@tspgen/python-fastapi-server) | Target | FastAPI service classes & routers |
| [`@tspgen/python-django-server`](https://www.npmjs.com/package/@tspgen/python-django-server) | Target | Django service classes & URL patterns |
| [`@tspgen/java`](https://www.npmjs.com/package/@tspgen/java) | Language | Java 11/17/21 models (Jackson/Gson), XML codecs, `@Java.*` |
| [`@tspgen/java-httpclient`](https://www.npmjs.com/package/@tspgen/java-httpclient) | Target | JDK `java.net.http.HttpClient` SDK |
| [`@tspgen/java-okhttp-client`](https://www.npmjs.com/package/@tspgen/java-okhttp-client) | Target | OkHttp client SDK |
| [`@tspgen/java-spring-server`](https://www.npmjs.com/package/@tspgen/java-spring-server) | Target | Spring Web MVC `@RestController` + WebSockets |
| [`@tspgen/java-jaxrs-server`](https://www.npmjs.com/package/@tspgen/java-jaxrs-server) | Target | Jakarta REST (JAX-RS 3.1) resource & `Application` |
| [`@tspgen/rust`](https://www.npmjs.com/package/@tspgen/rust) | Language | Rust `serde` models, exact `BigInt`/`Decimal`, XML codecs, `@Rust.*` |
| [`@tspgen/rust-reqwest-client`](https://www.npmjs.com/package/@tspgen/rust-reqwest-client) | Target | Async `reqwest` (Tokio/Hyper) HTTP + WebSocket SDK |
| [`@tspgen/rust-ureq-client`](https://www.npmjs.com/package/@tspgen/rust-ureq-client) | Target | Blocking `ureq` 3 HTTP client SDK |
| [`@tspgen/rust-axum-server`](https://www.npmjs.com/package/@tspgen/rust-axum-server) | Target | Axum 0.8 async HTTP + WebSocket server |
| [`@tspgen/rust-actix-server`](https://www.npmjs.com/package/@tspgen/rust-actix-server) | Target | Actix Web 4 async HTTP server |

</details>

---

## Quick Start

**1. Install TypeSpec + your language targets:**

```bash
npm install -D @typespec/compiler @typespec/http
```

<details open>
<summary><strong>TypeScript</strong> (Next.js &amp; Express 5)</summary>

```bash
npm install -D @tspgen/typescript @tspgen/ts-nextjs-client @tspgen/ts-express-server
npm install zod @tanstack/react-query react express ws
```

</details>

<details>
<summary><strong>Kotlin</strong> (Ktor Client &amp; Server)</summary>

```bash
npm install -D @tspgen/kotlin @tspgen/kotlin-ktor-server @tspgen/kotlin-ktor-client
```

</details>

<details>
<summary><strong>Go</strong> (net/http &amp; Gin)</summary>

```bash
npm install -D @tspgen/go @tspgen/go-nethttp-client @tspgen/go-nethttp-server @tspgen/go-gin-server
```

</details>

<details>
<summary><strong>Python</strong> (httpx, FastAPI &amp; Django)</summary>

```bash
npm install -D @tspgen/python @tspgen/python-httpx-client @tspgen/python-fastapi-server @tspgen/python-django-server
pip install "pydantic>=2.11" httpx fastapi django
```

</details>

<details>
<summary><strong>Java</strong> (HttpClient, OkHttp, Spring &amp; JAX-RS)</summary>

```bash
npm install -D @tspgen/java @tspgen/java-httpclient @tspgen/java-okhttp-client @tspgen/java-spring-server @tspgen/java-jaxrs-server
```

</details>

<details>
<summary><strong>Rust</strong> (reqwest, ureq, Axum &amp; Actix Web)</summary>

```bash
npm install -D @tspgen/rust @tspgen/rust-reqwest-client @tspgen/rust-ureq-client @tspgen/rust-axum-server @tspgen/rust-actix-server
```

</details>

**2. Configure `tspconfig.yaml` and emit:**

```yaml
emit:
  - "@tspgen/typescript"
  - "@tspgen/kotlin"

options:
  "@tspgen/typescript":
    features: { zod: true }
    targets:
      - "@tspgen/ts-nextjs-client": { client-style: grouped }

  "@tspgen/kotlin":
    package: com.acme.pets
    targets:
      - "@tspgen/kotlin-ktor-server": {}
      - "@tspgen/kotlin-ktor-client": {}
```

```bash
npx tsp compile main.tsp
```

---

## FAQ

<details>
<summary><strong>Why compile directly from TypeSpec instead of OpenAPI?</strong></summary>

OpenAPI drops generics (`Page<T>`), typed `SSEStream<Events>`, `JsonlStream`, raw `HttpStream`, `@versioned` timelines, `@list` semantics, exact numeric scalars, and `@meta` hints. Direct AST compilation preserves all of them without vendor-extension hacks.

</details>

<details>
<summary><strong>Will re-running <code>tsp compile</code> overwrite my hand-written code?</strong></summary>

No. Servers emit service interfaces and wiring; your implementations live outside generated files. Every output directory tracks `.generated-manifest.json`, deleting only stale generated files.

</details>

<details>
<summary><strong>Can I generate only models, only a client, or only a server?</strong></summary>

Yes. Each language emitter generates models standalone, and targets are opt-in under `targets:`. Route models and each target anywhere via `models-output-dir` and `output-dir`.

</details>

<details>
<summary><strong>Can I customize output without forking?</strong></summary>

Yes. Override any individual [Eta](https://eta.js.org) partial with `template-dir`, or load zero-build TypeScript plugins via `plugins:`. See [Customizing output](docs/customizing-output.md).

</details>

<details>
<summary><strong>Does tspgen honor TCGC decorators (<code>@azure-tools/typespec-client-generator-core</code>, e.g. <code>@clientName</code>)?</strong></summary>

No—by design. TCGC is client-only and oriented around Azure SDK conventions, whereas `tspgen` generates both clients and servers from one contract without coupling to Azure packages. Use [`@Kotlin.*` / `@TS.*` / `@Java.*`](docs/decorators.md) and [`@meta`](docs/language-metadata.md) (which can be applied in separate `@@` augment files just like a TCGC `client.tsp`). Unknown decorators—including TCGC ones—are still preserved on `ApiIR`, so a lightweight [plugin](docs/customizing-output.md) can read `@clientName` if you are migrating an existing TCGC spec.

</details>

<details>
<summary><strong>Why Eta templates instead of Alloy / <code>@typespec/emitter-framework</code>?</strong></summary>

`@typespec/emitter-framework` and Alloy are well-suited to JSX/TSX-based generation in Alloy-supported languages, but `tspgen` targets five full stacks (Kotlin, TypeScript, Go, Python, and Java) and makes end-user template overrides a first-class feature. Compiling to a shared `ApiIR` and rendering through layered [Eta](https://eta.js.org) templates lets teams override any single partial via `template-dir`—or hook the IR with a zero-build plugin—without learning TSX or maintaining a JSX build step, while still keeping uniform multi-language coverage across clients and servers.

</details>

---

## Development

```bash
pnpm install
pnpm check       # build, typecheck, oxlint, oxfmt
pnpm test        # 208 unit & emitter test suites (vitest)
pnpm e2e         # 5-language HTTP round-trip E2E + 67 Microsoft http-specs conformance specs
```

| Requirement | Needed For |
|---|---|
| Node 24+ & pnpm 12 | Build, lint, unit tests |
| JDK 17+ | Kotlin & Java E2E (`JAVA_TOOL_OPTIONS=-Djava.net.preferIPv4Stack=true` if IPv6 blocks Gradle) |
| Go 1.27+ & C compiler | Go E2E (`-race` detector) |
| [uv](https://docs.astral.sh/uv/) | Python E2E (managed Python 3.13 + pytest) |
| Rust & Cargo (stable) | Rust E2E (`cargo test`) & conformance |

Run one E2E suite after `pnpm build`: `pnpm --filter tspgen-e2e-go test` (`kotlin`, `java`, `typescript`, `python`, `rust`, `conformance`). Regenerate [docs/options.md](docs/options.md) with `pnpm docs:options`.

## License

[MIT](LICENSE)
