# Python

The Python emitter generates a [Pydantic v2](https://docs.pydantic.dev/) models package plus the HTTP operation tables
every Python target shares. Targets add an [httpx](https://www.python-httpx.org/) client (sync and async), a
[FastAPI](https://fastapi.tiangolo.com/) server and a [Django](https://www.djangoproject.com/) server. Generated code
needs Python 3.10+ and `pydantic>=2.11`; each target adds its library (`httpx`, `fastapi`, `django`, and `websockets`
for client WebSockets).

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
(`features.py-typed`). All options are in the [options reference](options.md).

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
- `api_version` when the target's `api-version` option is set (the selected version; `None` to omit it).

Streamed responses (SSE, JSON Lines, raw streams) return a `Stream` (`AsyncStream`); close it or use it as a context
manager. Streamed request bodies take any iterable (async iterables on `AsyncClient`); lists are sent with a length,
other iterables chunked. WebSocket operations (`@meta("python", #{ webSocket: true })`) return a
[`websockets`](https://websockets.readthedocs.io/) connection, after sending parameters and credentials.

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

`service.py` declares one abstract class per operation group (`<Group>Service`); every method takes the
`RequestContext` and keyword arguments. Return the success value for the operation's first success status, a `Reply`,
or an iterable (async on FastAPI) for streamed responses; raise `ApiError` for error responses. Methods may be sync or
async. `create_router` registers only the groups it is given, most specific path first. Parameters are validated by
FastAPI (422 on failure) and request bodies by the generated codecs (also 422), so request bodies are not part of the
OpenAPI document; responses are. WebSocket methods receive the `fastapi.WebSocket` after parameters and auth were
checked (failures close it with 1008). Streamed request bodies arrive as async iterators.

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

Clients expand every RFC 6570 path operator. Servers route optional whole-segment parameters (`/opt/{id}`, `{/id}`;
one route per combination) and a trailing `{+path}` catch-all; label, matrix and fragment expressions and optional
parameters inside a segment are reported as `unsupported-server-route` warnings and skipped. Both servers route on the
decoded path, so a path parameter value containing `/` does not reach its route.

## Diagnostics

- `unsupported-operation` (warning): an operation no Python target can represent (`bytes`, file or `unknown` parameters,
  streamed error responses); it is skipped.
- `unsupported-server-route` (warning): a route one server cannot serve; the other targets keep it.
- `unsupported-paging` (warning): an `@list` operation whose paging values are in headers or the request body; it keeps
  its plain method.
- `duplicate-name`, `invalid-package`, `unsupported-type` (errors).

See the [compatibility matrix](compatibility.md) for the full feature list.
