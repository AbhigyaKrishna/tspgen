[← Documentation](README.md) · [Go Guide](go.md) · [Extending](extending.md)

# Go generator internals

The Go emitter (`packages/go/`) uses the same IR, file planning, and layered Eta rendering pipeline as the Kotlin emitter.
TypeScript plans declarations and wire behavior; templates contain the Go source. Paths below are relative to `packages/go/`.

| Concern | Location |
| --- | --- |
| Go IR types | `src/transform/model.ts` |
| Identifier conventions | `src/naming.ts` |
| Type mappings and imports | `src/transform/type-map.ts` |
| Model and operation transforms | `src/transform/declarations.ts`, `src/transform/operations.ts` |
| Validation shapes and generic type arguments | `src/validation.ts`, `templates/go/runtime/shapes.eta` |
| Model tags and declaration planning | `src/models/declarations.ts`, `src/models-target.ts` |
| Opt-in go-playground validator tags | `src/models/validator.ts` |
| Shared HTTP planning (parameters, bodies, responses, auth, API versions, forms, events) | `src/http/`, `templates/go/http/` |
| Server kit: routes, handlers, service contracts, runtime | `src/server/`, `templates/go/server/` |
| Server route matching, path segments, media-type dispatch | `src/server/routes.ts`, `src/server/segments.ts`, `src/server/handler.ts` |
| Swagger UI routes (`swagger-ui`) | `src/server/docs.ts`, `templates/go/server/http-runtime.eta` |
| Mock service and sample values (`mocks`) | `src/server/mocks.ts`, `src/server/samples.ts`, `src/server/patterns.ts` |
| XML checks, tags and codec | `src/transform/xml.ts`, `templates/go/runtime/xml.eta` |
| `version: all` names, module READMEs | `src/naming.ts`, `src/http/layout.ts`, `templates/go/readme.eta` |
| Server transport contract (what a server target supplies) | `src/server/transport.ts` |
| Model source | `templates/go/model/` |
| net/http server transport, route conflicts and templates | `../go-nethttp-server/src/transport.ts`, `../go-nethttp-server/templates/nethttp-server/` |
| Gin server transport and templates | `../go-gin-server/src/transport.ts`, `../go-gin-server/templates/gin/` |
| JSON, validation, and parameter runtime | `templates/go/runtime/` |
| Client retries, server URLs, request helpers | `../go-nethttp-client/src/server-url.ts`, `../go-nethttp-client/src/request-helpers.ts`, `../go-nethttp-client/templates/nethttp-client/` |
| net/http client options, planning, methods, paging and source | `../go-nethttp-client/src/`, `../go-nethttp-client/templates/nethttp-client/` |
| Additional properties (object codec, walker hooks) | `src/transform/declarations.ts`, `templates/go/model/struct.eta`, `templates/go/runtime/objects.eta` |
| Unions and `@discriminator` hierarchies (variant structs, variant discriminator codecs) | `src/transform/unions.ts`, `templates/go/model/union.eta`, `templates/go/runtime/unions.eta` |
| Tuples, mixed enums, string-encoded scalars, `Optional[T]` presence | `src/transform/declarations.ts`, `src/transform/type-map.ts`, `templates/go/model/`, `templates/go/runtime/values.eta` |

Unions generate variant-pointer structs (`Pet{Cat *Cat; Dog *Dog}`, referenced as `*Pet`). Discriminated variants
dispatch on the discriminator; discriminated variant models (envelope `none` and `@discriminator` hierarchies) drop the
discriminator field and write/check it in their own JSON methods. Untagged unions try variants of the matching JSON kind in declaration order: exact matches
(no unknown keys, required properties present), then matches with their required properties, then any variant that
decodes unless `features.enum-unknown` keeps unmatched payloads in `Unknown`. The JSON walkers recurse into the set
variant, so defaults, validation, `encode-defaults`, `explicit-nulls` and `ignore-unknown-keys` apply inside unions.

Structs with additional properties carry `AdditionalProperties map[string]T` (tag `tsp:"additional,<shape>"`). Their
`MarshalJSON`/`UnmarshalJSON` (shared with tagged variant models) call `marshalObject`/`unmarshalObject`; the walkers
skip the field in the property loop and handle it with `applyAdditional`/`encodeAdditional`, and `checkUnknownKeys`
accepts every key. Unions whose variants all have a text rank (`unionVariant.Text`, from `textRank` in
`src/transform/unions.ts`) also get `MarshalText`/`UnmarshalText`, which is all `EncodeParameter`/`DecodeParameter`
need to use them as HTTP parameters. Generated enums instead implement unexported `decodeParameter`/`encodeParameter`
hooks that `DecodeParameter`/`EncodeParameter` check before `TextUnmarshaler`/`TextMarshaler` (an `UnmarshalText` would
change `encoding/json` decoding); closed enums accept only a member's exact value text, open enums any text.

