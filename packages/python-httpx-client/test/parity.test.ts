import { describe, expect, it } from "vitest";
import { pythonInterpreter, runPython } from "../../python/test/python.js";
import { emitter, TARGETS } from "../../python/test/tester.js";

const SPEC = `
  @service
  @server("https://{region}.example.com/{stage}", "main", { region: string, stage: "v1" | "v2" = "v2" })
  namespace S;
  model Pet { id: int32; }
  model Links { @pageItems items: Pet[]; @nextLink next?: string; @prevLink prev?: string; @firstLink first?: string; @lastLink last?: string; }
  model Filter { f: string; }
  @get @route("/pet") op pet(): Pet;
  @post @route("/pet") op make(@body pet: Pet): Pet;
  @put @route("/raw") op raw(@header contentType: "application/jsonl", @body body: string): Pet;
  @head @route("/pet/{id}") op has(@path id: string): { @statusCode _: 200; @header etag?: string };
  @list @get @route("/tok") op tok(@header @continuationToken token?: string): { @pageItems items: Pet[]; @continuationToken @header("next-token") next?: string };
  @list @get @route("/links") op links(@query page?: int32): Links;
  @list @post @route("/search") op search(@body filter: Filter): Links;
`;

const build = (features: Record<string, boolean>) =>
  emitter({ package: "app.models", targets: [{ [TARGETS.client]: { package: "app.client", features } }] });
const ALL = { retry: true, "page-links": true, "head-as-boolean": true };

