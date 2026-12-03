# TypeScript / Next.js

```yaml
emit:
  - "@abhigyakrishna/tspgen-typescript"
options:
  "@abhigyakrishna/tspgen-typescript":
    import-extension: none            # none (Next.js/bundlers) | .js (Node ESM)
    layout: per-type                  # per-type (models/<Name>.ts + barrel) | single-file (types.ts, namespace banners)
    package-name: "@acme/pets"        # features.package-files: npm name (default: the first service's name in kebab-case)
    package-version: 1.0.0            # features.package-files: npm version (default 0.1.0)
    errors: typed                     # typed | thrown (no <Body>Error classes; success unions unchanged; api/errors.ts keeps HttpError)
    features:
      effect: true                    # <Name>EffectSchema (Effect 4, default false; independent of zod)
      defaults: true                  # zod/Effect schemas fill missing properties with declared defaults (default false)
      enum-unknown: true              # enums accept unknown values: types widened with (string & {}), schemas pass them (default false)
      lifecycle-models: true          # UserCreate / UserUpdate payloads from HTTP lifecycle visibility (default false)
      package-files: true             # package.json, tsconfig.json and README.md (default false)
      raw-streams: true               # HttpStream bodies as AsyncIterable<Uint8Array | string> chunks (default false)
      zod: true                       # PetSchema: z.ZodType<Pet> next to each type, constraint decorators as refinements (default false; zod ≥ 4.3)
    targets:
      - "@abhigyakrishna/tspgen-ts-nextjs-client":
          client-style: grouped       # grouped (client/…, hooks, actions) | flat (client.ts: one <Service>Client class)
          base-url-env: API_BASE_URL  # env var read by the actions' server-side client
          error-class: PetStoreError  # flat: error class name (default <Service>Error)
          error-model: ErrorResponse  # flat: model whose fields the error class exposes (optional)
          query-key-prefix: api       # React Query: first element of every generated query key (default: none)
          features:
            effect: true              # companion Effect client (both styles, default false)
            react-query: true         # TanStack Query keys, queryOptions and hooks (both styles, default true)
            server-actions: true      # grouped only (flat: ignored; unsupported-feature when set true)
            validate: true            # flat only: zod checks of body/query/constrained path params before fetch (needs features.zod)
            server-only: true         # grouped: import "server-only" in the Server Actions' server client
            hooks: true               # false: queries.ts only (no React context/provider/hooks)
            retry: true               # both styles: retry option (default false)
            page-links: true          # both styles: previous / first / last page methods (default false)
            head-as-boolean: true     # both styles: HEAD operations return a boolean (default false)
            request-helpers: true     # both styles: conditions, Repeatability headers, null in merge patches (default false)
            qualified-names: true     # flat: same-named operations take their interface's name (default false)
            error-getters: true       # flat: isUnauthorized/isForbidden/isNotFound/isConflict on the error class
```

Output: `models/` (one file per type + `index.ts`), `api/` (`HttpError` + typed `<Body>Error` classes,
multi-status result unions), and `client/`. With `layout: single-file`, models go to a single `types.ts`
instead of `models/`.

```
client/core.ts                   ClientConfig, RequestOptions, request/parse/toError runtime
client/server-urls.ts            with @server only: <service>ServerUrl()
client/<group>.ts                <Group>Client + <Group><Op>Params (and zod params schemas)
client/index.ts                  <Service>ApiClient, create<Service>Client, re-exports
client/react-query/queries.ts    <service>Keys, <service>Queries (server-safe, for prefetch)
client/react-query/hooks.ts      "use client": <Service>ClientProvider, use<Group><Op>Query/Mutation
client/actions/<group>.ts        "use server": <group><Op>Action → ActionResult<T>
client/actions/server-client.ts  configure<Service>Actions(), server-side client factory
```

```ts
// Server Component / Route Handler — Next.js caching options pass straight through to fetch
const api = createPetStoreClient({ baseUrl: process.env.API_BASE_URL!, auth: { BearerAuth: () => token() } });   // with @useAuth (see Authentication); else headers: async () => ({ authorization: … })
const pets = await api.pets.list({ limit: 10 }, { next: { revalidate: 60, tags: ["pets"] } });

// Client Component
<PetStoreClientProvider client={createPetStoreClient({ baseUrl: "/api" })}>…</PetStoreClientProvider>
const { data } = usePetsGetQuery({ petId: 1 });
const create = usePetsCreateMutation({ onSuccess: () => queryClient.invalidateQueries({ queryKey: petStoreKeys.pets.all }) });

// Prefetch on the server, hydrate on the client
await queryClient.prefetchQuery(petStoreQueries.pets.get(api, { petId: 1 }));

// Server Action from a form or Client Component — errors come back as data, not exceptions
const result = await petsCreateAction({ pet });
if (!result.ok) console.error(result.status, result.error);
```

**Effect (optional).** Install `effect` 4.0.4 or newer within major 4, then enable `features.effect` on the
TypeScript emitter for schemas and on the client target for Effect methods. These switches are independent;
both default to false. Generated code imports Effect only when one is enabled. Zod and Effect can be enabled
together: `<Name>Schema` remains the Zod schema, and `<Name>EffectSchema` is the Effect codec.

```bash
npm install 'effect@^4.0.4'
```

The grouped client adds `client/effect.ts` (re-exported by `client/index.ts`); the flat client adds `effect.ts`
(re-exported by the root `index.ts`). Both export `create<Service>EffectClient` and `<Service>EffectClient`.
The companion retains the fetch client's arguments, configuration, auth, uploads and response types:

```ts
import { Effect, Schema, Stream } from "effect";
import { createPetStoreEffectClient } from "./generated/client";
import { PetEffectSchema } from "./generated/models";

const api = createPetStoreEffectClient({ baseUrl: "/api" });
const pet = await Effect.runPromise(api.pets.get({ petId: 1 }));
const decoded = await Effect.runPromise(Schema.decodeUnknownEffect(PetEffectSchema)(unknownJson));
const events = await Effect.runPromise(api.feed.watch().pipe(Stream.take(10), Stream.runCollect));
```