`qualifyTypeNames` (`src/transform/declarations.ts`) prefixes clashing type names with their namespace before anything is
planned, by adding entries to `typeNames`, so every later lookup agrees. `goOperations` reports unsupported operations as
warnings and leaves them out.

A segment the router cannot match (`report{id}.json`, `{.ext}`, `{;color}`) is registered as a wildcard with a
`SegmentMatcher`: a regular expression run by the handler. Routes with the same pattern are told apart by `matcherRelation`
(narrower first), then by media type; only overlapping ones are reported.

HTTP targets must read their options with `httpTargetOptions(ctx, "client")`, which adds the version to the module and
package under `version: all` (`planServerFiles` does it for servers).

## Adding a Go target

This package holds what every Go target shares: models, `goOperations` (which HTTP shapes Go supports),
`httpOperationPlan` (request fields, body and response types, forms, events, validation calls, typed errors),
`authSchemes`/`operationApiVersion`, and the server kit. Library-specific code lives in the target package.

A **server** for a router that hands handlers an `http.ResponseWriter` and `*http.Request` (chi, gorilla/mux,
Echo, Gin, …) is a `GoServerTransport` plus two templates; the kit generates the service interface, request and
response types, parameter and body decoding, validation, auth verifiers, streams, multipart, WebSockets and
`RegisterRoutes`/`NewHandler`:

```ts
import { goServerFeatures, goServerOptionsSchema, planServerFiles, type GoServerTransport } from "@tspgen/go";

const chiTransport: GoServerTransport = {
  name: "chi", minimumVersion: "1.22", dependencies: ["github.com/go-chi/chi/v5"],
  routerType: "chi.Router", callType: "*http.Request", call: "r",
  handlerTemplate: "chi/handler",     // one route registration around include("go/server/handler-body", it)
  runtimeTemplate: "chi/runtime",     // NewHandler and router helpers (also pathSegment, and RegisterDocs for swagger-ui)
  moduleTemplate: "chi/mod",          // go.mod with the router dependency (or "go/dependent-mod")
  imports: ["github.com/go-chi/chi/v5"], reservedNames: [],
  prelude: [], abort: [], record: () => [],
  routeParam: (key, rest) => (rest ? "*" : `{${key}}`),
  finishRoute: (path) => path,
  pathValue: (key, rest) => ({ expression: `chi.URLParam(r, ${JSON.stringify(rest ? "*" : key)})`, fallible: false }),
  // Escaped text of a segment (or the rest of the path): a helper your runtime template declares.
  pathSegment: (key, rest) => `pathSegment(r, ${key.slice(1)}, ${rest})`,
};

export default {
  name: "my-go-chi-server", kind: "server", language: "go",
  templates: resolve(import.meta.dirname, "../templates"),
  optionsSchema: goServerOptionsSchema, features: goServerFeatures,
  files: (ir, ctx) => planServerFiles(ir, ctx, chiTransport),
};
```

`prelude` binds `w` and `r` when the router passes something else (Gin: `w, r := http.ResponseWriter(c.Writer),
c.Request`), `abort`/`record` hook rejected requests and failures into the router's middleware, and `conflicts`
lets the planner reject routes the router cannot hold together (net/http's `serveMuxConflict`). See
`test/custom-target.test.ts` for a complete third-party target in one file.

A **client** target owns its runtime and method generation (see `../go-nethttp-client/src/`) and reuses
`goOperations`, `httpTargetOptions`, `httpOperationPlan` (with role `"client"`), `authSchemes`, `operationApiVersion`, `wireOptions`,
`goHTTPOptionsSchemaProperties` and the shared `go/http/*` templates (request, response, form, event and error
declarations, multipart and SSE helpers). `goSourceFile` composes
template sections and sorted imports; `httpModuleFile` handles module dependencies and the relative
models directory. The pipeline resolves all includes through its template override layers and runs gofmt.

The model runtime is split into template partials but still emits one `models/runtime.go`. Grouping options
control generated files independently of the emitter's internal module structure. Public helper exports
remain available through `src/index.ts`, `src/transform.ts`, and `src/http.ts`.

From the repository root:

```sh
pnpm build
pnpm typecheck
pnpm exec vitest run packages/go/test packages/go-gin-server/test
```

The tests compile generated modules and exercise real net/http and Gin requests, including configured
generic clients, grouped contracts, validation, JSON policies, and typed errors.