const CHECK = `
import asyncio, time, threading, email.utils
import httpx
import app.client._transport as transport
from app.client import ApiError, AsyncClient, Client, RetryPolicy
from app.models import Filter, Pet

def client(handler, **options):
    return Client("http://t", http_client=httpx.Client(transport=httpx.MockTransport(handler)), **options)

def raises(kind, fn):
    try:
        fn()
    except kind as error:
        return error
    raise AssertionError(f"expected {kind}")

# retry
calls = []
def flaky(*answers):
    calls.clear()
    def handler(request):
        calls.append(request)
        answer = answers[min(len(calls), len(answers)) - 1]
        if isinstance(answer, Exception):
            raise answer
        return answer if isinstance(answer, httpx.Response) else httpx.Response(answer, json={"id": 1})
    return handler
fast = RetryPolicy(base_delay=0.001)
with client(flaky(503, 200)) as c:
    assert raises(ApiError, c.s.pet).status == 503 and len(calls) == 1
for status in (408, 429, 500, 502, 503, 504):
    with client(flaky(status, httpx.ConnectError("x"), 200), retry=fast) as c:
        assert c.s.pet().id == 1 and len(calls) == 3
with client(flaky(501, 200), retry=fast) as c:
    assert raises(ApiError, c.s.pet).status == 501 and len(calls) == 1
with client(flaky(503), retry=fast) as c:
    assert raises(ApiError, c.s.pet).status == 503 and len(calls) == 4
with client(flaky(httpx.ReadTimeout("x")), retry=fast) as c:
    raises(httpx.ReadTimeout, c.s.pet)
    assert len(calls) == 4
with client(flaky(503, 200), retry=fast) as c:
    assert raises(ApiError, lambda: c.s.make(Pet(id=1))).status == 503 and len(calls) == 1
with client(flaky(503, 200), retry=RetryPolicy(base_delay=0.001, retry_unsafe=True)) as c:
    assert c.s.make(Pet(id=1)).id == 1 and len(calls) == 2 and calls[1].content == calls[0].content
slow = lambda value: httpx.Response(503, headers={"retry-after": value})
with client(flaky(slow("1"), 200), retry=RetryPolicy(base_delay=0)) as c:
    start = time.monotonic()
    c.s.pet()
    assert time.monotonic() - start >= 0.9
with client(flaky(slow(email.utils.formatdate(time.time() + 3600, usegmt=True)), 200), retry=fast) as c:
    assert raises(ApiError, c.s.pet).status == 503 and len(calls) == 1
delays = [RetryPolicy(base_delay=1, max_delay=4).delay(5) for _ in range(50)]
assert all(0 <= d <= 4 for d in delays) and len(set(delays)) > 10
c = client(flaky(slow("30"), 200), retry=fast)
threading.Timer(0.2, c.close).start()
start = time.monotonic()
raises(RuntimeError, c.s.pet)
assert time.monotonic() - start < 5

async def aio():
    async with AsyncClient("http://t", http_client=httpx.AsyncClient(transport=httpx.MockTransport(flaky(503, httpx.ConnectError("x"), 200))), retry=fast) as a:
        assert (await a.s.pet()).id == 1 and len(calls) == 3
    async with AsyncClient("http://t", http_client=httpx.AsyncClient(transport=httpx.MockTransport(flaky(slow("30")))), retry=fast) as a:
        task = asyncio.create_task(a.s.pet())
        await asyncio.sleep(0.1)
        task.cancel()
        try:
            await task
            raise AssertionError("not cancelled")
        except asyncio.CancelledError:
            pass
        assert len(calls) == 1
    async with AsyncClient("http://t", http_client=httpx.AsyncClient(transport=httpx.MockTransport(tokens))) as a:
        assert [p.id async for p in a.s.tok_items()] == [1, 2]
        assert await a.s.has("1") is True

# header continuation tokens
def tokens(request):
    if request.method == "HEAD":
        return httpx.Response(200)
    if "token" not in request.headers:
        return httpx.Response(200, json={"items": [{"id": 1}]}, headers={"Next-Token": "p2"})
    assert request.headers["token"] == "p2"
    return httpx.Response(200, json={"items": [{"id": 2}]})
with client(tokens) as c:
    assert [p.id for p in c.s.tok_items()] == [1, 2]
    assert [len(p.body.items) for p in c.s.tok_pages()] == [1, 1]
asyncio.run(aio())

# page links
seen = []
def links(request):
    seen.append((request.method, request.url.path, request.content))
    p = request.url.params.get("p")
    body = {"items": [{"id": int(p or 1)}]}
    if p is None: body |= {"next": "/links?p=2", "first": "/links?p=1", "last": "http://t/links?p=9"}
    if p == "2": body |= {"prev": "/links?p=1"}
    return httpx.Response(200, json=body)
with client(links) as c:
    first = c.s.links(page=3)
    assert c.s.links_prev_page(first) is None
    assert c.s.links_last_page(first).items[0].id == 9 and c.s.links_first_page(first).items[0].id == 1
    pages = list(c.s.links_pages())
    assert c.s.links_prev_page(pages[1]).items[0].id == 1
    seen.clear()
    assert [p.id for p in c.s.search_items(Filter(f="x"))] == [1, 2]
    assert [(m, b) for m, _, b in seen] == [("POST", b'{"f":"x"}'), ("GET", b"")], seen

# HEAD
for status, expected in ((200, True), (204, True), (404, False)):
    with client(lambda r: httpx.Response(status)) as c:
        assert c.s.has("1") is expected
with client(lambda r: httpx.Response(500)) as c:
    assert raises(ApiError, lambda: c.s.has("1")).status == 500

# server variables
def url(*args, **kwargs):
    out = []
    with Client(*args, http_client=httpx.Client(transport=httpx.MockTransport(lambda r: out.append(str(r.url)) or httpx.Response(200, json={"id": 1}))), **kwargs) as c:
        c.s.pet()
    return out[0]
assert url(region="eu") == "https://eu.example.com/v2/pet"
assert url(region="us", stage="v1") == "https://us.example.com/v1/pet"
assert url("http://own/x") == "http://own/x/pet" and url(base_url="http://own", stage="v1") == "http://own/pet"
assert "region" in str(raises(ValueError, lambda: Client()))
assert "stage" in str(raises(ValueError, lambda: Client(region="eu", stage="v3")))
assert url(region="{stage}").startswith("https://%7Bstage%7D") or "{stage}" in url(region="{stage}")
print("PASS")
`;