Methods return lazy, repeatable `Effect`s; SSE methods return lazy `Stream`s. Interruption aborts the fetch,
combining the fiber's signal with any per-call `signal`. Stream completion, early termination and interruption
release the connection. Declared HTTP failures keep their existing error classes in the error channel
(grouped: `HttpError`; flat: the configured error class). Transport and validation failures become the tagged
`EffectClientError` with the original `cause`.

With emitter `features.effect` enabled, companion methods validate successful responses and SSE elements
with the generated Effect schemas, independently of the fetch client's Zod `validate` setting. These checks
validate decoded values, so existing `Date` codecs are not applied twice. Request validation follows the
underlying fetch client; enabling Effect alone adds no request checks.

Effect schemas support recursive models, generic schema factories, enums, unions, inherited model properties,
nullable values, mutable arrays and records, exact optional keys, and the same property constraint decorators
listed below for Zod. Integer and decimal strings are checked without coercion. `@TS.type` overrides and
external `supertypes` remain opaque, as with Zod. Temporal scalars remain strings without format checks;
with the existing `date-type: date` option (which requires Zod), `utcDateTime` uses `Schema.DateFromString`.

**Request options.** Every method takes a trailing `RequestOptions`: every `RequestInit` field except `method`,
`body` and `window` (`credentials`, `mode`, `keepalive`, `redirect`, `priority`, `referrerPolicy`, `integrity`,
`cache`, `signal`, …), `headers`, and Next.js `next` (`{ revalidate?, tags? }`). `init` in `ClientConfig` (flat:
`ClientOptions`) sets fetch options for every request. Precedence, lowest first: `init`, `@meta(…,
"typescript:ts-nextjs-client", #{ next })` defaults, the call's options; `next` is replaced, not merged. Headers
merge separately: the config's `headers` (static, or a sync or async function called per request), then
`@useAuth` credentials, then the call's `headers`. In the grouped client, an operation's own `@header` parameters
are applied last — after the call's `headers` — so they win on a name clash, and its `@cookie` parameters (plus
any `@useAuth` cookie credentials) are appended as a single `cookie` header, also after the call's `headers`. The
flat client takes them as `headers` / `cookies` objects. The client then sets `content-type` (and, for event streams,
`accept` unless a header already did).

```ts
const api = createPetStoreClient({ baseUrl: "/api", init: { credentials: "include" } });   // cookies on every call
await api.pets.list({ limit: 10 }, { cache: "no-store", keepalive: true });
```

