# Authentication (`@useAuth`)

```tsp
@service @useAuth(BearerAuth) namespace PetStore;
model PartnerKey is ApiKeyAuth<ApiKeyLocation.header, "X-Partner">;

@route("/pets") interface Pets {
  @get list(): Pet[];                                          // BearerAuth (service level)
  @get @route("/public") @useAuth(NoAuth) featured(): Pet[];   // public
  @get @route("/mine") @useAuth(BearerAuth | NoAuth) mine(): Pet[];   // optional
  @delete @useAuth(BearerAuth | PartnerKey) remove(@path petId: int64): void;
  @post @useAuth([BearerAuth, PartnerKey]) import(@body pets: Pet[]): void;   // both
}
```

`@useAuth` on the service namespace, an enclosing namespace, an interface or an operation applies; the nearest
one wins (`NoAuth` included). Scheme ids are the scheme models' names (`BearerAuth`, `PartnerKey`); a different
scheme reusing an id (two inline `ApiKeyAuth<…>` instances) gets `_` appended, as in TypeSpec's OpenAPI output.
APIs without `@useAuth` generate exactly what they did before.

**Ktor server.** Each route is wrapped in `authenticate(...)` naming one provider per scheme — the scheme id as a
string (`authenticate("BearerAuth")`), or the Kotlin expression mapped in `auth-providers`
(`{ BearerAuth: JWT_AUTH }` → `authenticate(JWT_AUTH)`; the expression must resolve in the routes file: use a
fully qualified name or add its import with the `imports` meta key; a blank one is an error, and a key naming no
scheme id warns `unknown-auth-provider` — mind the `_` of renamed ids). Install Ktor `Authentication` with
providers of those names. Routes with the same wrapper share one block.