describe("httpx client options", () => {
  it("emits retries, page links and boolean HEAD operations on request only", async () => {
    const off = (await build({}).compile(SPEC)).outputs;
    expect(off["app/client/_retry.py"]).toBeUndefined();
    expect(off["app/client/_transport.py"]).not.toMatch(/retry_delay|exists|linked_page/);
    expect(off["app/client/client.py"]).not.toMatch(/RetryPolicy|_prev_page/);
    expect(off["app/client/client.py"]).toContain("def has(self, id: str) -> _api.Reply[None]:");
    const { outputs } = await build(ALL).compile(SPEC);
    const client = outputs["app/client/client.py"];
    expect(client).toContain("        retry: RetryPolicy | None = None,");
    expect(client).toContain("def has(self, id: str) -> bool:");
    expect(client).toContain(
      "def links_prev_page(self, current_page: _m.Links, *, page: _rt.Int32 | None = None) -> _m.Links | None:",
    );
    expect(client).toContain(
      "def tok_pages(self, *, token: str | None = None) -> _t.Iterator[_api.Reply[_m.TokResponse]]:",
    );
    expect(outputs["app/client/__init__.py"]).toContain("from ._retry import RetryPolicy");
  });

  it("takes the server URL variables unless a base URL is given", async () => {
    const { outputs } = await build({}).compile(SPEC);
    const client = outputs["app/client/client.py"];
    expect(client).toContain(
      '        base_url: str | None = None,\n        *,\n        region: str | None = None,\n        stage: _t.Literal["v1", "v2"] = "v2",',
    );
    const plain = await build({}).compile('@service @server("https://x.example", "x") namespace S; op read(): string;');
    expect(plain.outputs["app/client/client.py"]).toContain('        base_url: str = "https://x.example",');
    expect(plain.outputs["app/client/client.py"]).not.toContain("_server_url");
  });

  it.skipIf(!pythonInterpreter())(
    "retries, pages, answers HEAD and fills in server URLs",
    async () => {
      const { outputs } = await build(ALL).compile(SPEC);
      expect(runPython({ ...outputs, "options_check.py": CHECK }, "options_check.py")).toContain("PASS");
    },
    240000,
  );
});

const HELPED = `
  @service namespace S;
  model Doc { id: int32; title?: string; count?: int32 = 1; }
  model Saved { @statusCode _: 200; @header etag: string; @header("Last-Modified") modified?: utcDateTime; @body doc: Doc; }
  @get @route("/doc") op read(@header ifNoneMatch?: string, @header ifModifiedSince?: utcDateTime): Saved;
  @put @route("/doc") op save(@header ifMatch: string, @header ifUnmodifiedSince?: utcDateTime, @body doc: Doc): Saved;
  @post @route("/make") op make(@header("Repeatability-Request-ID") id: string, @header("Repeatability-First-Sent") sent?: utcDateTime, @body doc: Doc): void;
  @patch(#{ implicitOptionality: false }) @route("/doc") op patch(@header contentType: "application/merge-patch+json", @body doc: Doc): void;
  @get @route("/plain") op plain(@header other?: string): void;
`;

