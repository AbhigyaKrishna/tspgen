# Versioning

Specs using [`@typespec/versioning`](https://typespec.io/docs/libraries/versioning/reference/) generate code for
**one version** per emit, or every version with `version: all`. Install the library next to the compiler (it is an optional peer dependency of
`@abhigyakrishna/tspgen-core`, loaded only when a spec imports it):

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

- The `version` option (every language emitter) picks the version by enum member name (`v1`) or value (`"2024-01-01"`;
  a member name wins over another member's value); unset, the latest version (the last enum member) is
  generated. `version: all` generates each one; see [Every version at once](#every-version-at-once).
- A `version` that is not a version of a versioned service is an error (`unknown-version`, listing the valid
  versions) and **nothing is written** — the previous output (and its manifest) is left as it was. The same
  holds when `@typespec/versioning` cannot be loaded (`module-load-failed`).
- Types, properties, operations, parameters, enum members and union variants follow `@added`, `@removed`,
  `@renamedFrom`, `@madeOptional` / `@madeRequired`, `@typeChangedFrom` and `@returnTypeChangedFrom` at that
  version; everything else (docs, routes, `@encodedName`, `@meta`, `@Kotlin.*` / `@TS.*`) is kept. Plugins and
  targets receive the IR of that version.
- The version is exposed as a constant, only for versioned services: Kotlin `const val API_VERSION = "2024-06-01"`
  in `models/<pkg>/models/ApiVersionConstants.kt` (not `ApiVersion.kt`, the file of a version enum named
  `ApiVersion`); TypeScript `export const API_VERSION = "2024-06-01"` at the end of
  `models/index.ts` (or `types.ts` with `layout: single-file`). With several versioned services each gets
  `<SERVICE>_API_VERSION` (`PET_STORE_API_VERSION`). Clients do not send the version unless the `api-version` target option is set (see
  [Sending the version on the wire](#sending-the-version-on-the-wire)). The version enum
  itself is generated only if a model or parameter references it. In TypeScript a generated type named like a
  constant (`@TS.name("API_VERSION")`) is an error (`api-version-name-clash`) and the constant is left out,
  rather than one silently shadowing the other.
- Several services: `version` applies to every versioned service; a versioned service without that version is
  an error (`unknown-version`, see above), unversioned services are generated as-is, and `version` without any versioned service warns `unused-version`. A service using another
  library's version through `@useDependency` is generated against that version.
- A template model stays generic (`Page<T>`) when its instances have every property of the declaration at the
  generated version; when the version removes some (`@added(Versions.v2) next?: string` generated at `v1`), it
  gets one model per instance (`PagePet`), as for other non-generic templates.
- A type used by two services at different versions (a versioned service and a `@useDependency` service
  pinned to an older version of it) is generated once, from the first service, with a `version-conflict`
  warning.
- Decorator diagnostics that only one version has (e.g. `@maxLength` on a property whose type is `int32` before
  a `@typeChangedFrom`) are reported when that version is generated.
- `@typespec/http` checks routes over all versions at once: replacing an operation with another on the same
  verb and route in a later version (`@removed(Versions.v2) op getV1` + `@added(Versions.v2) op getV2`) fails
  with `@typespec/http/duplicate-operation`, whatever version is generated. Mark both `@sharedRoute`, or keep
  one operation and change it with `@returnTypeChangedFrom` / `@typeChangedFrom` / `@added` parameters.

## Every version at once

```yaml
options:
  "@abhigyakrishna/tspgen-kotlin":
    version: all
```

Each version is generated into a subdirectory named after its enum member (`v1/`, `v2/`) of every output directory, and all
of them can be used in one program:

| Language | What tells versions apart |
|---|---|
| Kotlin | Package names contain the version: `com.acme.v2.models`. It is lower-cased, other characters become `_`, and `v` is added unless it starts with `v` and a digit (`preview` → `vpreview`) |
| Go | Module and package names end with it: `modelsv2`; a version starting with a digit gets an underscore (`models_2024_01_01`) |
| Python | Package names end with it: `app.models_v2`; one starting with a digit gets a `v` (`models_v2024_01`). Put each version's directory on `sys.path` |
| TypeScript | The directory: import `./v1` and `./v2`. React Query keys, package names and the default docs paths (`/docs/v2`) carry the enum member name |

- Mount each version under its own path. Only Express can tell versions apart on one path, with `api-version`: a request for
  another version goes to the next router and ends as a 404 if none takes it; a missing version is a 400.
- Version names that differ only in case or punctuation (`1.0` and `1_0`) fail with `version-name-clash` and nothing is
  written. `1.0` and `v1.0` clash too in Kotlin, without an error, and in Python, which reports `duplicate-version`; versions
  before the clash may already be written.
- A version named `all` is selected like any other. A spec without versions warns `unused-version`.
- Changing `version` to or from `all` moves the output; delete files left at the old location.

## Sending the version on the wire

The `api-version` option of every client and server target makes the generated code carry the selected
version of a `@versioned` service in a header or query parameter. Without the option nothing is sent or checked, and
unversioned services are never affected. The value is the version enum member's value (`"2024-06-01"`, or the
member name when it has no value), the version selected by the `version` option.

```yaml
targets:
  - "@abhigyakrishna/tspgen-kotlin-ktor-client":     { api-version: { in: header, name: X-Api-Version } }
  - "@abhigyakrishna/tspgen-kotlin-ktor-server":     { api-version: { in: header, name: X-Api-Version } }
  - "@abhigyakrishna/tspgen-ts-nextjs-client":       { api-version: { in: query, name: api-version } }
  - "@abhigyakrishna/tspgen-ts-express-server":      { api-version: { in: header, name: X-Api-Version } }
  - "@abhigyakrishna/tspgen-go-nethttp-client":      { api-version: { in: header, name: X-Api-Version } }
  - "@abhigyakrishna/tspgen-go-gin-server":          { api-version: { in: header, name: X-Api-Version } }
```

`in` is `header` or `query`; `name` is the header or query parameter name.

**Clients**

- Kotlin Ktor: every group client and the `<Service>ApiClient` take a trailing `apiVersion: String? = "2024-06-01"`
  constructor parameter; pass another value to send it, or `null` to send nothing.
- TypeScript (Next.js grouped, flat and Effect clients): `ClientConfig.apiVersion` / `ClientOptions.apiVersion`
  (`string | false`; Effect clients take the config of the client they wrap). Unset sends the generated version; a
  string replaces it; `false` sends none. It overrides a header of the same name in the client's static `headers`.
- Go: `Client.APIVersion` (`*string`): nil sends the generated version, a pointer to another value sends it, a
  pointer to `""` sends none.
- Python: `api_version=`; `None` sends none.
- An operation that declares a parameter of the same name (header names compare case-insensitively) is not given a
  second one: the operation's own value is sent (Kotlin: only that parameter; TypeScript: the parameter wins, and the
  version is sent when the optional parameter is unset). WebSocket operations send the version with their handshake.

**Servers**

- Kotlin Ktor: every operation (WebSocket upgrades aside, and operations that declare the parameter themselves)
  starts by checking the request; a missing or different value throws `BadRequestException`, which `<svc>Errors()`
  answers as 400 with the detail `Missing X-Api-Version header: expected "2024-06-01"` (or `Unsupported …`).
  `<Service>ApiVersion.kt` holds the served version (`<SERVICE>_SERVED_API_VERSION`) and the application attribute
  `<Service>ApiVersionValidation`; `<svc>Module(…, validateApiVersion = false)` (or putting `false` in that
  attribute when you install the routes yourself) turns the check off.
- TypeScript Express: the same check runs in every HTTP route (a `RequestValidationError`, 400, with
  `{ "message": "Missing X-Api-Version header: expected \"2024-06-01\"" }`); the router options take
  `validateApiVersion: false` to accept any value.
- Go (net/http and Gin): every operation checks the value and answers 400 for a missing or different one;
  `server.WithoutAPIVersionValidation()` passed to `NewHandler`/`RegisterRoutes` accepts any value.
- Python: 400 for a missing or different value; `validate_api_version=False` accepts any.
- Authentication runs before the version check, so an unauthenticated request answers 401 first. Python checks the version
  first. Express with `version: all` passes on a different version before authentication.
