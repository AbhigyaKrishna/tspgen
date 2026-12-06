[← Documentation](README.md) · [Options](options.md#abhigyakrishnatspgen-go) · [Compatibility](compatibility.md)

# Go (`net/http` & Gin)

The Go emitter generates **three independent Go modules** (models, client, and server) with explicit import paths, exact JSON/XML codecs, and zero-magic Go idioms. It defaults to Go 1.22 for `http.ServeMux` method and path patterns; client and server modules include local `replace` directives pointing to the generated models module (adjust them when publishing modules separately).

```mermaid
flowchart LR
  SPEC["main.tsp"] --> MOD["models/ (go.mod · structs · enums · unions · XML/JSON codecs)"]
  MOD --> CLI["client/ (go.mod · net/http Client · range iterators)"]
  MOD --> S1["server/ (go.mod · net/http Handler & Service)"]
  MOD --> S2["server/ (go.mod · Gin Router & Service)"]
```

**Jump to:**
[Configuration](#configuration) ·
[HTTP features](#http-features) ·
[Opt-in features](#opt-in-features) ·
[Server URLs](#server-urls) ·
[Every version at once](#every-version-at-once) ·
[Encodings & docs](#encodings-nested-hierarchies-and-docs) ·
[Optional libraries](#optional-libraries) ·
[Generic client methods](#generic-client-methods-go-127) ·
[Gin server](#gin-server) ·
[Diagnostics & limits](#diagnostics-and-limits)

```bash
npm install -D @abhigyakrishna/tspgen-go \
  @abhigyakrishna/tspgen-go-nethttp-client \
  @abhigyakrishna/tspgen-go-nethttp-server \
  @abhigyakrishna/tspgen-go-gin-server
```

```yaml
emit:
  - "@abhigyakrishna/tspgen-go"
options:
  "@abhigyakrishna/tspgen-go":
    module: example.com/pets/models
    targets:
      - "@abhigyakrishna/tspgen-go-nethttp-client":
          module: example.com/pets/client
      - "@abhigyakrishna/tspgen-go-nethttp-server":
          module: example.com/pets/server
```

Generated files are under `models/`, `client/`, and `server/`, each with its own `go.mod`. The client returns a typed
success body (or a `<Op>Response` for several success responses or response headers) and `HTTPError`; the server generates
a `Service` interface, `RegisterRoutes`, and `NewHandler`. Both cover JSON, XML, text, binary, file and multipart bodies,
server-sent events, JSON Lines and raw streams, authentication, pagination, API versions and WebSockets; see
[HTTP features](#http-features). Operations the generator cannot represent are skipped with a warning; see
[Diagnostics and limits](#diagnostics-and-limits).

- **Additional properties (`...Record<T>`):** Emits `AdditionalProperties map[string]T`, preserving unknown keys and applying defaults, validation, and strict-key checks to its values.
- **Text unions & parameters:** Unions of scalars, literals, and enums implement `encoding.TextMarshaler` (for path/query/header params), resolving in specificity order: exact literal/enum → boolean → integer → float → other scalar → string. Discriminated/composite unions travel as JSON text in parameters.
- **Closed vs. open enum params:** Closed enums require exact member text (`1`, not `01` or `+1`); unknown values answer `400` (or map to `UNKNOWN` with `features.enum-unknown`, which cannot be encoded). Open enums accept arbitrary text.

## Configuration

Models and every Go HTTP target have explicit options and feature gates, listed in the [Options reference](options.md).
This expanded example shows the available settings; select either the net/http or Gin server target for each output directory.

```yaml
emit:
  - "@abhigyakrishna/tspgen-go"
options:
  "@abhigyakrishna/tspgen-go":
    module: example.com/pets/models
    package: models
    go-version: "1.27"
    layout: per-type                   # single-file | per-type | per-namespace
    naming:
      initialisms: [ID, HTTP, URL]      # preserve these initialisms in exported names
      enum-members: PascalCase         # PascalCase | UPPER_SNAKE
      operation-prefix: group          # group | none
    type-names:
      Pets.Pet: PetModel                # qualified type id wins over an unqualified name
    date-time: time.Time               # string | time.Time (UTC/offset timestamps only)
    decimal: json.Number               # json.Number | string | float64 | shopspring
    uuid: string                       # string | google (@format("uuid") scalars as uuid.UUID)
    plain-date: string                 # string | civil (plainDate/plainTime as civil.Date/civil.Time)
    duration: string                   # string | time.Duration (ISODuration, DurationSeconds, DurationMilliseconds)
    integer: json.Number               # json.Number | int64 (unbounded integer only)
    scalar-style: alias                # inline | alias
    optional-fields: pointers          # pointers | values (model properties only)
    features:
      header: true
      docs: true
      api-version: true
      generics: true                    # generic model types; independent of generic methods
      validation: true
      validator: false                 # opt in to go-playground/validator/v10 struct tags
      defaults: true
      omit-empty: true
      enum-unknown: false
      raw-streams: false               # HttpStream bodies as io.Reader / io.ReadCloser
      go-mod: true
      optional-presence: false         # opt in: Optional[T] for optional nullable fields (go-version >= 1.24)
      lifecycle-models: false          # opt in: UserCreate / UserUpdate payloads from HTTP lifecycle visibility
      package-files: false             # opt in: README.md (targets have their own setting)
    targets:
      - "@abhigyakrishna/tspgen-go-nethttp-client":
          module: example.com/pets/client
          package: client
          go-version: "1.27"           # optional: inherits models version
          grouping: per-interface      # single-file | per-interface | per-namespace
          client-name: Client
          request-suffix: Request
          errors: typed                # raw | typed
          api-version: { in: header, name: X-Api-Version }  # versioned services send the version
          max-response-size: 1048576
          timeout-ms: 0                # 0 uses http.DefaultClient
          features:
            go-mod: true
            client-constructor: true
            generic-methods: true      # opt-in, requires effective Go version >= 1.27
            opentelemetry: false       # opt-in: otelhttp tracing and metrics (Go 1.26+)
            server-url: true           # DefaultBaseURL and ServerVariables from @server
            retry: false               # opt-in, like the four below
            page-links: false
            head-as-boolean: false
            request-helpers: false
            package-files: false
            validate: false
            ignore-unknown-keys: true
            encode-defaults: false
            explicit-nulls: true
      - "@abhigyakrishna/tspgen-go-gin-server":
          module: example.com/pets/server
          package: server
          go-version: "1.27"           # Gin minimum: 1.25.0; net/http minimum: 1.22
          grouping: per-interface
          service-name: Service
          request-suffix: Request
          handler-shape: request-object # request-object | params
          errors: typed
          api-version: { in: header, name: X-Api-Version }  # and reject other versions (400)
          max-body-size: 1048576
          error-body: problem           # json | problem | none
          openapi-path: openapi.yaml    # file or http(s) URL for swagger-ui
          docs-route: /docs
          openapi-route: /openapi
          features:
            go-mod: true
            handler: true              # false retains RegisterRoutes
            call-access: false         # *gin.Context, or *http.Request for net/http
            opentelemetry: false       # opt-in: otelhttp spans named by route (Go 1.26+)
            swagger-ui: false          # opt-in, needs openapi-path
            mocks: false               # opt-in
            package-files: false       # opt-in
            validate: true
            ignore-unknown-keys: false
            encode-defaults: false
            explicit-nulls: true
```

The net/http server accepts the same server settings. Each target's `go-version` inherits the models version
and applies its runtime minimum; an explicit target version below either minimum is rejected. Turning off
`features.go-mod` lets an application manage that module's dependencies. Shared emitter options such as
`template-dir`, `plugins`, `header-text`, `models-output-dir`, and per-target `output-dir` also apply.

Model layouts and HTTP grouping organize files within one configured Go package. Grouped servers expose a
service interface per group and embed those interfaces in the root service. Type names, field names, enum
constants, and operation names follow the emitter's naming configuration; conflicting generated identifiers
produce diagnostics. Types of different namespaces that share a Go name get the shortest namespace prefix that tells them
apart (`PetsItem`, `ToysItem`); other names stay. A `type-names` entry by type id is kept as written; types renamed alike by
an unqualified entry are prefixed too. Same-named interfaces of different namespaces are prefixed the same way, which
renames their operations. `scalar-style: alias` emits Go aliases for referenced user scalars, retaining their wire codecs.
HTTP parameters always preserve optional presence, even with `optional-fields: values` for model properties.
net/http routes match exact paths, including root and trailing-slash routes. Router conflicts are reported during
generation, including equivalent wildcard routes and overlapping paths without an unambiguous precedence.

With validation enabled, generated model `Validate` methods check bounds, lengths, patterns, collection sizes,
literals, and enums. `models.ValidateValue` also walks nested models and generic instances. Validation
retains the nullability of generic type arguments, including collection elements. The `integer`
scalar rejects fractional values and quoted numbers while preserving arbitrarily large integer text.
Server request decoding checks required properties and nullability before calling the service. Client validation is opt-in and
checks outgoing requests and decoded responses. `features.validation: false` disables these contract checks;
JSON syntax, scalar width, body limits, and media types are still enforced. `@meta("go", #{ features: #{ validation: false,
defaults: false } })` can override those model features for a namespace or individual model.

`features.validator: true` adds `validate` struct tags for
[go-playground/validator/v10](https://github.com/go-playground/validator), independently of
`features.validation`. It defaults to false and supports namespace/model overrides with
`@meta("go", #{ features: #{ validator: true } })`. The generated module adds no dependency;
install the validator in your application and pass generated models to your own instance:

```go
validate := validator.New(validator.WithRequiredStructEnabled())
err := validate.Struct(pet) // pet is a generated model; import github.com/go-playground/validator/v10
```

Tags cover string lengths, collection sizes, numeric bounds representable in native Go numeric types,
literals, enums, string formats, and nested models/collections (`dive`). Strings declared with `@format("email")`
get `email`, `@format("uuid")` strings that stay plain `string` get `uuid` (not with `uuid: google`, whose
`uuid.UUID` type is checked when decoding), and the `url` scalar gets `url`; they compose with the other tags
(`min=3,email`, `omitnil,dive,email` for an optional list). Formats are not otherwise enforced by the generated checks. Optional pointers and nullable values use
`omitnil`; optional value fields use `omitempty`, so their zero values skip tag checks. Required pointers,
slices and maps use `required`; required scalar fields accept zero values unless a declared constraint
excludes them. Regex patterns, bounds on `json.Number`/string decimals, literals containing `0x2C` or
`0x7C`, JSON property presence, and generic argument shapes still require the generated
`Validate`/`ValidateValue` and decoding checks. HTTP targets continue to use those generated checks.

Defaults initialize missing JSON properties and generated `New<Type>()` constructors. `encode-defaults: false`
omits optional properties equal to their declared defaults; `true` includes them and unset optional properties.
`explicit-nulls: false` omits null model properties, including required nullable properties, while preserving
null collection elements. Value fields use Go zero values for absence; pointers retain presence of zero values.
`enum-unknown: true` maps unknown string enum values to an `UNKNOWN` sentinel; validation accepts it, but
serialization rejects it. Fixed-width numbers retain their widths; `json.Number` preserves numeric text,
`decimal: string` uses JSON strings, and `decimal: float64` can lose precision.

### Tuples, mixed enums, string encodings and presence

Tuple value types (`pair: [string, int32]`) generate a named struct (`HolderPair`) whose fields `Item1`, `Item2`, …
are fixed positions; its JSON codec reads and writes an array with exactly one item per position. Defaults, validation
(including the constraints of custom scalar items such as `[Code, boolean]`), strict keys and encode policies apply
inside items, and positional nulls are always written.

Enums mixing string and numeric members (`enum Mixed { Text: "text", One: 1 }`) are string types whose constants hold
each member's text (`MixedOne Mixed = "1"`). The JSON codec keeps every member's primitive kind: `MixedText` encodes
as `"text"`, `MixedOne` as `1`, and numeric members match numerically (`1.0` decodes to `MixedOne`), while `"1"` is
rejected. Parameters use the member text. Values that are not members cannot be encoded; with `enum-unknown` they
decode to `UNKNOWN`. A string member and a numeric member with the same text are an `unsupported-type` error.

`@encode(string)` on integers, floats, decimals, `numeric` and booleans (on a property or a user scalar) maps to a
models runtime type such as `StringInt64`, `StringInteger` (`integer` as `json.Number`), `StringNumber`
(`json.Number`), `StringFloat64` or `StringBool`. They convert directly to and from their Go base type, encode as a JSON
string holding the JSON text (`"9007199254740993"`, `"true"`) wherever they appear (properties, collections,
additional properties, generic arguments) and reject unquoted values and malformed text. Numeric bounds still apply;
declared defaults use the string form. With `decimal: string` a string-encoded decimal stays a plain `string`.
Only the runtime types an API uses are generated, and they reserve their names.

`features.optional-presence: true` (requires `go-version: "1.24"` or newer) maps optional nullable properties
(`label?: string | null`) to `models.Optional[T]` with the `omitzero` JSON option. Its zero value is absent and omits
the key; `OptionalNull[T]()` / `SetNull()` write an explicit `null`; `OptionalOf(v)` / `Set(v)` write the value.
`IsPresent`, `IsNull` and `Get` read the three states back after decoding. Explicit nulls survive
`explicit-nulls: false`, and absent properties stay absent with `encode-defaults: true`. Validation and nested model
checks apply to present values. Optional non-nullable and required nullable properties keep their pointers, and
`validator` tags are not generated for `Optional` fields.

`features.lifecycle-models: true` generates HTTP lifecycle payload projections like the Kotlin and TypeScript
emitters: a model whose properties have lifecycle visibility gets `UserCreate`, `UserUpdate` (and other) variants
next to the read shape `User`, including recursive and collection references. HTTP targets use the projection
matching each request and response. Template models are specialized per instance while the feature is on.

`errors: typed` adds an error type per declared error response, such as `PetsRead404Error` with a typed `Body`.
Clients retain the underlying `HTTPError` through `Unwrap`, so `errors.As` works for both types. Servers accept
these typed errors or `HTTPError`, including wrapped errors. `error-body` controls generated handler failures
and sanitized internal errors: JSON `{error}`, RFC 9457 `application/problem+json`, or no body. Explicit service
error bodies retain their JSON representation. Client response limits apply to success and error bodies;
`timeout-ms` applies when `HTTPClient` is nil, and an application-supplied client takes precedence.

## HTTP features

Client and server share the operation planning below; the net/http and Gin servers generate the same service contracts.

**Parameters.** Path, query, header and cookie parameters accept scalars, enums, text unions and arrays of them. Query
arrays are repeated (`explode: true`) or joined by their delimiter (comma by default, or the `@encode` array delimiter);
header arrays are comma-separated. `bytes` are base64 text (base64url with `@encode`). Models, records and other unions
travel as JSON text, except path lists and records (see **Paths** below). Header dates are HTTP dates (RFC 7231)
unless `@encode` says otherwise: `models.HTTPDate` with `date-time: time.Time`, else a string you fill with the HTTP date text. A declared `content-type`
header parameter is omitted: the body sets `Content-Type`.

**Responses.** An operation with one fixed-status success and no response headers returns its body. Otherwise the
client returns, and the service produces, `*<Op>Response` with `StatusCode`, a typed field per response header
(`HeaderLocation`, …) and the body (`Body`, or `Body201`, `Body2XX` … when statuses carry different bodies). A
service that leaves `StatusCode` at 0 sends the first declared status; an undeclared status is a 500. Responses
that share a status but differ in media type get a field each (`Body200JSON`, `Body200OctetStream`, scalar bodies as
pointers): the client fills the one matching the response `Content-Type`, and the server writes the first one the
service set.

**Bodies.** JSON bodies use the models codecs. A body offering both JSON and XML travels as JSON. Scalar `text/*` bodies use the parameter text codecs; `bytes` bodies are
`[]byte`. `Http.File` bodies and responses are `*File` (`Filename`, `ContentType`, `Contents`, carried in
`Content-Disposition` and `Content-Type`). Model-form `@multipartBody` requests and responses get a per-operation
form struct (`<Op>Form`, `<Op>ResponseForm`) with `*File` file parts, decoded text parts, JSON parts and slices for
repeated parts; tuple-form bodies get `Item1`, `Item2`, … fields, their unnamed parts sent as `part1`, `part2`, …. Servers buffer non-streamed bodies up to `max-body-size` and answer 415 for an undeclared media type.

**XML.** `application/xml`, `text/xml` and `+xml` bodies of named models use `models.EncodeXML` and `models.DecodeXML`,
following `@typespec/xml` names, attributes, namespaces and unwrapping; `errors: typed` covers XML error bodies. A `string`
or `bytes` body is the raw document. Document type declarations are rejected. Unions, discriminated models, tuples, additional
properties, `unknown` and nested or nullable-item arrays have no XML form; operations using them are skipped.

**Shared routes.** Operations with the same verb and path (`@sharedRoute`) are told apart by request `Content-Type`, then by
`Accept`; the server answers 415 or 406 when none matches. Without an `Accept` header the first one declared answers. The
client sends each operation's media types as `Accept`. Operations nothing tells apart: the server keeps the first.

**Streams.** Servers write streams from iterators, `func(yield func(T, error) bool)` (range-over-func compatible),
flushing every item and stopping when the client goes away; clients read them through `*Stream[T]`
(`Next`/`Current`/`Err`/`Close`, or `All()` as an iterator).

- Server-sent events: a typed `SSEStream<Events>` uses `<Op>Event` with one field per event variant plus `Event`,
  `Data`, `ID` and `Retry`; an untyped `text/event-stream` uses `SSEMessage`. Terminal events end the client stream.
  Servers expose a reconnecting client's `Last-Event-ID` as `server.LastEventID(ctx)`. Set `Client.SSEReconnect` to
  reopen dropped streams with `Last-Event-ID`: the server's `retry:` delay (else `InitialDelay`, doubling up to
  `MaxDelay`), 5xx retried and 4xx not, a 204 or terminal event ends the stream, and only GET/HEAD reconnect unless
  `AllowUnsafeMethods`.
- JSON Lines (`JsonlStream<T>`): responses as above; request bodies are `func(yield func(T) bool)` on the client
  (streamed through a pipe) and read lazily by the service on the server.
- Raw streams (`HttpStream` with `bytes`/`string` bodies) need the emitter's `features.raw-streams`: request bodies are
  `io.Reader`; responses are `io.ReadCloser` on the client and `io.Reader` on the server.

**Authentication.** `@useAuth` schemes become client fields named after the scheme (`BearerAuth`, `PartnerKey`, …) of
type `TokenSource` or `BasicCredentials` (`StaticToken`/`StaticBasic`, or per-request functions). The client sends
the first auth option whose credentials are all configured (an empty `NoAuth` option sends none) and fails without
sending when none is. `OnUnauthorized` runs after a 401 and can resend the request once with fresh credentials
(not for streamed request bodies). Schemes the generator cannot send, such as a custom `http` scheme, go through
`CustomAuth(req, scheme)`. Servers verify each scheme with an option passed to `NewHandler`/`RegisterRoutes`:

```go
handler := server.NewHandler(service,
    server.WithBearerAuth(func(r *http.Request, token string) (context.Context, error) {
        user, err := verify(token)
        if err != nil {
            return nil, err // 401 with WWW-Authenticate: Bearer
        }
        return context.WithValue(r.Context(), userKey{}, user), nil // reaches the service
    }),
)
```

A credential that is sent must verify; an operation that also allows `NoAuth` admits requests without credentials.
A verifier error with an `HTTPStatus` method (for example `&server.HTTPError{StatusCode: 403}`) sets the status.
Schemes without a configured verifier never authenticate, so their operations answer 401.

**Pagination.** `@list` operations whose links or tokens are in the response body or in text response headers get `<Op>Pages` and `<Op>Items`
iterators on the client, following the next link (`<Op>FromLink` fetches one, resolved against `BaseURL` with the
request's headers and credentials), sending the continuation token back, or advancing the offset or page index until
a page is empty or shorter than the requested page size. A repeated link or token fails the iteration. Credentials are only
sent to links on the same origin as `BaseURL`.

**API versions.** With the target option `api-version: { in: header | query, name: … }`, clients of a `@versioned`
service send the generated version (`Client.APIVersion` overrides it; a pointer to `""` sends none), and servers reject
requests with a missing or different version (400) unless given `server.WithoutAPIVersionValidation()`.

**WebSockets.** `@meta("go", #{ webSocket: true })` on a GET operation (or its interface or namespace) without request or
success bodies turns it into a WebSocket handshake using [`github.com/coder/websocket`](https://github.com/coder/websocket).
The client method sends the parameters, credentials and API version and returns the `*websocket.Conn` (a rejected
handshake is an `HTTPError`); the service method receives the accepted connection as its last argument, and the
handler closes it when the method returns. `server.WithWebSocketOptions` configures accepted origins, subprotocols and
compression. Modules with WebSocket operations require the library and Go 1.23 or newer; run `go mod tidy`.

**Paths.** The client expands every RFC 6570 operator. Lists and flat records are expanded too, honouring `explode`:

| Template | `["a","b"]` | `{a: 1, b: 2}` |
|---|---|---|
| `{p}` / `{p*}` | `a,b` / `a,b` | `a,1,b,2` / `a=1,b=2` |
| `{/p}` / `{/p*}` | `/a,b` / `/a/b` | `/a,1,b,2` / `/a=1/b=2` |
| `{.p}` / `{.p*}` | `.a,b` / `.a.b` | `.a,1,b,2` / `.a=1.b=2` |
| `{;p}` / `{;p*}` | `;p=a,b` / `;p=a;p=b` | `;p=a,1,b,2` / `;a=1;b=2` |

Record keys are sorted, and records of models or lists are sent as JSON. Single values and list
items of `.` and `..` are refused (single reserved `{+p}` values are not).

Servers match the same forms, and still accept `a%2Cb` lists and JSON records. Optional path parameters (`{id}`, `{/id}`)
register one route per combination; a trailing `{+path}`, or `{/items*}` list or record, becomes a catch-all. Label, matrix and
mixed segments (`report{id}.json`, `{name}:cancel`) are matched inside the handler: the narrower route wins, and text no route
matches answers 404. Because older clients escaped the commas between list items, servers may split an item that
contains a comma.

## Opt-in features

Each is off by default; set it under the target's `features`.

**`retry`** (client). `NewClient` sets `Client.Retry`. Statuses 408, 429, 500, 502, 503 and 504, and connection errors, are
retried for idempotent methods with exponential backoff, jitter and `Retry-After`. Bodies that cannot be sent again are not.

```go
api := client.NewClient("https://api.example.com")
api.Retry = &client.RetryPolicy{MaxRetries: 5, InitialDelay: time.Second} // nil turns retries off
```

`MaxDelay`, `MaxRetryAfter` and `AllowUnsafeMethods` (retry POST and PATCH too) are the other fields.

**`page-links`** (client). `@prevLink`, `@firstLink` and `@lastLink` give `<Op>PrevPage`, `<Op>FirstPage` and `<Op>LastPage`:

```go
page, err := api.PetsList(ctx, client.PetsListRequest{})
previous, err := api.PetsListPrevPage(ctx, page, client.PetsListRequest{}) // client.ErrNoPage without a link
```

**`head-as-boolean`** (client). HEAD operations without response headers return a bool: true for 2xx, false for 404. Other
statuses are errors.

```go
exists, err := api.PetsExists(ctx, client.PetsExistsRequest{PathId: 1})
```

**`request-helpers`** (client).

- Declared conditional headers get `WithIfMatch`, `WithIfNoneMatch`, `WithIfModifiedSince` and `WithIfUnmodifiedSince`, which
  return a changed copy of the request.
- Declared `Repeatability-Request-ID` and `Repeatability-First-Sent` headers left empty are filled in, and stay the same on
  retries. With `retry`, requests carrying the ID are retried even when they are POST or PATCH.
- `application/merge-patch+json` requests get `NullProperties`: JSON Pointers of properties to send as null.

```go
request := client.PetsReadRequest{PathId: 1}.WithIfNoneMatch("\"v1\"").WithIfModifiedSince(since)
pet, err := api.PetsRead(ctx, request)
pet, err = api.PetsUpdate(ctx, client.PetsUpdateRequest{PathId: 1, Body: patch, NullProperties: []string{"/nickname"}})
```

**`mocks`** (servers). `MockService` answers every operation with sample values that fit its constraints, and `cmd/mockserver`
serves it (`go run ./cmd/mockserver -addr 127.0.0.1:8080`), accepting any credentials. The command needs `features.handler`.
An operation without a sample answers 501 and warns `mock-sample`. Streams are empty, and WebSockets close at once.

```go
http.ListenAndServe(":8080", server.NewHandler(server.MockService{}))
```

**`swagger-ui`** (servers). Serves a Swagger UI page and the OpenAPI document, both without authentication. The page loads
swagger-ui-dist 5.36.0 from jsDelivr with integrity hashes. `openapi-path` is a file read on each request (the only file
served), or an http(s) URL redirected to. `NewHandler` adds both routes; with your own router call `RegisterDocs`.

```yaml
openapi-path: openapi.yaml             # required
docs-route: /docs                      # defaults
openapi-route: /openapi
features: { swagger-ui: true }
```

```go
server.RegisterRoutes(mux, service)
server.RegisterDocs(mux)
```

A missing `openapi-path`, or a route that clashes with the API, fails generation.

**`package-files`** (models and targets). Writes a `README.md` with install and use instructions beside each `go.mod`:

```yaml
features: { package-files: true }
```

## Server URLs

On by default (`features.server-url`): a `@server` gives the client `DefaultBaseURL`, used by `NewClient("")`. Variables give
`ServerVariables` and `NewClientForServer`, with a type for variables of fixed values:

```go
api, err := client.NewClientForServer(client.ServerVariables{Region: client.ServerRegionUs})
```

Empty variables take their default; one without a default, or an unknown value, is an error, and there is no
`DefaultBaseURL` while one has no default. Several servers are numbered in declaration order (`Default2BaseURL`,
`Server2Variables`, `NewClientForServer2`). With several services, the first one declaring servers counts.

## Every version at once

`version: all` generates each version into its own directory. Modules and packages carry the version, so one program can
import them all:

```go
import (
    "example.com/pets/client/clientv1"
    "example.com/pets/client/clientv2"
)
```

The suffix goes after the package name: module `example.com/pets/models` becomes `example.com/pets/models/modelsv1`, and a
version starting with a digit gets an underscore (`models_2024_01_01`). A bare `/v1` would not be a valid Go module path.
See [Versioning](versioning.md#every-version-at-once).

## Encodings, nested hierarchies and docs

`@encode` wire forms are kept. With `date-time: time.Time`, RFC 7231 dates are `models.HTTPDate` and Unix timestamps
`models.UnixTime` (both embed `time.Time`); with the default `string` mapping they are a string and the declared integer
type. With `duration: time.Duration`, durations are `models.ISODuration` (ISO 8601; years and months, which have no
fixed length, are rejected), `DurationSeconds` or `DurationMilliseconds` (JSON numbers), all convertible with
`time.Duration(d)`; by default ISO 8601 durations are strings and numeric ones their number type. base64url bytes are
`models.Base64URL`, and delimited arrays in models are `models.PipeDelimited[T]` (`CommaDelimited`, `SpaceDelimited`,
`NewlineDelimited`), slices written as one JSON string; delimited parameters stay plain slices. Every runtime type also
implements the text codecs, so the same encodings work in headers, query and path parameters.

`@discriminator` hierarchies nest: a derived model with its own `@discriminator` becomes a union of its derived models,
decoding dispatches level by level, and each leaf writes every enclosing discriminator (also when the hierarchy is a
variant of a `@discriminated` union).

Docs become Go doc comments on types, fields, enum constants, union variants, request fields, client methods and
service interface methods. `#deprecated` adds a `Deprecated:` paragraph, which gopls and staticcheck report at use sites.

## Optional libraries

Like the Kotlin (`kotlin.time`) and TypeScript (Zod, Effect, TanStack Query) emitters, the Go emitter can generate code
for common third-party libraries. Each is off by default; a generated `go.mod` requires a library only when the API
uses it (run `go mod tidy` to add its `go.sum` entries and transitive requirements).

| Option | Library | Generated code |
|---|---|---|
| `decimal: shopspring` | [`github.com/shopspring/decimal`](https://github.com/shopspring/decimal) | `decimal`/`decimal128` as `decimal.Decimal`, written as exact JSON numbers (the library's own JSON form is a string); `@encode(string)` decimals as `models.StringDecimal` (embedding `decimal.Decimal`), written as JSON strings. Bounds are checked exactly. |
| `uuid: google` | [`github.com/google/uuid`](https://github.com/google/uuid) | String scalars with `@format("uuid")` (`@format("uuid") scalar uuid extends string;`) as `uuid.UUID`, in models and parameters; malformed values are rejected when decoding. |
| `plain-date: civil` | [`github.com/golang-sql/civil`](https://github.com/golang-sql/civil) | `plainDate` and `plainTime` as `civil.Date` and `civil.Time` (ISO 8601 text). |
| `features.validator` | [`github.com/go-playground/validator/v10`](https://github.com/go-playground/validator) | `validate` struct tags (see above), including `email`, `uuid` and `url` for formatted strings; no dependency is added. |
| target `features.opentelemetry` | [`otelhttp`](https://pkg.go.dev/go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp) | Client: the default HTTP client sends through `otelhttp.NewTransport` (an `HTTPClient` you supply is used as is). net/http server: each route is an `otelhttp` handler named by its pattern (`GET /pets/{p2}`), also through `RegisterRoutes`. Gin: `NewHandler` installs middleware naming spans by the Gin route. Spans, metrics and propagation use the global OpenTelemetry providers; requires Go 1.26 or newer (the target's version is raised automatically). |

## Generic client methods (Go 1.27+)

`features.generic-methods: true` generates `Client.Do[T any]`, which typed endpoint methods use to decode their
success responses. A client targeting Go 1.26 or older rejects this option. Go 1.27 with the option disabled
still emits the ordinary transport implementation. Generic model types remain controlled separately by the
emitter's `features.generics`; disabling it emits concrete model instances.

```go
req, _ := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/pets/42", nil)
pet, err := api.Do[*models.PetModel](req, http.StatusOK, true)
```

[Go 1.27](https://go.dev/doc/go1.27) allows methods to declare type parameters. Go service interfaces retain
concrete method signatures because interface methods cannot declare type parameters.

## Gin server

Install `@abhigyakrishna/tspgen-go-gin-server` and select it as the server target:

```yaml
emit:
  - "@abhigyakrishna/tspgen-go"
options:
  "@abhigyakrishna/tspgen-go":
    module: example.com/pets/models
    targets:
      - "@abhigyakrishna/tspgen-go-nethttp-client":
          module: example.com/pets/client
      - "@abhigyakrishna/tspgen-go-gin-server":
          module: example.com/pets/server
          max-body-size: 1048576
```

The server module pins Gin v1.12.0 and requires Go 1.25 or newer. Run `go mod tidy` in the generated server
module to resolve its dependencies. Implement the generated `Service` interface, then pass it to
`server.NewHandler(service, options...)` to get a Gin engine with recovery middleware. Service methods accept
`context.Context` and typed request structs; the standard-library client interoperates with this server.

For an existing Gin engine, `server.RegisterRoutes(engine.Group("/api"), service)` mounts routes on a group
and uses its middleware. Set `engine.UseEscapedPath = true` before registering routes to match the generated
escaped patterns. The handlers decode path values once and preserve literal `+` and `%` characters. A catch-all that shares
its place with another route of the same method is skipped with a warning, because Gin panics on it.

Handlers decode parameters and bodies as described in [HTTP features](#http-features). For JSON bodies they accept media types including
`application/*+json`, and return 400 for malformed or trailing JSON, 415 for a non-JSON body, and 413 for a
body exceeding `max-body-size`. Optional empty bodies are accepted. Nonnullable bodies reject JSON `null`.
TypeSpec constraints, required properties, and nullability are checked by default; unknown model properties
are rejected unless `features.ignore-unknown-keys` is enabled.

Return `&server.HTTPError{StatusCode: 409, Body: body}` for an explicit JSON error response; wrapped errors
are supported. Other errors and response encoding failures return a sanitized 500. Service and response
encoding errors are also available through Gin's `Context.Errors` for application middleware. The Gin
target supports the same HTTP features as the Go standard-library targets. Select one server target per
output directory, or give each target a separate `output-dir`.

## Diagnostics and limits

| Code | Severity | Meaning |
|---|---|---|
| `unsupported-operation` | warning | The operation is skipped: everywhere, or only by a server that cannot route it |
| `unsupported-error` | warning | With `errors: typed`, an error response has no typed form; it is an `HTTPError` |
| `mock-sample` | warning | The mock of an operation answers 501 |
| `unsupported-type` | error | A model or setting has no Go form |
| `duplicate-name` | error | Two declarations still have the same Go name |
| `invalid-package`, `invalid-module` | error | Not a valid Go package name or module path |

Skipped everywhere:

- Nullable, `unknown` and file parameters.
- Success responses that share a status without distinct media types.
- A streamed response beside another success response, and streamed errors.
- XML without an XML form, and XML multipart parts.

Skipped by servers:

- Fragments (`{#x}`) and `{+x}` that is not a whole final segment.
- Exploded `{/items*}` lists and records before the end of the path.
- Adjacent parameters (`{a}{b}`), and segments that overlap without one being narrower.
- Literal colons or wildcards in segments without parameters (`/files:list`).
- Routes that conflict in `http.ServeMux` or Gin.
