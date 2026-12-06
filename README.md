<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg" />
    <img alt="tspgen — Multi-language SDK &amp; Server Emitters for TypeSpec" src="docs/assets/banner-dark.svg" width="880" />
  </picture>
</p>

<h3 align="center">One TypeSpec contract → idiomatic models, typed clients, and production servers across 5 languages.</h3>

<p align="center">
  <a href="https://github.com/AbhigyaKrishna/tspgen/actions/workflows/ci.yml"><img src="https://github.com/AbhigyaKrishna/tspgen/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/AbhigyaKrishna/tspgen/releases"><img src="https://img.shields.io/github/v/release/AbhigyaKrishna/tspgen?style=flat-square&amp;color=4f46e5" alt="Release" /></a>
  <a href="https://typespec.io"><img src="https://img.shields.io/badge/TypeSpec-1.16%2B-0284c7?style=flat-square" alt="TypeSpec 1.16+ (tested on 1.18.0)" /></a>
  <a href="docs/compatibility.md"><img src="https://img.shields.io/badge/5%20Languages-14%20Targets-7c3aed?style=flat-square" alt="5 Languages, 14 Targets" /></a>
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
├── @abhigyakrishna/tspgen-typescript/   # models/, api/, client/, react-query/, actions/, server/
├── @abhigyakrishna/tspgen-kotlin/       # models/, server/, client/ + .generated-manifest.json
├── @abhigyakrishna/tspgen-go/           # models/, client/, server/ (independent go.mod modules)
├── @abhigyakrishna/tspgen-python/       # petstore/{models,client,api}/ (Pydantic v2 + py.typed)
└── @abhigyakrishna/tspgen-java/         # com/acme/pets/{models,client,spring}/ (Java 11/17/21)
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
| **Polyglot (5 stacks)** | ✅ KT · TS · Go · Py · Java | ✅ 50+ | ✅ Polyglot | ❌ TS only | ✅ Polyglot |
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

<details>
<summary><strong>All 20 published packages</strong> (versioned in lockstep under <code>@abhigyakrishna</code>)</summary>

| Package | Layer | Role |
|---|---|---|
| `@abhigyakrishna/tspgen-core` | Core | TypeSpec → `ApiIR`, layered Eta templates, plugins, pipeline, manifest |
| `@abhigyakrishna/tspgen-kotlin` | Language | `kotlinx.serialization` models, result/error types, `@Kotlin.*` |
| `@abhigyakrishna/tspgen-kotlin-ktor-server` | Target | Ktor server — service interfaces, routing, module + StatusPages |
| `@abhigyakrishna/tspgen-kotlin-ktor-client` | Target | Ktor `HttpClient` SDK |
| `@abhigyakrishna/tspgen-typescript` | Language | Interfaces, enums, optional Zod & Effect schemas, `@TS.*` |
| `@abhigyakrishna/tspgen-ts-nextjs-client` | Target | Next.js `fetch`, Effect client, TanStack Query, Server Actions |
| `@abhigyakrishna/tspgen-ts-express-server` | Target | Express 5 handlers, routers, auth, uploads, streams, SSE, `ws` |
| `@abhigyakrishna/tspgen-go` | Language | Go models module (structs, enums, unions, tuples, XML/JSON codecs) |
| `@abhigyakrishna/tspgen-go-nethttp-client` | Target | Go `net/http` client module |
| `@abhigyakrishna/tspgen-go-nethttp-server` | Target | Go `net/http` server module |
| `@abhigyakrishna/tspgen-go-gin-server` | Target | Go Gin server module |
| `@abhigyakrishna/tspgen-python` | Language | Pydantic v2 models, tagged unions, shared HTTP runtime |
| `@abhigyakrishna/tspgen-python-httpx-client` | Target | Sync & async `httpx` client |
| `@abhigyakrishna/tspgen-python-fastapi-server` | Target | FastAPI service classes & routers |
| `@abhigyakrishna/tspgen-python-django-server` | Target | Django service classes & URL patterns |
| `@abhigyakrishna/tspgen-java` | Language | Java 11/17/21 models (Jackson/Gson), XML codecs, `@Java.*` |
| `@abhigyakrishna/tspgen-java-httpclient` | Target | JDK `java.net.http.HttpClient` SDK |
| `@abhigyakrishna/tspgen-java-okhttp-client` | Target | OkHttp client SDK |
| `@abhigyakrishna/tspgen-java-spring-server` | Target | Spring Web MVC `@RestController` + WebSockets |
| `@abhigyakrishna/tspgen-java-jaxrs-server` | Target | Jakarta REST (JAX-RS 3.1) resource & `Application` |

</details>

---

## Quick Start

**1. Configure GitHub Packages** (`.npmrc` — requires a token with `read:packages`):

