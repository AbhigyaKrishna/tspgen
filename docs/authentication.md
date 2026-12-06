[← Documentation](README.md) · [Options](options.md) · [Compatibility](compatibility.md)

# Authentication (`@useAuth`)

Declare authentication requirements once in TypeSpec—at the service, namespace, interface, or operation level (nearest wins, including `NoAuth`)—and tspgen generates typed credential providers, automatic `onUnauthorized` 401 refresh-and-retry, custom scheme hooks, and server-side verifiers across all six languages:

```tsp
@service @useAuth(BearerAuth) namespace PetStore;
model PartnerKey is ApiKeyAuth<ApiKeyLocation.header, "X-Partner">;

@route("/pets")
interface Pets {
  @get list(): Pet[];                                                       // BearerAuth (service level)
  @get @route("/public") @useAuth(NoAuth) featured(): Pet[];                // public
  @get @route("/mine") @useAuth(BearerAuth | NoAuth) mine(): Pet[];         // optional
  @delete @useAuth(BearerAuth | PartnerKey) remove(@path petId: int64): void; // either (OR)
  @post @useAuth([BearerAuth, PartnerKey]) import(@body pets: Pet[]): void;   // both (AND)
}
```

Scheme IDs match their TypeSpec model names (`BearerAuth`, `PartnerKey`); a distinct scheme reusing an ID gets `_` appended. APIs without `@useAuth` generate no auth scaffolding.

### Request & 401 Refresh Lifecycle

```mermaid
sequenceDiagram
  autonumber
  participant C as Generated Client
  participant P as Auth Providers
  participant S as Generated Server

  C->>P: Resolve first satisfied OR alternative (all AND schemes)
  P-->>C: Credentials (Bearer / Basic / ApiKey / customAuth)
  C->>S: HTTP Request + Credentials
  alt Valid credentials
    S-->>C: 200 OK
  else 401 Unauthorized (non-streamed body)
    S-->>C: 401 + WWW-Authenticate
    C->>P: onUnauthorized() refresh hook
    P-->>C: Refreshed token (return true)
    C->>S: Retry once with fresh credentials
    S-->>C: 200 OK
  end
```

---

## Supported Schemes

| Scheme | Client Credential | Wire Format |
|---|---|---|
| `BearerAuth`, `OAuth2Auth`, `OpenIdConnectAuth` *(tokens only)* | `string` | `Authorization: Bearer <token>` |
| `BasicAuth` | `{ username, password }` / tuple | `Authorization: Basic <base64(UTF-8 username:password)>` |
| `ApiKeyAuth` | `string` | Named header, query parameter (replacing same-named param), or cookie |
| Custom HTTP schemes *(e.g. `Digest`, `Signature`)* | `customAuth` hook | Handled by user-supplied request hook (`unsupported-auth-scheme` warning on clients) |

---

## Kotlin (Ktor Server)

Each route is wrapped in `authenticate(...)` using one provider per scheme—either the scheme ID as a string (`authenticate("BearerAuth")`) or the Kotlin expression mapped in `auth-providers` (`{ BearerAuth: JWT_AUTH }` → `authenticate(JWT_AUTH)`). Routes sharing a wrapper share one `authenticate` block.

| `@useAuth` | Generated Ktor Wrapper |
|---|---|
| `A` / `A \| B` | `authenticate(pA)` / `authenticate(pA, pB)` *(first valid credential wins)* |
| `[A, B]` (`A` AND `B`) | `authenticate(pA, pB, strategy = AuthenticationStrategy.Required)` |
| `A \| B \| NoAuth` | `authenticate(pA, pB, optional = true)` |
| `[A, B] \| NoAuth` | Generated combination provider: anonymous passes; supplied credentials must satisfy the full AND clause |
| `[A, B] \| C` | Generated combination provider: both `A` and `B`, or `C` |
| `NoAuth` only, or none | None |