| `@useAuth` | Generated wrapper |
|---|---|
| `A` / `A \| B` | `authenticate(pA)` / `authenticate(pA, pB)` (the first valid credential wins; the others aren't checked) |
| `[A, B]` (A & B) | `authenticate(pA, pB, strategy = AuthenticationStrategy.Required)` |
| `A \| B \| NoAuth` | `authenticate(pA, pB, optional = true)`: anonymous calls pass; otherwise the first valid credential wins |
| `[A, B] \| NoAuth` | generated combination provider: anonymous calls pass, supplied credentials must satisfy the complete AND clause |
| `NoAuth` only, or none | none |
| `[A, B] \| C` | generated combination provider: both A and B, or C; partial AND success cannot authorize a call |

Nested `authenticate` blocks are not used for `A & B`: Ktor collects the providers of nested blocks into one
set, each with its block's strategy, so two default (first-successful) blocks accept either credential. For the
same reason, don't combine `@useAuth` with a `wrap` that calls `authenticate(...)` (the house-style pattern):
the route would accept either provider — use the `authenticate` meta key or `features.auth: false` instead. The `authenticate` meta key on an operation
or group replaces the generated wrapper; `wrap` wrappers go inside it. An `authenticate` key inherited from a namespace or
group replaces the wrapper of an operation with its own `@useAuth` too, so it can loosen (or tighten) that
operation's auth. `features.auth: false` turns generation off. The Ktor client generates credentials from
`@useAuth`, see below.

Compound requirements target Ktor 3.6 and generate `AuthenticationSupport.kt` and register synthetic providers after your
providers have been installed. Each delegate is evaluated in an isolated `AuthenticationContext` and
`skipWhen` is honored. One principal per accepted provider is copied to the call under that provider's
configured name. Ktor does not expose public enumeration of a provider's principals or native challenges;
providers producing several principals should use an application-owned wrapper. Failed compound
requirements use a generated 401 challenge rather than replaying native provider challenge bodies.
Registration is idempotent and missing providers fail at route installation.

Any scheme, including ones the clients cannot send themselves (an http `Digest` or `Signature` scheme), is just a
provider name to the Ktor server: install a provider under the scheme id, or map the id to your provider's name with
`auth-providers` (`{ SignatureAuth: SIGNATURE_PROVIDER }` → `authenticate(SIGNATURE_PROVIDER, "BearerAuth")`). The
server emits no `unsupported-auth-scheme` warning.

**Next.js clients.** A service using schemes the client can send gets a `<Service>Auth` type of credential
providers, keyed by scheme id (quoted when not an identifier), passed as `auth` in the grouped client's
`ClientConfig` (`createPetStoreClient({ baseUrl, auth })`, `configurePetStoreActions({ auth })`) or the flat
client's `ClientOptions` (`new PetStoreClient({ baseUrl, auth })`):

```ts
const api = createPetStoreClient({
  baseUrl: process.env.API_BASE_URL!,
  auth: {
    BearerAuth: async () => (await cookies()).get("token")?.value,   // string | undefined, sync or async
    PartnerKey: () => process.env.PARTNER_KEY,
    // BasicAuth: () => ({ username, password }),
  },
});
```

| Scheme | Provider returns | Sent as |
|---|---|---|
| http `Bearer`, `OAuth2Auth`, `OpenIdConnectAuth` (tokens only, no flows) | `string` | `Authorization: Bearer <token>` |
| http `Basic` | `{ username, password }` | `Authorization: Basic <base64 of UTF-8 username:password>` |
| `ApiKeyAuth` | `string` | the named header, query parameter (replacing a same-named one) or cookie (joined with the operation's cookie parameters and a configured `cookie` header; **server-side only**, see below) |

A provider returning `undefined`, `null` or `""` supplies no credential. Instead of a provider, a member may be a
static value (`BearerAuth: "token"`, `BasicAuth: { username, password }`); providers are called for every request
that needs them (sync or async), so a rotating token is read fresh each time.

**Refresh on 401.** `onUnauthorized` in `ClientConfig` / `ClientOptions` is called when a request of an operation
with `@useAuth` answers 401, with `{ response, method, url, schemes }` (`schemes`: the ids of the alternative that
was sent, empty when none was). Unless it resolves `false`, the request is sent once more with credentials resolved
again (providers are called again), so a hook that refreshes the token the provider returns is enough:

```ts
const api = createPetStoreClient({
  baseUrl,
  auth: { BearerAuth: () => tokens.access },
  onUnauthorized: async () => { tokens = await refresh(tokens.refresh); },   // return false to skip the retry
});
```

The retry happens at most once per call: a second 401 is returned (or thrown) as usual, and the hook is not called
again. Requests with streamed bodies (JSON Lines and raw stream uploads, whose iterable or `ReadableStream` cannot be
read twice) are never retried; JSON, multipart, file and binary bodies are rebuilt and resent. The hook runs for every
401 response, including operations whose credentials are optional (`A | NoAuth`); NoAuth-only operations are not
retried. WebSockets are not retried (a refused handshake surfaces as a socket error).

**Custom schemes.** Schemes the client cannot send itself (http schemes other than `Bearer`/`Basic`, such as `Digest`
or a signature scheme) warn `unsupported-auth-scheme`, pointing at the hook, and are kept in the operations'
alternatives as `{ id, kind: "custom" }`. `customAuth` supplies them:

```ts
const api = createPetStoreClient({
  baseUrl,
  customAuth: async (scheme, request) => {
    if (scheme !== "SignatureAuth") return false;            // false: no credential, try the next alternative
    request.headers.set("x-signature", await sign(request.method, request.url));
    // request.query.set(...) adds query parameters
  },
});
```

The hook gets the scheme id and `{ method, url, headers, query }`: the request's method and URL (with its query
parameters, before credentials), and fresh `Headers` / `URLSearchParams` whose entries are sent like other credentials
(overriding configured headers; per-call headers override them). It is called at most once per scheme and request, and
only when an alternative needs it; without `customAuth`, alternatives needing a custom scheme are never satisfied (as
before). It cannot see the body.

**Cookie API keys only work server-side.** `Cookie` is a forbidden request header: browsers silently drop it from
`fetch`, so an `ApiKeyAuth` in a cookie is only sent from server code (Server Components, Route Handlers, Server
Actions, plain Node). In the browser, rely on the browser's own cookies instead: same-origin requests carry them,
cross-origin ones need a custom `fetch` with `credentials: "include"` (and a CORS setup allowing credentials):

```ts
const api = createPetStoreClient({ baseUrl: "/api", fetch: (input, init) => fetch(input, { ...init, credentials: "include" }) });
```

Each operation carries its alternatives (`auth: [[{ id: "BearerAuth", kind: "bearer" }], …]` in the request
spec); per request the client sends the first alternative whose providers all return a value (each provider is
called at most once per request). When none does, or the operation is `NoAuth` only, no credentials are added
and the server decides (an optional operation, `A | NoAuth`, still sends `A` when available). Credentials override
the configured `headers` (so they win over a configured `Authorization`); per-call `RequestOptions.headers` (both
clients) and header parameters (grouped client) override credentials in turn — unlike the Ktor client, where a
credential wins over a header parameter of the same name. Uploads, React Query hooks and
Server Actions go through the same client (`configurePetStoreActions({ auth, customAuth, onUnauthorized })`), as does the Effect
companion. An alternative sending two credentials as the same header (compared
case-insensitively: `[BearerAuth, BasicAuth]`, or a bearer token with an API key header named `Authorization`)
warns `auth-header-conflict`, naming the operation and header; only the last credential is sent. An API key sent
in the query under the name of one of the operation's query parameters replaces that parameter's value and warns
`auth-header-conflict` too. The warning is core's (`@abhigyakrishna/tspgen-core/auth-header-conflict`, the same for
both clients) and targets the operation, so `#suppress` on it silences it.

`ClientConfig` and `ClientOptions` default to an untyped `auth` (`object`): a service without schemes the client
can send, and group classes constructed directly (`new PetsClient(config)`), accept any `auth`, which then has no
effect. React Query keys don't include the caller's identity, so clear the `QueryClient` (`queryClient.clear()`)
on login and logout to avoid serving one user's cached data to the next. Path parameters are escaped with
`encodeURIComponent`, which leaves `.` and `..` as they are; URL parsing then resolves such a segment as a dot
segment (`/pets/..` → `/`), so validate path values that may be `.` or `..` (this applies with or without auth).