```ini
@abhigyakrishna:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

**2. Install TypeSpec + your language targets:**

```bash
npm install -D @typespec/compiler @typespec/http
```

<details open>
<summary><strong>TypeScript</strong> (Next.js &amp; Express 5)</summary>

```bash
npm install -D @abhigyakrishna/tspgen-typescript @abhigyakrishna/tspgen-ts-nextjs-client @abhigyakrishna/tspgen-ts-express-server
npm install zod @tanstack/react-query react express ws
```

</details>

<details>
<summary><strong>Kotlin</strong> (Ktor Client &amp; Server)</summary>

```bash
npm install -D @abhigyakrishna/tspgen-kotlin @abhigyakrishna/tspgen-kotlin-ktor-server @abhigyakrishna/tspgen-kotlin-ktor-client
```

</details>

<details>
<summary><strong>Go</strong> (net/http &amp; Gin)</summary>

```bash
npm install -D @abhigyakrishna/tspgen-go @abhigyakrishna/tspgen-go-nethttp-client @abhigyakrishna/tspgen-go-nethttp-server @abhigyakrishna/tspgen-go-gin-server
```

</details>

<details>
<summary><strong>Python</strong> (httpx, FastAPI &amp; Django)</summary>

```bash
npm install -D @abhigyakrishna/tspgen-python @abhigyakrishna/tspgen-python-httpx-client @abhigyakrishna/tspgen-python-fastapi-server @abhigyakrishna/tspgen-python-django-server
pip install "pydantic>=2.11" httpx fastapi django
```

</details>

<details>
<summary><strong>Java</strong> (HttpClient, OkHttp, Spring &amp; JAX-RS)</summary>

```bash
npm install -D @abhigyakrishna/tspgen-java @abhigyakrishna/tspgen-java-httpclient @abhigyakrishna/tspgen-java-okhttp-client @abhigyakrishna/tspgen-java-spring-server @abhigyakrishna/tspgen-java-jaxrs-server
```

</details>

**3. Configure `tspconfig.yaml` and emit:**

```yaml
emit:
  - "@abhigyakrishna/tspgen-typescript"
  - "@abhigyakrishna/tspgen-kotlin"

options:
  "@abhigyakrishna/tspgen-typescript":
    features: { zod: true }
    targets:
      - "@abhigyakrishna/tspgen-ts-nextjs-client": { client-style: grouped }

  "@abhigyakrishna/tspgen-kotlin":
    package: com.acme.pets
    targets:
      - "@abhigyakrishna/tspgen-kotlin-ktor-server": {}
      - "@abhigyakrishna/tspgen-kotlin-ktor-client": {}
```

```bash
npx tsp compile main.tsp
```

---

## Documentation

Browse the [**Documentation Hub →**](docs/README.md):

<table>
  <tr>
    <th align="left">Language Guides</th>
    <th align="left">Protocol &amp; Feature Guides</th>
    <th align="left">Reference &amp; Internals</th>
  </tr>
  <tr>
    <td valign="top">
      <a href="docs/kotlin.md">Kotlin &amp; Ktor</a><br/>
      <a href="docs/typescript.md">TypeScript, Next.js &amp; Express</a><br/>
      <a href="docs/go.md">Go, net/http &amp; Gin</a><br/>
      <a href="docs/python.md">Python, httpx, FastAPI &amp; Django</a><br/>
      <a href="docs/java.md">Java, HttpClient, OkHttp, Spring &amp; JAX-RS</a>
    </td>
    <td valign="top">
      <a href="docs/authentication.md">Authentication (<code>@useAuth</code>)</a><br/>
      <a href="docs/uploads.md">Uploads (Multipart &amp; Files)</a><br/>
      <a href="docs/server-sent-events.md">Server-Sent Events &amp; Streams</a><br/>
      <a href="docs/pagination.md">Pagination (<code>@list</code>)</a><br/>
      <a href="docs/versioning.md">Versioning (<code>@versioned</code>)</a><br/>
      <a href="docs/type-mapping.md">Type Mapping</a>
    </td>
    <td valign="top">
      <a href="docs/options.md">Options Reference</a><br/>
      <a href="docs/compatibility.md">Implementation Compatibility Matrix</a><br/>
      <a href="docs/decorators.md">Decorators (<code>@Kotlin.*</code>, <code>@TS.*</code>, <code>@Java.*</code>)</a><br/>
      <a href="docs/language-metadata.md">Language Metadata (<code>@meta</code>)</a><br/>
      <a href="docs/customizing-output.md">Customizing Output &amp; Plugins</a><br/>
      <a href="docs/architecture.md">Architecture</a> · <a href="docs/extending.md">Extending</a><br/>
      <a href="CHANGELOG.md">Changelog</a> · <a href="e2e/README.md">E2E &amp; Conformance</a>
    </td>
  </tr>
</table>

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

Run one E2E suite after `pnpm build`: `pnpm --filter tspgen-e2e-go test` (`kotlin`, `java`, `typescript`, `python`, `conformance`). Regenerate [docs/options.md](docs/options.md) with `pnpm docs:options`.

## License

[MIT](LICENSE)