- `auth-providers` expressions must resolve in the routes file (use an FQN or add imports via `@meta`); blank expressions error, and unknown scheme IDs warn `unknown-auth-provider`.
- The `authenticate` `@meta` key on an operation, group, or namespace replaces the generated wrapper (`wrap` calls go inside it). Disable auth generation entirely with `features.auth: false`.
- **Compound requirements** target Ktor 3.6, generate `AuthenticationSupport.kt`, and register synthetic providers idempotently after your providers are installed. Each delegate runs in an isolated `AuthenticationContext` honoring `skipWhen`; failed compound checks return a generated `401` challenge.
- **Custom schemes** are just provider names on the Ktor server (`{ SignatureAuth: SIGNATURE_PROVIDER }`), with no `unsupported-auth-scheme` warning.

> [!WARNING]
> Do not combine `@useAuth` with a `wrap` meta that also calls `authenticate(...)`: Ktor merges nested `authenticate` blocks into a single OR set. Use the `authenticate` meta key or `features.auth: false` instead.

---

## Kotlin (Ktor Client)

Services with `@useAuth` get a `<Service>Auth` class with one `suspend () -> …` provider per scheme (turn off with `features.auth: false`):

```kotlin
val api = PetStoreApiClient(http, baseUrl, PetStoreAuth(
    bearerAuth = { tokens.access },
    partnerKey = { System.getenv("PARTNER_KEY") },
    // basicAuth = { BasicCredentials(user, password) },
    customAuth = { scheme ->
        if (scheme == "SignatureAuth") fun HttpRequestBuilder.() { header("X-Signature", sign()) } else null
    },
    onUnauthorized = { schemes, response -> tokens = refresh(); true }, // true: refresh & retry once
))
```

- Per request (or per SSE collection), the client sends the first alternative whose providers all return a non-null, non-empty value (each provider is invoked at most once per call).
- Credentials take precedence over explicit header/query parameters of the same name (warning `auth-header-conflict`).
- `onUnauthorized` fires on the first `401`; returning `true` re-resolves credentials and retries once. Streams retry before reading any event; streamed request bodies (`Flow` JSON Lines / raw uploads) and WebSockets are never retried.
- Ktor's `Auth` plugin or `defaultRequest` still work if you omit `auth`.

---

## TypeScript (Next.js Clients)

Services using supported schemes get a `<Service>Auth` type passed via `ClientConfig.auth` (grouped) or `ClientOptions.auth` (flat):

```ts
const api = createPetStoreClient({
  baseUrl: process.env.API_BASE_URL!,
  auth: {
    BearerAuth: async () => (await cookies()).get("token")?.value, // string | undefined, sync or async
    PartnerKey: () => process.env.PARTNER_KEY,
    // BasicAuth: () => ({ username, password }),
  },
  onUnauthorized: async () => {
    tokens = await refresh(tokens.refresh); // return false to skip retry
  },
  customAuth: async (scheme, request) => {
    if (scheme !== "SignatureAuth") return false;
    request.headers.set("x-signature", await sign(request.method, request.url));
  },
});
```

- Static values (`BearerAuth: "token"`) work alongside sync/async providers. Returning `undefined`, `null`, or `""` supplies no credential.
- **Precedence:** Generated credentials override configured static `headers`; per-call `RequestOptions.headers` and explicit header parameters override credentials in turn. Two credentials targeting the same header or query parameter warn `auth-header-conflict` (suppressible via `#suppress`).
- **`onUnauthorized`:** Retries at most once on `401` (including `A | NoAuth` operations, excluding `NoAuth`-only, streamed request bodies, and WebSockets).
- Uploads, React Query hooks, Effect clients, and Server Actions (`configurePetStoreActions({ auth, customAuth, onUnauthorized })`) share the same auth configuration.

> [!IMPORTANT]
> **Cookie API keys work server-side only.** `Cookie` is a forbidden browser header and `fetch` silently strips it in client code. In the browser, rely on browser cookies (`credentials: "include"` on cross-origin requests via a custom `fetch`). Also call `queryClient.clear()` on login/logout because TanStack Query keys do not include caller identity.

---

## TypeScript (Express 5 Server)

Services with `@useAuth` generate `<Service>Auth`, passed to `createPetStoreRouter(handlers, { auth })`:

```ts
const auth: PetStoreAuth = {
  BearerAuth: (token) => token === process.env.TOKEN,
  SignatureAuth: ({ req, res }) => {
    const signature = req.headers["x-signature"];
    if (signature === undefined) return undefined; // absent: NoAuth alternative may still pass
    return verify(signature);                      // true accepts, false rejects (401)
  },
};
```