**Middleware.** There are no generated interceptor hooks (for retries alone, see [Retry](#retry)): pass a wrapping `fetch`, which sees every request and
response of both client styles.

```ts
const logging: typeof fetch = async (input, init) => {
  const started = Date.now();
  const res = await fetch(input, init);
  console.log(init?.method, String(input), res.status, `${Date.now() - started}ms`);
  return res;
};
const withTimeout = (ms: number, inner: typeof fetch = fetch): typeof fetch => (input, init) =>
  inner(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms) });
const withRetry = (attempts: number, inner: typeof fetch = fetch): typeof fetch => async (input, init) => {
  for (let i = 1; ; i++) {
    const res = await inner(input, init);
    if (res.status < 500 || i >= attempts || (init?.method ?? "GET") !== "GET") return res;   // retry GETs only
    await res.body?.cancel();   // release the discarded response's connection before retrying
  }
};
const api = createPetStoreClient({ baseUrl: "/api", fetch: withRetry(3, withTimeout(5_000, logging)) });
```

A wrapping `fetch` sees every call the same way, including `async *watch(…)` SSE stream methods: `withTimeout` above
races the *whole* request (and, for a stream, everything it will ever yield) against its timer, so a long-lived
stream gets aborted once `ms` elapses. Give stream methods a much longer or no timeout — e.g. skip `withTimeout`
when `new Headers(init?.headers).get("accept") === "text/event-stream"` — or compose it only around the
non-streaming client calls.

**`server-only`.** `client/actions/server-client.ts` (it reads `process.env.<base-url-env>`) starts with
`import "server-only";` (`features.server-only`, default true), so importing it from a Client Component fails the
Next.js build instead of throwing at call time. The `"use server"` action files don't import it — Client
Components import those on purpose. Next.js resolves `server-only` and declares its types; outside Next.js,
alias it to an empty module wherever Server Actions run (vitest:
`resolve: { alias: { "server-only": fileURLToPath(new URL("./test/server-only-stub.ts", import.meta.url)) } }` with
the stub `export {};`; jest: `moduleNameMapper`), and give a `tsc` without Next's types
`declare module "server-only";` or `"types": ["next"]`.

**Hooks and query keys.** `features.hooks: false` drops `hooks.ts` (context, provider, `use<Service>Client`,
query and mutation hooks) in both styles and keeps the server-safe `queries.ts`, for apps that provide the client
themselves: `useQuery(petStoreQueries.pets.get(api, { petId: 1 }))`. `query-key-prefix: api` makes `"api"` the
first element of every generated key (`["api", "PetStore", "pets", "get", params]`, `all` keys included), so
`invalidateQueries({ queryKey: ["api"] })` covers every generated query and two generated clients sharing a
`QueryClient` don't collide.

The fetch client throws `HttpError` subclasses (`NotFoundError` has a typed `.error`). An
`application/problem+json` response (the Ktor server's own 4xx/5xx) is never decoded as a declared error model: it
throws a plain `HttpError` whose `body` is the problem and whose message is its `detail` (else `title`). With zod on,
responses are validated (`validate: false` in `ClientConfig` turns it off) and Server Action input is
checked first (`{ ok: false, status: 400, error: { issues } }`; not affected by `validate: false`). Direct
`<Group>Client` calls don't check their params. Property names match the JSON wire names; dates are ISO
strings unless encoded otherwise (`Date`s decoded by zod codecs with `date-type: date`; see [Dates](#dates)).

**Constraints in zod.** With `features.zod`, TypeSpec constraint decorators on model properties and operation
parameters become refinements on the generated schemas: `@minLength`/`@maxLength` → `.min(n)`/`.max(n)` on
strings, `@pattern` → `.regex(new RegExp("…", "u"))`, `@minItems`/`@maxItems` → `.min`/`.max` on arrays,
`@minValue`/`@maxValue` → `.gte`/`.lte` on numbers, and `notBlank: true` in meta scope `*` or `typescript` →
`.regex(/\S/, "must not be blank")`. Constraints that don't fit the property's type are ignored, and a
property with a `@TS.type` override gets none. Optional properties use zod's `.exactOptional()` instead of
`.optional()`, so schemas type-check under `exactOptionalPropertyTypes`; when parsing responses or models,
an optional key present with value `undefined` (e.g. `{ note: undefined }`) fails — omit the key instead.
Request checks (Server Action input, flat `features.validate` bodies) drop `undefined`-valued keys first, as JSON
does when sending. Not applied: numeric bounds (`@minValue`/`@maxValue`) on `decimal`/`decimal128` (zod
strings, so string constraints such as `@pattern` do apply), `@minValueExclusive`/`@maxValueExclusive`, and
scalar-level constraints on array items (`Slug[]`); `notBlank` applies to model properties only. `@pattern`
is compiled with the `u` flag when valid there (else without flags), and a pattern JavaScript can't parse is
skipped with an `invalid-pattern` warning.

**Flat client** (`client-style: flat`) — one class per service, for projects that want a thin typed `fetch`
wrapper instead of the grouped client/hooks/actions tree:

```
types.ts / models/…   models (per layout)
client.ts             ClientOptions, <error-class> (default <Service>Error), <Service>Client (one method per operation)
index.ts              export * from ./types (or ./models/index), ./client (and ./queries unless features.react-query is false)
server-urls.ts        with @server only: <service>ServerUrl()
queries.ts            features.react-query only — <Op>Vars, <service>Keys, <service>Queries (server-safe)
hooks.ts              features.react-query only — "use client": <Service>ClientProvider, use<Service>Client,
                      use<Op>Query / use<Op>Mutation (not re-exported from index.ts; import from ./hooks)
```

```ts
const api = new ShopClient({ baseUrl: "/api", headers: async () => ({ authorization: await token() }) });   // or a plain object
const page = await api.listNodes({ kind: "DATABASE", limit: 10 });   // path params, then body, then a query object
try { await api.readNode(id); } catch (e) { if (e instanceof ShopError && e.isNotFound) … }
await api.readNode(id, { signal: controller.signal, cache: "no-store" });   // optional trailing RequestOptions
```

Methods are named after operations (names must be unique across the service) and take path parameters
positionally, then the body, then a query object (named `query`, or `queryParams`/`params` if that name is
already taken), then an optional `init?: RequestOptions` passed to `fetch` (see Request options; `@meta` `next`
defaults apply as in the grouped client), named `init`, or `requestInit`/`options`/`init2`… if a parameter
already uses the name; array query values are comma-joined into one value unless the param has `explode: true`, in
which case the key repeats. A path parameter or body named like a reserved word (`class`, `default`, …) is
renamed inside the method (`classValue`); parameters are positional, so callers are unaffected. Void operations don't read the response body; others decode an empty body as
`undefined`. `<error-class>` exposes `status`, `body` (the `error-model`, decoded only when the JSON error body
has all of that model's required fields, else `undefined`; without `error-model` it's the raw decoded body),
the model's other identifier-named fields (nullable types kept as-is), `problem` (an `application/problem+json`
body, which is never the `error-model`: `body` stays `undefined` and the message is the problem's `detail`, else
`title`), and
`isUnauthorized`/`isForbidden`/`isNotFound`/`isConflict` (`features.error-getters: false` leaves the getters out; the grouped style has typed error classes instead).

The flat client does not validate responses. With `features.validate` (on by default; effective only with `features.zod` on the
`@abhigyakrishna/tspgen-typescript` options), each method checks its body (skipped when an optional body is
`undefined`; `undefined`-valued keys are ignored), its query object, and any path parameters that carry
constraints against the generated zod schemas before calling `fetch`; on failure the returned promise
rejects with zod's `ZodError` — not `<error-class>` — and the original value is still sent, not zod's
parsed copy. A path parameter or body named `z` is renamed inside the method so it does not shadow the zod
import (parameters are positional, so callers are unaffected), and a generated type named `z` is reported as
a name clash. The grouped client style validates responses and Server Action input (not direct
`<Group>Client` calls) on its own; setting `features.validate: true` there has no effect and warns (`unsupported-feature`).
The flat client also ignores `errors: typed` for its own error handling: `<error-class>` is always the flat client's single thrown error type, so the
`api/` `<Body>Error` classes are still generated but go unused; set `errors: thrown` to skip generating them.

**Flat client + TanStack Query** (`features.react-query`, on by default):

```ts
// queries.ts (server-safe, re-exported from index.ts) — prefetch on the server
await queryClient.prefetchQuery(shopQueries.nodes.readNode(api, { id }));

// app/providers.tsx — a class instance can't cross from a Server Component, so create the client here, once
"use client";
export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  // with @useAuth, credentials are configured here too: { baseUrl: "/api", auth: { BearerAuth: () => getToken() } }
  const [api] = useState(() => new ShopClient({ baseUrl: "/api" }));
  return (
    <QueryClientProvider client={queryClient}>
      <ShopClientProvider client={api}>{children}</ShopClientProvider>
    </QueryClientProvider>
  );
}

// Client Components (hooks from ./hooks, "use client") — every hook takes one <Op>Vars object
const { data } = useReadNodeQuery({ id });
const nodes = useListNodesQuery({ query: { kind: "DATABASE" } }, { staleTime: 5_000 });
const update = useUpdateNodeMutation({ onSuccess: () => queryClient.invalidateQueries({ queryKey: shopKeys.nodes.all }) });
update.mutate({ id, body: { name: "db" }, query: { dryRun: true } });
```

`<Op>Vars` (for operations with inputs) holds the path parameters under the generated parameter names
(camelCased, e.g. `@path node_id` → `nodeId`; a parameter renamed inside the method — `z` with `features.validate`, a
reserved word such as `class` — keeps that name here), `body` (optional when the body is; documented with the
body parameter's doc comment), and `query` (the method's query object; optional unless a query parameter is
required); operations without inputs get no Vars type and their hooks take none (`useRefreshMutation()`,
variables `void`). A void GET/HEAD query resolves `null` (TanStack Query rejects `undefined` data), so its data
type is `null`; the grouped client's void queries do the same. Keys and query options of deprecated
operations are marked `@deprecated`, like their hooks. Keys are
`<service>Keys.all` (`[Service]`), `<service>Keys.<group>.all` (`[Service, group]`) and, per GET/HEAD
operation, `<service>Keys.<group>.<op>(vars)` (`[Service, group, op, vars]`); `<service>Queries.<group>.<op>(client,
vars)` returns `queryOptions` whose `queryFn` passes TanStack's `signal` to the method (cancelled queries abort
the fetch) and applies `staleTime` from `@meta(…, "typescript:ts-nextjs-client", #{ staleTime })`. GET/HEAD
operations get `use<Op>Query(vars, options?)`; all others, uploads included, get `use<Op>Mutation(options?)`
whose `mutate` takes the Vars object (mutations are not cancellable). `use<Service>Client()` throws outside
`<Service>ClientProvider`. With `features.hooks: false` only `queries.ts` is generated, and the provider, context
and hook names are free for generated types. Hooks and query options call the provided client's methods, so `@useAuth` credentials
(the client's `auth` option) and the query's `signal` both reach `fetch`. An operation with a path parameter named `body` (and a body) or `query` (and query
parameters), which would collide with those Vars keys, gets no hooks, keys or Vars — only its client method —
with a `flat-react-query-skipped` warning. With `features.react-query` the flat style also reports a hook, Vars type or query key generated twice — the same operation name in two services, a query operation
named `all`, a group named `All` (`flat-react-query-name-clash`); and generated types named like the new
exports or like the TanStack Query / React names the two files use (`queryOptions`, `useQuery`,
`useMutation`, `UseQueryOptions`, `UseMutationOptions`, `createContext`, `createElement`, `useContext`,
`ReactNode`, `Omit`, `ReturnType`, `<Service>ClientContext`) (`flat-client-name-clash`).

React Query hooks and Server Actions are on by default (`features.react-query`, `features.server-actions`);
Server Actions exist only in the grouped style: under `client-style: flat`, `features.server-actions: true` is
ignored with an `unsupported-feature` warning. The flat style takes header and cookie parameters as `headers` / `cookies` objects (keyed by wire name) after the
query object (`headerParams` / `cookieParams` when taken; `<Op>Vars` gains `headers` / `cookies` keys), returns the
same result unions as the grouped style for several success responses or response headers, and sends/reads scalar
text bodies. It
rejects, per operation, non-JSON bodies other than text, XML, multipart, file, raw binary, JSON Lines and raw stream
bodies, and non-JSON responses other than text scalars, XML, files, raw bytes, multipart and streams
(`flat-client-unsupported`); rejects duplicate operation names (`duplicate-operation-name`, unless
[`qualified-names`](#names) is on); rejects an `error-model` that isn't a generated model (`unknown-error-model`);
and rejects a generated type named like the error class, `ClientOptions`, `RequestOptions`, `RequestDefaults`,
`NextFetchOptions`, `HeadersInput`, `<Service>Client` or, with `@useAuth`,
`<Service>Auth` (`flat-client-name-clash`, since `index.ts` re-exports both), or like a name `client.ts` uses
internally — a global such as `Response`, `Promise`, `RequestInit`, `Omit` or `AbortSignal`, with uploads `BodyInit`,
`RawBody`, `PartSpec` or `toFormData`, with `@useAuth` `AuthScheme`, `AuthEntries`, `resolveAuth` or `base64`, with
server-sent event streams `EventSpec`, `RawEvent`, `readEvents`, `decodeEvents`, `decodeData`, `MAX_SSE_SIZE`,
`AsyncGenerator`, `AsyncIterable`, `ReadableStream`, `TextDecoder` or `Uint8Array`, with `features.validate` zod's `z` (same
code, its own message), or like a name a feature adds (`withRetry`, `RequestConditions`, `MergePatch`, `encodeXml`, …) —
rename it with `@TS.name`. `Headers`, `Blob`, `File` and `FormData` are read through `globalThis`, so models may use those names.
`@list` operations get `<op>Pages` / `<op>Items` async iterators in both styles (Effect: Streams; React Query:
`useInfinite…` hooks); see [pagination](pagination.md).

Besides JSON, the flat style reads server-sent event and JSON Lines streams (see [Server-sent events](server-sent-events.md)),
files, raw bytes and multipart responses (see [uploads](uploads.md)); with those, `readBytes`, `readFile`, `readMultipart`,
`readParts`, `dispositionName`, `readJsonLines` and `jsonLinesBody` are module-local names in `client.ts` too.

**WebSockets.** Mark GET operations without request or success payloads with
`@meta("typescript:ts-nextjs-client", #{ webSocket: true })` (on the operation, interface or namespace; others get an
`invalid-websocket` error and stay HTTP methods). Their methods take the usual parameters and `WebSocketOptions`
(`protocols`, `headers`, `signal` — aborting closes the socket) and resolve an unopened `WebSocket` for the operation's
URL as `ws:`/`wss:`, with query parameters and query credentials. Handshake headers (client headers, header/cookie
parameters, credentials, per-call headers) go to `ClientConfig.webSocket` / `ClientOptions.webSocket`, a
`WebSocketFactory`; the default uses `globalThis.WebSocket`, passing headers on servers (Node's WebSocket) and dropping
them in browsers, which cannot send handshake headers — use query or cookie credentials there, or supply a factory
(e.g. the `ws` package). Frame protocols are application-owned; hooks, Server Actions and the Effect client skip
WebSocket operations.

**Raw streams** (`features.raw-streams` on the TypeScript emitter): custom `HttpStream` bodies become
`AsyncIterable<Uint8Array>` (bytes) or `AsyncIterable<string>` (text, decoded incrementally with the response's or the
declared charset; plain UTF-16 follows its byte order mark, big-endian without one; malformed text throws) responses,
and requests take `AsyncIterable`, `Iterable` or `ReadableStream` chunks (text encoded as UTF-8 or UTF-16), sent with
half-duplex `fetch`. Chunk boundaries are transport boundaries, not records. Without the feature these bodies are
ordinary text/bytes bodies.

**Lifecycle models** (`features.lifecycle-models`): request and response payloads follow HTTP lifecycle visibility, as
in Kotlin — `User` (read), `UserCreate`, `UserUpdate`, … — including recursive and collection references.

**Text bodies.** A scalar body with a non-JSON media type (TypeSpec's `text/plain` default for scalar bodies) is sent as
its text and read back as the declared scalar: numbers and booleans are parsed (malformed ones throw), dates decoded
with `date-type: date`.

**Paths** follow the operation's RFC 6570 URI template: simple (`{id}`), reserved (`{+path}`, slashes kept), segment
(`{/id}`), label (`{.ext}`) and matrix (`{;color}`) expressions. An optional path parameter that is `undefined`
expands to nothing (`/seg{/id}/x` → `/seg/x`); in the flat style it stays positional (`segment(undefined)`).
A list in a simple `{ids}` expression is sent as one value with its commas escaped (`a%2Cb`); the Express server reads it.

## Dates

Header dates without `@encode` are HTTP dates (`Sun, 06 Nov 1994 08:49:37 GMT`); `@encode("rfc3339")` keeps ISO 8601.

- `date-type: date`: they are `Date`s, converted for you. Dates in JSON bodies, multipart parts and JSON Lines items are also
  sent in their declared form (`rfc7231`, `unixTimestamp`), and multipart dates are read as `Date`s.
- `date-type: string`: they are strings and not converted, so pass the HTTP date yourself.

## Names

- Types sharing a name take as many of their namespaces as needed, innermost first: `One.Cat` and `Two.Cat` become `OneCat` and
  `TwoCat`. Other names, and names set with `@TS.name`, do not change. Names this cannot separate are a
  `duplicate-type-name` error.
- Interfaces sharing a name do the same: `OnePetsClient` and `TwoPetsClient`.
- Client operations named like a member of the client class get an underscore: `constructor_`, and in the flat style
  also `send_`, `request_`, `auth_`, …
- Flat `features.qualified-names` (default off): operations sharing a name take their interface's name instead of failing:

```ts
await api.onePetsGet();   // One.Pets.get; Two.Pets.get is twoPetsGet()
```

## XML bodies

Bodies with an XML media type (`application/xml`, `text/xml`, `*+xml`) are sent and read as XML by every client and the Express
server, without an option. `@typespec/xml` decorators and `@encodedName("application/xml", …)` are followed. The types are the
same as for JSON; `encodeXml`, `decodeXml` and `XmlError` are in `models/xml-codec.ts`
(`xml-codec.ts` with `layout: single-file`).

```ts
const pet = await api.pets.importXml({ contentType: "application/xml", pet: { id: 1, name: "Rex", tags: [] } });
```

- A body offering JSON and XML is sent as JSON.
- The parser refuses DTDs, unknown entities and more than 128 levels of nesting. Express answers 400 to bad XML.
- What XML cannot hold warns `unsupported-xml`, and using it throws `XmlError`: tuples, files, `unknown`, unions whose variants
  look alike, discriminated unions with an envelope, `null` list items or map values, enums mixing numbers and strings,
  attributes that are not scalars, unwrapped models, and bodies that are not a model.

## Optional client features

Each is off by default and works in both client styles.

### Retry

`features.retry` adds a `retry` option to the client and to each call. Nothing is retried until you set it.

```ts
const api = createPetStoreClient({ baseUrl: "/api", retry: { maxRetries: 2 } });
await api.pets.list({ retry: false });                              // not this call
await api.pets.create({ pet }, { retry: { unsafeMethods: true } });  // also POST
```

- Retried: 408, 429, 500, 502, 503, 504 and connection errors, up to `maxRetries` (3) times.
- The delay starts at `baseDelay` (500 ms), doubles up to `maxDelay` (30 s), and is partly random. `Retry-After` replaces it; when
  that is longer than `maxDelay`, the response is not retried.
- Only GET, HEAD, OPTIONS, TRACE, PUT and DELETE, unless `unsafeMethods` is set. Streamed bodies and aborted or timed-out calls
  are never retried.

### Page links

`features.page-links` adds `<op>PrevPage`, `<op>FirstPage` and `<op>LastPage` for the `@prevLink`, `@firstLink` and `@lastLink` of
operations paged by `@nextLink`. They take a page and return `undefined` when it has no such link.

```ts
const page = await api.pets.list();
const previous = await api.pets.listPrevPage(page);
```

Continuation tokens in response headers need no option: `<op>Pages` and `<op>Items` read them.

### HEAD as boolean

`features.head-as-boolean`: HEAD operations return `true` for 2xx and `false` for 404; other statuses throw. Response headers are
not returned.

```ts
const found: boolean = await api.pets.exists({ id: 1 });
```

### Request helpers

`features.request-helpers`:

```ts
await api.pets.get({ id: 1 }, { conditions: { ifNoneMatch: "abc" } });   // If-None-Match: "abc"
await api.pets.create({ pet });                                         // Repeatability headers filled in
await api.pets.update({ id: 1, contentType: "application/merge-patch+json", patch: { nick: null } });   // removes nick
```

- `conditions` takes `ifMatch`, `ifNoneMatch` (ETags, one or a list), `ifModifiedSince` and `ifUnmodifiedSince` (a `Date` or
  string). The call's own `headers` and the operation's parameter win. One the operation does not declare throws a `TypeError`.
- `Repeatability-Request-ID` (a UUID) and `Repeatability-First-Sent` become optional. Retries of a call send the same values.
- `application/merge-patch+json` bodies become `MergePatch<T>`: any property, nested ones included, can be `null`.

## Server URLs

With `@server`, `baseUrl` is optional and defaults to the first declared URL. Variables go in `server`; those without a default are
required. `<service>ServerUrl()`, `<service>ServerUrl2()`, … return the declared URLs.

```ts
// @server("https://{region}.example.com/{tenant}", "API", { region: "eu" | "us" = "eu", tenant: string })
const api = createPetStoreClient({ server: { tenant: "acme" } });
const us = createPetStoreClient({ baseUrl: petStoreServerUrl({ tenant: "acme", region: "us" }) });
```

A missing variable or a value outside its list throws a `TypeError`. Server Actions do not use `@server`: they still need
`base-url-env` or `configure<Service>Actions({ baseUrl })`.

## Package files

`features.package-files` writes `package.json` (with the libraries the generated code imports), `tsconfig.json` and `README.md`:

```yaml
package-name: "@acme/pets"
package-version: 1.0.0
features: { package-files: true }
```

Build with `npm install && npm run build`. For plain Node, also set `import-extension: ".js"`. A bad `package-name` warns
`invalid-package-name` and the default is used.

## Every version (`version: all`)

Each version gets its own directory, named after its enum member. Type names stay the same, so import each version separately:

```ts
import * as v1 from "./generated/v1/server";
import * as v2 from "./generated/v2/server";
app.use(v1.createPetStoreRouter(handlersV1)).use(v2.createPetStoreRouter(handlersV2));
```

- React Query keys start with the version (after `query-key-prefix`), package names end with it, and the default docs paths
  become `/docs/<version>` and `/openapi/<version>`.
- With the Express `api-version` option, a router or WebSocket handler passes on requests naming another version (404 when no
  router takes it). A request naming none is a 400. With `validateApiVersion: false` the first router takes everything.
- Without `api-version`, mount each version under its own path.

See [versioning](versioning.md#every-version-at-once).

## Exact large numbers (`big-numbers`)

By default `int64`, `uint64`, `integer` and `numeric` are `number`s, so values beyond 2^53 (or beyond a double's
precision) are silently rounded, and `decimal`/`decimal128` are JSON strings. The `big-numbers` option keeps them exact:

| `big-numbers` | `int64`, `uint64`, `integer` | `numeric`, `decimal`, `decimal128` |
|---|---|---|
| `number` (default) | `number` | `number` / `string` (decimals as JSON strings), unchanged |
| `bigint` | `bigint` | `string` holding the exact decimal text |
| `string` | `string` holding the exact integer text | `string` holding the exact decimal text |

`safeint`, the fixed-width `int8`–`int32`/`uint8`–`uint32` and floats stay `number`. The wire stays a JSON **number**
(decimals too, matching Kotlin's `features.precise-numbers`); `@encode(string)` keeps a JSON string (with `bigint` an
`@encode(string)` `int64` is a `bigint` decoded from that string). Needs `features.zod` or `features.effect` (else
`unsupported-feature` and numbers stay numbers); the Next.js client needs zod.

How it works, schema-driven: the codecs file (`models/codecs.ts`, or `types.ts` with `layout: single-file`) declares
`parseJson` / `stringifyJson`, the zod codecs `bigIntNumber`, `bigIntString`, `integerText`, `decimalText` (Effect:
`BigIntNumberEffect`, …) and `exactKeys` / `exactKeysEffect`. `parseJson` is `JSON.parse` with a reviver reading the
source text (`(key, value, context) => context.source`, Node 21+ and current browsers; elsewhere a small lossless parser
is used): values stay plain JSON, and the text of every number JavaScript would round or write differently is recorded
per parsed object/array. Objects, arrays, records and tuples that hold a big-number position are wrapped in
`exactKeys(schema, keys)`, which hands the recorded text (a `JsonNumber`) to exactly those keys; every other number
is untouched. Encoding turns big values into `JsonNumber`s, which `stringifyJson` writes as bare numbers
(`JSON.rawJSON` where available, else placeholders replaced in the output). `12.50` decodes as `"12.50"` and is
sent back as `12.50`. A JSON string holding a number is accepted when decoding (lenient), never written.

`@minValue`/`@maxValue` (and the exclusive bounds) on big numbers, decimals included, are checked exactly with
`compareDecimal`; `uint64` also rejects negatives. These schemas are codecs, so (like `date-type: date`) they always
run: grouped clients decode even with `validate: false`, request bodies are `z.encode`d before sending.

- **Clients** (grouped and flat): responses, typed error bodies, JSON Lines, SSE data and multipart JSON parts are read
  with `parseJson`, bodies written with `stringifyJson`; path/query/header/cookie parameters send the exact text
  (`String(bigint)`); `bigint` response headers are read with `BigInt`.
- **React Query**: TanStack hashes query keys with `JSON.stringify`, which throws on `bigint`, so with `bigint` the
  generated key factories store each `bigint` as `{ bigint: "<digits>" }` (use the generated keys, not hand-built
  ones). Cached data holds real `bigint`s; dehydrating the cache to JSON yourself needs a serializer that supports them
  (Next.js `HydrationBoundary` from a Server Component uses React's serialization, which does).
- **Server Actions**: React's Server Action serialization transports `bigint` arguments and results natively; the
  generated actions validate inputs by encoding (bounds included).
- **Express server**: JSON request bodies are read as text and parsed with `parseJson` (a parse failure is a 400),
  responses and error bodies written with `stringifyJson`; `bigint` path/query/header parameters are `BigInt`s
  (`string` mode: checked integer/decimal text), checked by their schemas.
- Limitation: a big number used as a **type argument** of a generic model (`Page<int64>`) is decoded from the rounded
  number — the generic schema cannot know which of its keys hold one. A lossy **top-level** number body is returned by
  `parseJson` as a `JsonNumber`, so a non-big top-level number beyond double precision would fail its schema.

## Optional libraries

Like the Go and Python emitters, the TypeScript emitter and its targets have opt-in support for common libraries beyond
Zod, Effect and TanStack Query. Each is off by default (generated code is unchanged); install the library only when you
turn its option on.

| Option | Library | Generated code |
|---|---|---|
| emitter `features.format-checks` | [`zod`](https://zod.dev) 4 / [`effect`](https://effect.website) 4 (already required by `features.zod` / `features.effect`) | String scalars with `@format("uuid")` (`@format("uuid") scalar uuid extends string;`) and `@format("email")`, and the `url` scalar, are checked by the schemas: zod `z.string().check(z.uuid())` / `z.email()` / `z.url()`; Effect `Schema.isUUID()`, zod's email pattern (`Schema.isPattern`; Effect has no email check) and a WHATWG `new URL(…)` parse (`Schema.makeFilter`). TypeScript types stay `string`. Applies wherever the schemas run: models, the flat client's `validate` checks (format-checked path parameters count as constrained), Server Action inputs and Express request validation (400). Constraints (`@minLength`, `@pattern`, …) still apply. Needs `features.zod` or `features.effect` (else `unsupported-feature`). |
| Next.js client `features.opentelemetry` | [`@opentelemetry/api`](https://www.npmjs.com/package/@opentelemetry/api) | Every request (grouped `request()` and the flat client's `request()`, so the Effect client, paging and SSE too) is sent in a CLIENT span named by the operation's route template (`GET /pets/{id}`; next-link requests are named the same) with `http.request.method`, `url.template` and `http.response.status_code`; the trace context is injected into the request headers with `propagation.inject`. The span ends when the response headers arrive; 4xx/5xx statuses and network errors mark it as an error. WebSocket handshakes are not traced. |
| Express server `features.opentelemetry` | [`@opentelemetry/api`](https://www.npmjs.com/package/@opentelemetry/api) | Each generated route starts with `serverSpan(route)`, a SERVER span named `METHOD <route template>` (`GET /pets/{id}`; `http.route` is the TypeSpec route, without the router's mount path) continuing the trace context extracted from the request headers, before any body parser; the handler runs in the span's context (`inSpan`), so spans it starts are its children. The span ends when the response finishes, with `http.response.status_code`; 5xx statuses and unexpected errors reaching the router's error handler (recorded as exceptions) mark it as an error. WebSocket upgrades are not traced. |

Generated code depends only on `@opentelemetry/api` and uses the global tracer provider, propagator and context
manager: configure the SDK (`@opentelemetry/sdk-trace` or `@opentelemetry/sdk-node`, an exporter, and on Node a context
manager such as `@opentelemetry/context-async-hooks`) in your application. Without one, the API's no-op defaults make
tracing free.

```yaml
options:
  "@abhigyakrishna/tspgen-typescript":
    features: { zod: true, format-checks: true }
    targets:
      - "@abhigyakrishna/tspgen-ts-nextjs-client": { features: { opentelemetry: true } }
      - "@abhigyakrishna/tspgen-ts-express-server": { features: { opentelemetry: true } }
```

## Express server

`@abhigyakrishna/tspgen-ts-express-server` generates an [Express 5](https://expressjs.com) server from the same
models (`express` ≥ 5 at runtime; `zod` or `effect` for the schema library it validates with; `ws` ≥ 8 for WebSocket
operations):

```yaml
options:
  "@abhigyakrishna/tspgen-typescript":
    features:
      zod: true                       # zod schemas: request validation and date codecs
      effect: true                    # Effect schemas: an alternative to validate with
    targets:
      - "@abhigyakrishna/tspgen-ts-express-server":
          schema-library: zod         # zod | effect (default: zod when features.zod, else effect when features.effect)
          features:
            validate: true            # zod checks of parameters, JSON bodies, JSON parts and JSON Lines items, 400 on failure (default true)
            validate-responses: false # zod checks of handler results before they are written (default false; options.validateResponses overrides)
            mocks: false              # server/mocks.ts and server/main.ts (default false)
            swagger-ui: false         # server/docs.ts (default false)
          openapi-path: openapi.json  # swagger-ui: the OpenAPI document, a file path or an http(s) URL
          docs-path: /docs            # swagger-ui: path of the page
          openapi-route: /openapi     # swagger-ui: path of the document
```

It writes `server/runtime.ts`, one `server/<service>.ts` per service, `server/websocket.ts` when an operation is a
WebSocket, and a `server/index.ts` barrel:

```ts
import { createServer } from "node:http";
import express from "express";
import { NotFoundError } from "./generated/api/errors";
import { attachPetStoreWebSockets, createPetStoreRouter, type PetStoreApiHandlers, type PetStoreAuth } from "./generated/server";

const handlers: PetStoreApiHandlers = {
  pets: {
    list: async ({ limit, tags }) => db.pets(limit, tags),
    get: async ({ petId }) => {
      const pet = await db.pet(petId);
      if (!pet) throw new NotFoundError(404, { message: `no pet ${petId}` });
      return pet;
    },
    create: async ({ pet }) => ({ status: 201, body: await db.add(pet), headers: { location: `/pets/${pet.id}` } }),
    remove: async ({ petId }) => db.remove(petId),
  },
  petStore: { health: () => ({ status: "ok" }) },
};
const auth: PetStoreAuth = { BearerAuth: async (token, { res }) => Boolean(res && (res.locals.user = await users.byToken(token))) };

const server = createServer(express().use("/api", createPetStoreRouter(handlers, { auth })));
attachPetStoreWebSockets(server, handlers, { auth, basePath: "/api" }); // only when the service has WebSocket operations
server.listen(3000);
```

- **Handlers.** Each interface/namespace gets a `<Group>Handlers` interface; a method takes `<Group><Op>Params` (path,
  query, header and cookie parameters by name, the body under its parameter name) and a `HandlerContext` (`{ req, res }`)
  and returns the operation's result: the body, `void`, a result-union variant (`{ status, body, headers }`), or for
  streams an `AsyncIterable` / `Iterable` (raw streams also a `ReadableStream`). `create<Service>Router(handlers,
  options)` registers every route (literal segments before parameters) and an error middleware. A result whose
  `status` is not a status code is a `ResponseValidationError`; an undeclared integer status is written without a body.
- **Paths** follow the RFC 6570 URI template: simple, reserved (`{+path}`), segment (`{/id}`), label (`{.ext}`) and
  matrix (`{;color}`) expressions, several variables in one expression and optional parameters anywhere (templates
  without an Express path syntax become RegExp routes). A required fragment (`{#x}`) parameter can never reach a server:
  `unsupported-path-expression`, and the operation is skipped.
- **Schema library.** Validation and decoding use the schemas the TypeScript emitter generates: zod
  (`<Name>Schema`, `features.zod`) or Effect Schema (`<Name>EffectSchema`, `features.effect`), picked with
  `schema-library`. Both report 400 issues as `{ message, path }` (Effect through its Standard Schema adapter) and encode
  responses with the same schemas. Choosing a library whose schemas are not generated warns `unsupported-feature` and
  validates nothing. Without either, requests are only decoded (types, not constraints).
- **Parameters** are read from the URL whatever query parser the app uses: exploded and delimited arrays, numbers,
  booleans, dates (ISO, RFC 7231, Unix timestamps) and structured (JSON) values. A missing required parameter or a
  value that does not decode is a 400 `RequestValidationError` (`{ message, issues? }`). With `features.validate` the
  decoded parameters and JSON bodies are also checked by their zod schemas; date codecs always decode.
- **Content-Type.** A declared `Content-Type` also matches with parameters (`;charset=utf-8`) or in other letter case; handlers
  receive the declared value. String bodies are read for every media type the operation declares.
- **Shared routes.** Operations sharing a verb and path (`@sharedRoute`) are chosen by the request's `Content-Type` (else 415)
  and `Accept` (else 406). One that neither can tell apart from an earlier one is skipped with an
  `express-server-unsupported` warning.
- **Request bodies.** JSON (`application/json`, `*+json`), [XML](#xml-bodies), text, binary (`Uint8Array`), file (`Blob`), multipart
  (`multipart/form-data` and `multipart/mixed`, model or tuple parts: files as `File`/`Blob`, JSON parts parsed and
  validated, text parts decoded as their scalar, unnamed parts matched by position) are buffered on their route only
  (`options.bodyLimit`, default 1 MB). JSON Lines and raw (`HttpStream`, `features.raw-streams`) request bodies are
  `AsyncIterable`s read as the handler iterates (text decoded with the request's charset).
- **Responses** are written as JSON (codecs encode `Date`s), XML (declared XML errors too), text, bytes, files (named by `File.name` via
  `Content-Disposition`), multipart (`form-data` dispositions, files with their names and types), server-sent events
  (typed `@events` unions by event name with JSON/text/literal data and terminal events, or untyped `SseMessage`s),
  JSON Lines, or raw byte/text streams; streams stop (closing the handler's iterator) when the client disconnects.
  Result variants sharing a status are told apart by the body the handler returns (bytes, `Blob`, text, stream or
  JSON), in declaration order.
- **Errors.** Throw the generated error classes (`NotFoundError`, …) or any `HttpError`: the router answers with its
  status and body (typed bodies with date codecs are encoded). Body-parser 4xx errors become `{ message }`; other
  errors, including `ResponseValidationError`, go to `options.onError`, else to the app's next error handler.
- **Auth.** A service using `@useAuth` gets `<Service>Auth`, one verifier per scheme (`BearerAuth: (token, ctx) => …`,
  basic schemes receive `{ username, password }`, API keys their header/query/cookie value; OAuth2 and OpenID Connect
  are bearer tokens), and its router requires `options.auth`. An operation runs when every scheme of one of its
  alternatives is present and accepted; with a `NoAuth` alternative an anonymous call (no credential sent) runs too,
  but a credential that is sent must be accepted. Otherwise 401 `{ message: "Unauthorized" }` with
  `WWW-Authenticate`. Verifiers can keep what they learn on `ctx.res.locals`. Unsupported schemes (e.g. HTTP Digest)
  warn `unsupported-auth-scheme`; alternatives needing them never succeed.
- **WebSockets.** Operations marked `@meta("typescript:ts-express-server", #{ webSocket: true })` (or the Next.js
  client's `typescript:ts-nextjs-client` key, so one annotation serves both) get handlers `(params, socket, ctx)` with
  a `ws` `WebSocket`; `attach<Service>WebSockets(server, handlers, options)` serves them on the HTTP server's upgrade
  requests (`basePath`, an existing `wss`, `unmatched: "reject" | "ignore"`). Auth and parameter failures refuse the
  upgrade with their status and JSON body; a handler that throws closes the socket with 1011.
- **Mocks** (`features.mocks`). `server/mocks.ts` has handlers returning sample values that fit the declared types and
  constraints; `server/main.ts` runs them (`PORT`, default 3000). It accepts every credential: for development only.
- **Swagger UI** (`features.swagger-ui`). `createDocsRouter` serves the OpenAPI document and a page showing it. It reads only the
  one file or URL you name, on each request; a document that cannot be read is a 404. A file path is relative to the working
  directory. `document` is required without `openapi-path`. The page loads Swagger UI 5.36.0 from a CDN, so browsers need
  access to `cdn.jsdelivr.net`. `main.ts` mounts it when `openapi-path` is set.

```ts
import { createDocsRouter, createPetStoreRouter } from "./generated/server";
import { mockPetStoreApiHandlers } from "./generated/server/mocks";

app.use(createPetStoreRouter(mockPetStoreApiHandlers));
app.use(createDocsRouter({ document: "openapi.json", title: "Pet Store" }));   // also docsPath, openapiPath
```