**Ktor client.** A service using schemes the client can send gets a `<Service>Auth` class with one provider per
scheme, named after the camel-cased scheme id, passed to the API client (`features.auth: false` turns this off):

```kotlin
val api = PetStoreApiClient(http, baseUrl, PetStoreAuth(
    bearerAuth = { session.token },                            // suspend () -> String?
    partnerKey = { System.getenv("PARTNER_KEY") },
    // basicAuth = { BasicCredentials(user, password) },
))
```

Per request (per collection for event streams) the client sends the first alternative whose providers all return a
value (`null` and `""` are none; each provider is called at most once); `NoAuth`, or no satisfied alternative, sends
nothing and the server decides. Bearer/OAuth2/OpenID Connect tokens go in `Authorization: Bearer`, Basic in
`Authorization: Basic` (UTF-8, base64), API keys in their header, query parameter (replacing a same-named one) or
cookie. A credential replaces a header or query parameter of the same name (warning `auth-header-conflict`): in
the Ktor client credentials take precedence over an explicit header parameter, whereas the TypeScript clients let
per-call headers override credentials. Ktor's `Auth` plugin or
`defaultRequest` still work: pass no `auth`. Combined with generated credentials, the `Auth` plugin's bearer or
basic provider sets `Authorization` itself, replacing the generated one, while a `defaultRequest` header is added
next to it, so both `Authorization` values are sent.

The Ktor client takes the same hooks as the TypeScript clients, as the last two `<Service>Auth` parameters (named
`customAuth2`, … if a scheme's provider already takes the name):

```kotlin
val api = PetStoreApiClient(http, baseUrl, PetStoreAuth(
    bearerAuth = { tokens.access },                          // called per request; { "static" } for a fixed token
    customAuth = { scheme ->                                 // suspend (String) -> (HttpRequestBuilder.() -> Unit)?
        if (scheme == "SignatureAuth") fun HttpRequestBuilder.() { header("X-Signature", sign()) } else null
    },
    onUnauthorized = { schemes, response -> tokens = refresh(); true },   // true: resend once
))
```

`customAuth` returns what to apply to the request (called in the request builder, after parameters, so it sees the
method, URL and headers) or `null` when it has no credential for that scheme; alternatives needing a custom scheme are
never satisfied without it. `onUnauthorized` is called on the first 401 of a call (`schemes`: the ids sent); `true`
resolves the credentials again and resends the request once, `false` returns the 401 as an `ApiException`. Streams
retry before reading any event, which is when their status is known. Streamed request bodies (`Flow`/channel JSON
Lines and raw stream uploads) and WebSockets are not retried.

**Express server.** A service using `@useAuth` gets `<Service>Auth`, one verifier per scheme, passed as
`createPetStoreRouter(handlers, { auth })` (see [typescript.md](typescript.md)). Schemes the server cannot read itself
(http schemes other than `Bearer`/`Basic`) warn `unsupported-auth-scheme` and get an optional `CustomAuthVerifier`
member that reads the request itself:

```ts
const auth: PetStoreAuth = {
  BearerAuth: (token) => token === process.env.TOKEN,
  SignatureAuth: ({ req, res }) => {
    const signature = req.headers["x-signature"];
    if (signature === undefined) return undefined;          // not sent: a NoAuth alternative may still admit the call
    return verify(signature);                               // true accepts, false rejects (401)
  },
};
```

The custom scheme takes part in the alternatives like any other (OR of ANDs, NoAuth admitting calls that present no
credential). Without its verifier an alternative needing it fails, so the remaining alternatives decide; an operation
requiring only custom schemes answers 401. A 401 challenges with `WWW-Authenticate` for bearer, basic and custom http
schemes (`Signature`). A service whose schemes are all custom makes `auth` optional.

**Go.** The net/http client gets a field per scheme (`BearerAuth TokenSource`, `BasicAuth BasicCredentials`, `PartnerKey
TokenSource`, … with `StaticToken`/`StaticBasic` helpers or per-request functions), `CustomAuth(req, scheme)` for custom
http schemes and `OnUnauthorized(ctx, resp)`, which resends the request once with freshly resolved credentials when it
returns true (not for streamed request bodies or WebSockets). The client sends the first alternative whose credentials
are all configured and returns an error without sending when none is (a `NoAuth` alternative sends none). The net/http
and Gin servers take one option per scheme:

```go
handler := server.NewHandler(service,
    server.WithBearerAuth(func(r *http.Request, token string) (context.Context, error) { … }),
    server.WithPartnerKey(func(r *http.Request, key string) (context.Context, error) { … }),
    server.WithSignatureAuth(func(r *http.Request) (context.Context, error) { … }), // custom scheme: reads the request
)
```

A returned context reaches the service (nil keeps the request's). Alternatives work as above: credentials that are sent
must verify, `NoAuth` admits requests presenting none, and a scheme without a verifier never authenticates. Failures
answer 401 with `WWW-Authenticate` challenges for bearer, basic and custom http schemes; a verifier error with an
`HTTPStatus` method (such as `&server.HTTPError{StatusCode: 403}`) sets the status instead. See [Go](go.md#http-features).
