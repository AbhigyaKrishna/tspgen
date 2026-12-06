[← Documentation](README.md) · [Options](options.md#abhigyakrishnatspgen-python) · [Compatibility](compatibility.md)

# Python (`httpx`, FastAPI & Django)

The Python emitter generates a [Pydantic v2](https://docs.pydantic.dev/) models package plus shared HTTP operation tables. Targets add a sync & async [`httpx`](https://www.python-httpx.org/) client, a [FastAPI](https://fastapi.tiangolo.com/) server, and a [Django](https://www.djangoproject.com/) server. Generated code targets Python 3.10+ and `pydantic>=2.11` (plus `httpx`, `fastapi`, `django`, and `websockets` for client WebSockets).

```mermaid
flowchart LR
  SPEC["main.tsp"] --> EM["tspgen-python (Pydantic v2 + operations.py)"]
  EM --> C["python-httpx-client (Sync & Async)"]
  EM --> S1["python-fastapi-server (FastAPI + WS)"]
  EM --> S2["python-django-server (Django URLs)"]
```

**Jump to:**
[Models](#models) ·
[HTTP operations](#http-operations) ·
[httpx client](#httpx-client) ·
[FastAPI server](#fastapi-server) ·
[Django server](#django-server) ·
[Mocks](#mocks) ·
[Swagger UI](#swagger-ui) ·
[Every version at once](#every-version-at-once) ·
[Package files](#package-files) ·
[Optional libraries](#optional-libraries) ·
[Authentication](#authentication) ·
[Diagnostics](#diagnostics)

```yaml
emit:
  - "@abhigyakrishna/tspgen-python"
options:
  "@abhigyakrishna/tspgen-python":
    package: petstore.models          # dotted import path; files go to petstore/models/
    targets:
      - "@abhigyakrishna/tspgen-python-httpx-client":
          package: petstore.client
      - "@abhigyakrishna/tspgen-python-fastapi-server":
          package: petstore.api
      # or
      - "@abhigyakrishna/tspgen-python-django-server":
          package: petstore.web
```

```bash
npm install -D @abhigyakrishna/tspgen-python @abhigyakrishna/tspgen-python-httpx-client \
  @abhigyakrishna/tspgen-python-fastapi-server @abhigyakrishna/tspgen-python-django-server
pip install "pydantic>=2.11" httpx fastapi django   # what the generated code imports
```

Every package is written to the directory of its import path. Parents of a dotted path (`petstore/`) get no
`__init__.py`: they stay namespace packages, so models, client and servers can live in different output directories
(`output-dir` on a target, `models-output-dir` on the emitter). Each package gets a `py.typed` marker
(`features.py-typed`); `features.package-files` adds a `pyproject.toml` ([Package files](#package-files)). All options
are in the [options reference](options.md).

## Models

`<package>/models.py` holds every declaration; `<package>/__init__.py` re-exports them.

| TypeSpec | Python |
|---|---|
| model | `class Pet(_rt.Model)` — a `pydantic.BaseModel`; fields are snake_case with their JSON names as aliases (`born_at`, `klass` for `class`), set by either name, written by the JSON name |
| optional property `name?: T` | `name: T \| None = None`, omitted from the output while unset or `None` |
| optional nullable `note?: T \| null` | `T \| None`; an explicitly set `None` is written as `null`, an unset one is omitted (`model_fields_set`) |
| `extends` | a subclass |
| `@discriminator` base | the base class, plus `AnyPet = Annotated[Union[Dog, Cat], Discriminator("kind")]` used wherever the base is referenced (nested hierarchies nest) |
| `@discriminated` union | one wrapper class per variant (`AccessoryCollar(Collar)` carrying the discriminator, or `{kind, value}` envelopes) in a tagged union alias |
| other unions | `Union[...]` aliases (`Literal` for literal variants) |
| enum | `class Species(str, Enum)` (`int`/`float` for numeric enums, plain `Enum` for mixed values) |
| `...Record<T>` | `extra="allow"` with a typed `__pydantic_extra__: dict[str, T]` |
| template `Page<T>` | `class Page(_rt.Model, Generic[T])` (`Page[Pet]`); `features.generics: false` makes one class per instance |
| tuple `[A, B]` | `tuple[A, B]` alias |
| `int8` … `uint64`, `safeint` | `int` with range-checked aliases (`_rt.Int32`, …); `integer` is an exact `int` |
| `float*` | `float` |
| `decimal`, `decimal128`, `numeric` | `Decimal` sent as an exact JSON number by generated clients and servers |
| `utcDateTime`, `offsetDateTime`, `plainDate`, `plainTime`, `duration` | `datetime`, `date`, `time`, `timedelta` (ISO 8601) |
| `bytes` | `bytes`, base64 in JSON |
| `unknown` | `Any` |
| `@encode` | `_rt.HttpDate` (RFC 7231), `_rt.UnixTimestamp`, `_rt.DurationSeconds`/`Milliseconds`, `_rt.Base64UrlBytes`, `_rt.IntString`, `_rt.BoolString`, `_rt.FloatString`, `Decimal` strings |
| constraints | `annotated_types` bounds (`Ge`, `Lt`, `MinLen`, …) and `_rt.pattern` (Python `re`, searched like JSON Schema) |
| defaults | `Field(default=…, validate_default=True)`; mutable defaults are copied per instance; exact numbers stay exact |

Pydantic serializes a `Decimal` field as a float in `model_dump_json()`. The generated clients and servers send every
digit: they serialize with the `_rt.EXACT` context and `_rt.exact_json`, and decode long numbers with
`_rt.validate_json`. Use the same helpers to keep exact numbers in your own JSON.

`features.enum-unknown` makes enums decode unknown values to pseudo-members named `UNKNOWN` that keep (and re-encode)
the received value. `features.lifecycle-models` generates create/update/read payload models from HTTP visibility.
Types with the same name in different namespaces get their closest namespaces as a prefix: `Cats.Info` and `Dogs.Info`
become `CatsInfo` and `DogsInfo`. Only clashing names change; names no namespace tells apart (`Cat` and `cat`) are
`duplicate-name` errors.

`@doc` comments become docstrings and field descriptions (`features.docs`, overridable per declaration with
`@meta("python", #{ features: #{ docs: false } })`). The `extra` option sets how models without additional properties
treat unknown JSON keys (`ignore`, the default, `allow` or `forbid`).

## HTTP operations

`<package>/operations.py` describes each operation once (`PETS_READ = _api.OperationSpec(...)`: path, parameters,
body, responses, auth, paging), and `<package>/api.py` is the runtime both sides use:

- `ApiError(status, body, headers=…)` — raised by clients for error statuses (`body` is the declared error model, else
  the text); raised by services to answer with an error (the status may be left out when the body's type is declared
  for one error status).
- `Reply(body, status, headers)` — returned by clients when an operation declares several success statuses or
  response headers; returned by services to choose them (several responses with one status are told apart by the
  `content-type` the service sets).
- `File(content, filename, content_type)` — `Http.File` bodies, file parts and downloads.
- `SseEvent(data, event, id, retry)`, `Stream` / `AsyncStream` — streamed responses.
- `RequestContext` (`request`, `principals`, `last_event_id`) — passed to services.
- `Authenticator` — server-side credential checks.

Multipart bodies are dataclasses in the models module (`PhotoUpload(caption=…, photo=File(…), extras=[…])`); tuple-form
bodies have `item1`, `item2`, … fields and their unnamed parts travel as `part1`, `part2`, ….

Dates in header parameters are HTTP dates (`Tue, 15 Nov 2022 12:45:26 GMT`) unless `@encode` says otherwise;
`@encode("rfc3339")` gives ISO 8601. `bytes` parameters are base64 text (`@encode` with `base64url` changes it). Response
headers are plain strings in `Reply.headers`: services write dates there as text themselves.

Bodies with `application/merge-patch+json` send properties set to `None` as `null`; leave a property unset to keep it.

### XML

Model bodies with an XML content type are sent and read as XML, by the client and both servers. `@typespec/xml`
decorators set names, attributes, namespaces and unwrapped arrays; without it, names are the TypeSpec names. No extra
Python package is needed.

```typespec
@Xml.name("XmlBook")
model Book {
  @Xml.attribute id: int32;
  title: string;
  @Xml.unwrapped @Xml.name("Author") authors: string[];
}
```

`Book(id=1, title="x", authors=["a", "b"])` is sent as
`<XmlBook id="1"><title>x</title><Author>a</Author><Author>b</Author></XmlBook>` after an XML declaration.

A body that offers both JSON and XML uses JSON. A string body is sent as it is. Operations whose body XML cannot carry are
skipped with `unsupported-operation`: bodies that are not models, unions of models, values of mixed types
(`string | int32`), nested arrays, arrays with nulls, `unknown`, XML parts in multipart bodies and XML event payloads.

### Shared routes

`@sharedRoute` operations with one method and path become one route. Servers choose by `Content-Type` if the operations
take different request types, then by `Accept`; they answer 415 or 406 when nothing fits. Clients send the operation's
`Accept`. An operation that neither header tells apart from an earlier one is skipped with `unsupported-server-route`.

## httpx client

```python
from petstore.client import AsyncClient, Client, ApiError

with Client("https://api.example.com", bearer_auth="token") as client:
    pet = client.pets.read(1)
    for pet in client.pets.list_items(limit=50):     # @list operations: <op>_pages / <op>_items
        ...
    with client.feed.watch() as events:              # server-sent events
        for event in events:
            print(event.event, event.data)

async with AsyncClient("https://api.example.com") as client:
    pet = await client.pets.read(1)
```

Groups are attributes (`client.pets`); required parameters are positional, optional ones keyword-only. A client takes:

- one argument per auth scheme (`bearer_auth`, `api_key_auth`, `basic_auth=(user, password)`, …), each a value or a
  callable returning one per request; `custom_auth(scheme, request)` applies schemes without generated support;
  `on_unauthorized()` runs after a 401 and, when it returns true, the request is sent once more;
- `headers`, `timeout`, `http_client` (an `httpx.Client` / `AsyncClient` to reuse; it is not closed);
- `sse_reconnect=SseReconnect(max_attempts, delay)` to resume GET event streams with `Last-Event-ID` and `retry:`;
- the variables of the first `@server` URL, when it has any: `base_url` is then optional. Without variables that URL is
  the default `base_url`;
- `retry` with `features.retry`;
- `api_version` when the target's `api-version` option is set (the selected version; `None` to omit it).

Streamed responses (SSE, JSON Lines, raw streams) return a `Stream` (`AsyncStream`); close it or use it as a context
manager. Streamed request bodies take any iterable (async iterables on `AsyncClient`); lists are sent with a length,
other iterables chunked. WebSocket operations (`@meta("python", #{ webSocket: true })`) return a
[`websockets`](https://websockets.readthedocs.io/) connection, after sending parameters and credentials.

For `@server("https://{region}.example.com/{stage}", "main", { region: string, stage: "v1" | "v2" = "v2" })`:

```python
Client(region="eu")                 # https://eu.example.com/v2
Client("http://localhost:8000")     # the variables are not used
```

A variable without a default is required unless `base_url` is given; a value not in its list raises `ValueError`.

`@list` operations get `<op>_pages` and `<op>_items`. Links and continuation tokens may be in the body or in response
headers; with header values every page is a `Reply`. A next link is followed with GET, whatever the operation's method.
Links to another origin are sent without credentials. A link or token returned twice raises `RuntimeError`.

### Retries

`features.retry` adds `RetryPolicy`. Nothing is retried until you pass one:

```python
from petstore.client import Client, RetryPolicy

client = Client("https://api.example.com", retry=RetryPolicy(max_retries=5))
```

It retries connection failures, timeouts and the statuses 408, 429, 500, 502, 503 and 504, with growing random waits or
the server's `Retry-After`. Only GET, HEAD, PUT, DELETE, OPTIONS and TRACE are retried unless `retry_unsafe=True`.
Streamed request bodies are never retried. Other fields: `base_delay`, `max_delay`, `max_retry_after` (a longer
`Retry-After` is not retried) and `statuses`. Closing the sync client ends a wait.

### Page links

`features.page-links` adds `<op>_prev_page`, `<op>_first_page` and `<op>_last_page` for the links an operation declares:

```python
page = client.pets.list()
previous = client.pets.list_prev_page(page)   # None without the link
```

### Boolean HEAD

With `features.head-as-boolean`, HEAD operations return `True` for 2xx and `False` for 404; other statuses raise
`ApiError`.

```python
if client.pets.exists(1): ...
```

### Request helpers

`features.request-helpers` adds three things:

```python
from petstore.client import RequestConditions, with_null

reply = client.pets.read(1)
client.pets.save(1, pet, conditions=RequestConditions.unchanged(reply))   # If-Match with the ETag
client.pets.order()                                                       # fills in the Repeatability headers
client.pets.update(1, with_null(Pet(id=1), "name"))                       # {"id":1,"name":null}
```

- `conditions=` is there on operations that declare `If-Match`, `If-None-Match`, `If-Modified-Since` or
  `If-Unmodified-Since`. `RequestConditions` takes `if_match`, `if_none_match`, `if_modified_since` and
  `if_unmodified_since`, or comes from a reply (`unchanged`, `changed`). A condition whose header the operation lacks
  raises `ValueError`.
- `Repeatability-Request-ID` and `Repeatability-First-Sent` are filled in when declared and not passed. Retries send
  the same values.
- `with_null` is there when the API has merge-patch bodies. It returns a copy that sends `null` for these optional
  properties.

These headers become keyword arguments, even required ones; a required condition given neither way raises `TypeError`.

## FastAPI server

```python
from petstore.api import PetsService, create_app
from petstore.models import NotFound, Pet
from petstore.models.api import ApiError, RequestContext

class Pets(PetsService):
    async def read(self, ctx: RequestContext, *, id: int) -> Pet:
        pet = await db.get(id)
        if pet is None:
            raise ApiError(404, NotFound(message="no such pet"))
        return pet

app = create_app(pets=Pets(), authenticator=MyAuthenticator())
# or: app.include_router(create_router(pets=Pets()))
```

- **Abstract services (`service.py`):** One `<Group>Service` per operation group; methods take `RequestContext` + keyword arguments and may be sync or async.
- **Return & error contract:** Return the success value (or `Reply`, or an async/sync iterable for streams); raise `ApiError` for error responses.
- **Routing & validation:** `create_router` mounts only supplied groups (most specific path first). Decoding/validation failures return `400` (`{"detail": [...]}`); bodies exceeding `max-body-size` (default 1 MiB) return `413`. `GET` routes answer `HEAD` unless an explicit `HEAD` operation exists.
- **Streaming & WebSockets:** Streamed request bodies arrive as async iterators. WebSocket methods receive `fastapi.WebSocket` after parameters and auth pass (failures close with `1008`). *(FastAPI's auto-OpenAPI lists parameters and fixed-status JSON responses, not request bodies.)*

## Django server

```python
# urls.py
from django.urls import include, path
from petstore import web

urlpatterns = [path("api/", include(web.urlpatterns(pets=Pets(), authenticator=MyAuthenticator())))]
```

The service classes are the same, with sync methods. `urlpatterns(...)` returns one CSRF-exempt view per route,
dispatching on the method (405 otherwise); decoding failures answer 400 with `{"detail": [...]}`. Streamed request
bodies arrive as iterators; a chunked (unsized) request body is read only when the WSGI server terminates its input
(`wsgi.input_terminated`, as gunicorn does). Django has no WebSocket routes (`unsupported-server-route`).

## Mocks

`features.mocks` on a server target adds `mocks.py` (services that answer with sample values) and `__main__.py`:

```bash
python -m petstore.api      # HOST and PORT default to 127.0.0.1 and 8000
```

The FastAPI command needs `uvicorn`. In your own code use
`create_app(**mock_services(), authenticator=MockAuthenticator())`;
`MockAuthenticator` accepts any credential, so use it for development only. An operation without a possible sample value
answers 501 (`unsupported-mock` warning).

## Swagger UI

`features.swagger-ui` on a server target serves a Swagger UI page and the OpenAPI document:

```yaml
- "@abhigyakrishna/tspgen-python-fastapi-server":
    package: petstore.api
    openapi-path: openapi.yaml      # file, or http(s) URL
    docs-route: /docs               # default
    openapi-route: /openapi         # default
    features: { swagger-ui: true }
```

A relative file path is read from the process's working directory, on each request. Django needs `openapi-path`; FastAPI
serves its own document without it. `create_app` and `urlpatterns` include both routes and replace FastAPI's `/docs`,
`/redoc` and `/openapi.json`. Elsewhere use `docs_router()` from `petstore.api.routes` or `docs_urlpatterns()` from
`petstore.web.urls`. The routes ask for no credentials. The page loads swagger-ui-dist 5.36.0 from jsDelivr, checked by
hash, so browsers need internet access. A GET operation on the same path is an error.

## Every version at once

`version: all` writes each version to its own directory and adds the version to every package name:

```python
# sys.path has out/v1 and out/v2
from petstore import models_v1, models_v2
from petstore.client_v2 import Client
```

`2024-01` becomes `models_v2024_01`. Versions that get the same name (`1.0` and `v1.0`) are a `duplicate-version` error.
See [versioning](versioning.md#every-version-at-once).

## Package files

`features.package-files` writes `pyproject.toml` and `README.md` beside the packages:

```yaml
features: { package-files: true }
package-name: acme-petstore     # default: the models package's, with hyphens
package-version: 1.2.0          # default: 0.1.0
```

The dependencies cover the built-in targets that have no `output-dir` of their own. With `version: all`, each version is
its own distribution (`acme-petstore-v1`).

## Optional libraries

Like the Go emitter, the Python emitter and targets have opt-in support for common libraries. Each is off by default;
install the library only when you turn its option on.

| Option | Library | Generated code |
|---|---|---|
| emitter `uuid: uuid` | standard library [`uuid`](https://docs.python.org/3/library/uuid.html) | String scalars with `@format("uuid")` (`@format("uuid") scalar uuid extends string;`) as `uuid.UUID` in models, parameters and service signatures; malformed values fail validation (400 on the servers). Defaults are validated into `UUID`s. |
| emitter `email: email-validator` | [`email-validator`](https://pypi.org/project/email-validator/) (`pip install "pydantic[email]"`) | String scalars with `@format("email")` as `pydantic.EmailStr`: syntax-checked (no DNS lookup) when decoding; email-validator normalizes the domain part. |
| httpx client `features.http2` | [`h2`](https://pypi.org/project/h2/) (`pip install "httpx[http2]"`) | The clients a transport creates are `httpx.Client(http2=True)` / `httpx.AsyncClient(http2=True)`; an `http_client` you pass is used as is. |
| httpx client `features.opentelemetry` | [`opentelemetry-instrumentation-httpx`](https://pypi.org/project/opentelemetry-instrumentation-httpx/) | The default client is instrumented with `HTTPXClientInstrumentor.instrument_client` (client spans, trace-context propagation); an `http_client` you pass is used as is. |
| FastAPI `features.opentelemetry` | [`opentelemetry-instrumentation-fastapi`](https://pypi.org/project/opentelemetry-instrumentation-fastapi/) | `create_app` calls `FastAPIInstrumentor.instrument_app` (server spans named by route, `GET /pets/{id}`). Routers from `create_router` are traced by instrumenting the application you include them in. |
| Django `features.opentelemetry` | [`opentelemetry-api`](https://pypi.org/project/opentelemetry-api/) | Each generated view runs in a server span named by the full matched route (`GET /api/pets/<str:id>`), continuing the propagated trace context, with `http.request.method`, `http.route` and `http.response.status_code`; 5xx responses and exceptions mark the span as an error. The span ends when the view returns, before a streamed body is sent. |

Spans use the global OpenTelemetry tracer provider and propagators; configure the SDK and exporters in your application.

```yaml
options:
  "@abhigyakrishna/tspgen-python":
    uuid: uuid
    email: email-validator
    targets:
      - "@abhigyakrishna/tspgen-python-httpx-client": { features: { http2: true, opentelemetry: true } }
      - "@abhigyakrishna/tspgen-python-fastapi-server": { features: { opentelemetry: true } }
```

## Authentication

```python
from petstore.models.api import Authenticator

class MyAuthenticator(Authenticator):
    def authenticate(self, scheme, credential, ctx):
        if scheme.kind == "bearer":
            return users.by_token(credential)          # principal, or None to reject
        if scheme.kind == "basic":
            username, password = credential
            ...
        if scheme.kind == "custom":
            return verify_signature(credential)         # credential is the request
```

Servers check each operation's `@useAuth` alternatives (any alternative; every scheme in it) and answer 401 with a
`WWW-Authenticate` challenge when none is satisfied. Principals are in `ctx.principals[scheme.attr]`.

## Paths and routing

Clients expand every RFC 6570 path operator. Both servers route them too, except fragments:

| Path | Example |
|---|---|
| `/list/{ids}` | `/list/a,b` |
| `/point/{at}`, a model | `/point/x,1,y,2` |
| `/label{.ext}`, `/labels{.exts*}` | `/label.json`, `/labels.a.b` |
| `/matrix{;ids}`, `/matrix{;ids*}` | `/matrix;ids=1,2`, `/matrix;ids=1;ids=2` |
| `/point{;at*}`, a model | `/point;x=1;y=2` |
| `/segments{/parts*}` | `/segments/a/b` |
| `/deep/{+path}/end` | `/deep/x/y/end` |

Optional parameters add one route per combination, also inside a segment (`/opt{.ext}`). `{#fragment}` operations are
skipped with `unsupported-server-route`. Nested values inside a path model travel as JSON.

Servers see the decoded path. So a value containing `/` only reaches `{+path}` and `{/parts*}` routes, and a list item
containing the separator (`,` in `{ids}`) is split.

## Diagnostics

| Diagnostic | Level | Trigger |
|---|---|---|
| `unsupported-operation` | Warning | Operation skipped (file/`unknown` params, streamed errors, XML limits) |
| `unsupported-server-route` | Warning | Route skipped by one server (e.g. WebSockets on Django); other targets keep it |
| `unsupported-paging` | Warning | `@list` operation with multiple successes, non-body items, or body paging params keeps plain method |
| `unsupported-mock` | Warning | Mock without a sample value answers `501` |
| `duplicate-version` | Error | Two versions normalize to the same Python package name under `version: all` |
| `duplicate-name`, `invalid-package`, `unsupported-type` | Error | Invalid identifier/package/type configuration |

See the [compatibility matrix](compatibility.md) for the full feature list.