const HELPED_CHECK = `
import datetime, json, uuid
import httpx
from app.client import Client, RequestConditions, RetryPolicy, with_null
from app.models import Doc

WHEN = datetime.datetime(2022, 8, 26, 14, 38, tzinfo=datetime.timezone.utc)
sent = []
headers = {"etag": '"v1"', "last-modified": "Fri, 26 Aug 2022 14:38:00 GMT"}
def handler(request):
    sent.append(request)
    if request.url.path == "/make" and len([r for r in sent if r.url.path == "/make"]) % 2:
        return httpx.Response(503)
    return httpx.Response(200, json={"id": 1}, headers=headers) if request.method in ("GET", "PUT") and request.url.path == "/doc" else httpx.Response(204)
def raises(kind, fn):
    try:
        fn()
    except kind:
        return
    raise AssertionError(f"expected {kind}")
c = Client("http://t", http_client=httpx.Client(transport=httpx.MockTransport(handler)), retry=RetryPolicy(base_delay=0, retry_unsafe=True))
got = c.s.read()
assert "if-none-match" not in sent[-1].headers
c.s.read(conditions=RequestConditions.changed(got))
assert sent[-1].headers["if-none-match"] == '"v1"'
c.s.save(Doc(id=1), conditions=RequestConditions.unchanged(got))
assert sent[-1].headers["if-match"] == '"v1"'
c.s.save(Doc(id=1), conditions=RequestConditions(if_match=["a", '"b"'], if_unmodified_since=WHEN))
assert sent[-1].headers["if-match"] == '"a", "b"' and sent[-1].headers["if-unmodified-since"] == "Fri, 26 Aug 2022 14:38:00 GMT"
c.s.save(Doc(id=1), if_match='"mine"', conditions=RequestConditions(if_match="other"))
assert sent[-1].headers["if-match"] == '"mine"'
c.s.read(conditions=RequestConditions(if_modified_since=WHEN, if_none_match="*"))
assert sent[-1].headers["if-modified-since"] == "Fri, 26 Aug 2022 14:38:00 GMT" and sent[-1].headers["if-none-match"] == "*"
raises(TypeError, lambda: c.s.save(Doc(id=1)))
raises(ValueError, lambda: c.s.read(conditions=RequestConditions(if_match="x")))
raises(ValueError, lambda: c.s.read(conditions=RequestConditions(if_none_match='a"\\r\\nX: y')))
headers["etag"] = 'W/"w"'
weak = c.s.read()
assert RequestConditions.unchanged(weak) == RequestConditions(if_unmodified_since=WHEN)
assert RequestConditions.changed(weak) == RequestConditions(if_none_match='W/"w"')
c.s.make(Doc(id=1))
first, second = [r.headers for r in sent[-2:]]
assert uuid.UUID(first["repeatability-request-id"]) and first["repeatability-first-sent"].endswith("GMT")
assert all(first[k] == second[k] for k in ("repeatability-request-id", "repeatability-first-sent"))
c.s.make(Doc(id=1))
assert sent[-1].headers["repeatability-request-id"] != first["repeatability-request-id"]
c.s.make(Doc(id=1), id="mine", sent=WHEN)
assert sent[-1].headers["repeatability-request-id"] == "mine" and sent[-1].headers["repeatability-first-sent"] == "Fri, 26 Aug 2022 14:38:00 GMT"
c.s.patch(with_null(Doc(id=1, title="t"), "title", "count"))
assert json.loads(sent[-1].content) == {"id": 1, "title": None, "count": None}, sent[-1].content
raises(ValueError, lambda: with_null(Doc(id=1), "nope"))
raises(ValueError, lambda: with_null(Doc(id=1), "id"))
print("PASS")
`;

describe("request helpers", () => {
  it("are emitted on request only", async () => {
    const off = (await build({}).compile(HELPED)).outputs;
    expect(off["app/client/_helpers.py"]).toBeUndefined();
    expect(off["app/client/client.py"]).toContain(
      "def make(self, id: str, doc: _m.Doc, *, sent: _rt.HttpDate | None = None)",
    );
    expect(off["app/client/client.py"]).not.toContain("_helpers");
    const on = (await build({ "request-helpers": true }).compile(HELPED)).outputs;
    expect(on["app/client/client.py"]).toContain(
      "def save(self, doc: _m.Doc, *, if_match: str | None = None, if_unmodified_since: _rt.HttpDate | None = None, conditions: _helpers.RequestConditions | None = None)",
    );
    expect(on["app/client/client.py"]).toContain("def plain(self, *, other: str | None = None)");
    const bare = (await build({ "request-helpers": true }).compile("@service namespace S; op read(): string;")).outputs;
    expect(bare["app/client/_helpers.py"]).not.toContain("with_null");
  });

  it.skipIf(!pythonInterpreter())(
    "fill in conditions and repeatability headers and send nulls",
    async () => {
      const { outputs } = await build({ "request-helpers": true, retry: true }).compile(HELPED);
      expect(runPython({ ...outputs, "helped_check.py": HELPED_CHECK }, "helped_check.py")).toContain("PASS");
    },
    180000,
  );
});