Failed auth returns `401` with `WWW-Authenticate` challenges for bearer, basic, and custom HTTP schemes.

---

## Go (`net/http` & Gin)

- **Client:** One field per scheme (`BearerAuth TokenSource`, `BasicAuth BasicCredentials`, `PartnerKey TokenSource`, with `StaticToken` / `StaticBasic` helpers or per-request functions), plus `CustomAuth(req, scheme)` and `OnUnauthorized(ctx, resp)` for single-attempt 401 refresh-and-retry (excluding streamed request bodies and WebSockets).
- **Servers (`net/http` & Gin):** Pass one verifier option per scheme to `NewHandler` / `RegisterRoutes`:

```go
handler := server.NewHandler(service,
    server.WithBearerAuth(func(r *http.Request, token string) (context.Context, error) { ... }),
    server.WithPartnerKey(func(r *http.Request, key string) (context.Context, error) { ... }),
    server.WithSignatureAuth(func(r *http.Request) (context.Context, error) { ... }), // custom scheme
)
```

Returning a modified `context.Context` forwards it to the service (`nil` keeps the request context). Failures return `401` with `WWW-Authenticate` challenges; errors implementing `HTTPStatus` (like `&server.HTTPError{StatusCode: 403}`) override the status. See [Go HTTP features](go.md#http-features).

---

## Python (`httpx`, FastAPI & Django)

- **Client (`httpx`):** Pass one argument per scheme (`bearer_auth`, `api_key_auth`, `basic_auth=(user, password)`, static values or callables), plus `custom_auth(scheme, request)` and `on_unauthorized()` to retry once after a `401`.
- **Servers (FastAPI & Django):** Subclass `Authenticator` and return a principal (stored in `ctx.principals[scheme.attr]`) or `None` to reject (`401` + `WWW-Authenticate`):

```python
from petstore.models.api import Authenticator

class MyAuthenticator(Authenticator):
    def authenticate(self, scheme, credential, ctx):
        if scheme.kind == "bearer":
            return users.by_token(credential)
        if scheme.kind == "basic":
            username, password = credential
            ...
        if scheme.kind == "custom":
            return verify_signature(credential)  # credential is the raw request
```

See [Python authentication](python.md#authentication).

---

## Java (JDK `HttpClient`, OkHttp, Spring & JAX-RS)

- **Clients (`java-httpclient` & `java-okhttp-client`):** Fluent builder methods per scheme plus `.onUnauthorized(...)` and `.customAuth(...)`:

```java
PetStoreClient client = PetStoreClient.builder("https://api.example.com")
    .bearerAuth(() -> tokenStore.current())
    .onUnauthorized(() -> tokenStore.refresh())
    .build();
```

- **Servers (Spring Web MVC & JAX-RS):** Implement the functional interface `Authenticator` (returning a non-null principal or `null` to reject with `401` + `WWW-Authenticate`):

```java
Authenticator auth = (scheme, credential, ctx) -> {
    if ("bearer".equals(scheme.kind())) return tokenService.verify((String) credential);
    return null;
};
```

See [Java guide](java.md).

---

## Rust (`reqwest`, `ureq`, Axum & Actix Web)

- **Clients (`rust-reqwest-client` & `rust-ureq-client`):** Fluent builder methods per scheme plus `.on_unauthorized(...)` and `.custom_auth(...)`:

```rust
let client = PetStoreClient::builder("https://api.example.com")
    .bearer_auth("secret-token")
    .on_unauthorized(|| refresh_token())
    .build();
```

- **Servers (Axum & Actix Web):** Implement the async `Authenticator` trait (returning `Ok(true)` to accept or `Ok(false)` to reject with `401` + `WWW-Authenticate`):

```rust
#[async_trait::async_trait]
impl Authenticator for MyAuthenticator {
    async fn authenticate(&self, scheme: &AuthScheme, ctx: &mut RequestContext) -> Result<bool, ApiError> {
        Ok(scheme.kind == "bearer" && ctx.header("authorization") == Some("Bearer secret-token"))
    }
}
```

See [Rust guide](rust.md).
