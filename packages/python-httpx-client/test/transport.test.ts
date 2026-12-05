import { resolve } from "node:path";
import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { pythonInterpreter, runPython } from "../../python/test/python.js";
import { TARGETS } from "../../python/test/tester.js";

const SseTester = createTester(resolvePath(resolve(import.meta.dirname, "../../../e2e/python")), {
  libraries: [
    "@typespec/http",
    "@typespec/streams",
    "@typespec/events",
    "@typespec/sse",
    "@abhigyakrishna/tspgen-core",
    "@abhigyakrishna/tspgen-python",
  ],
})
  .importLibraries()
  .using("Http");

const SPEC = `
  @service @useAuth(BearerAuth | ApiKeyAuth<ApiKeyLocation.cookie, "sid">)
  namespace S;
  model Pet { id: int32; }
  model Page { @pageItems items: Pet[]; @nextLink next?: string; }
  model TokPage { @pageItems items: Pet[]; @continuationToken token?: string; }
  @TypeSpec.Events.events union Ticks { tick: string }
  @list @get @route("/pets") op list(@header tenant: string, @query q?: string): Page;
  @list @get @route("/tok") op tok(@query @continuationToken token?: string): TokPage;
  @get @route("/flavor") op flavor(@cookie flavor: string): void;
  @get @route("/pet") op pet(): Pet;
  @get @route("/ticks") op ticks(): TypeSpec.SSE.SSEStream<Ticks>;
`;

const CHECK = String.raw`
import asyncio
import httpx
import app.client._transport as transport
from app.client import Client, AsyncClient, ApiError
from app.models.api import SseReconnect

def run(handler, **options):
    return Client("https://api.example", http_client=httpx.Client(transport=httpx.MockTransport(handler)), bearer_auth="SECRET", **options)

seen = []
def paging(request):
    seen.append((str(request.url), request.headers.get("authorization"), request.headers.get("tenant"), request.headers.get("cookie")))
    if request.url.path == "/pets" and "p" not in request.url.params:
        return httpx.Response(200, json={"items": [{"id": 1}], "next": "/pets?p=1"})
    if request.url.host == "api.example":
        return httpx.Response(200, json={"items": [{"id": 2}], "next": "https://evil.example/steal"})
    return httpx.Response(401 if request.headers.get("authorization") else 200, json={"items": [{"id": 9}]})
unauthorized = []
with run(paging, on_unauthorized=lambda: unauthorized.append(1) or True) as c:
    assert [p.id for p in c.s.list_items(tenant="acme", q="x")] == [1, 2, 9]
assert seen[0] == ("https://api.example/pets?q=x", "Bearer SECRET", "acme", None), seen
assert seen[1] == ("https://api.example/pets?p=1", "Bearer SECRET", "acme", None), seen
assert seen[2] == ("https://evil.example/steal", None, None, None), seen
assert unauthorized == []

def loop(request):
    return httpx.Response(200, json={"items": [{"id": 1}], "next": "/pets?p=1"})
with run(loop) as c:
    try:
        list(c.s.list_items(tenant="acme"))
        raise AssertionError("repeated link")
    except RuntimeError as exc:
        assert "returned twice" in str(exc)

count = []
def tok(request):
    count.append(1)
    return httpx.Response(200, json={"items": [{"id": 1}], "token": "same"})
with run(tok) as c:
    try:
        list(c.s.tok_items())
        raise AssertionError("repeated token")
    except RuntimeError as exc:
        assert "returned twice" in str(exc)
assert len(count) == 2, count

async def async_loop():
    async with AsyncClient("https://api.example", http_client=httpx.AsyncClient(transport=httpx.MockTransport(tok))) as c:
        try:
            [p async for p in c.s.tok_items()]
            raise AssertionError("repeated token")
        except RuntimeError as exc:
            assert "returned twice" in str(exc)
asyncio.run(async_loop())

cookies = []
with run(lambda r: cookies.append(r.headers.get("cookie")) or httpx.Response(204)) as c:
    c.s.flavor(flavor="vanilla; sid=ATTACKER")
assert cookies == ["flavor=vanilla%3B%20sid%3DATTACKER"] or cookies == ["flavor=vanilla%3B%20sid=ATTACKER"], cookies

sleeps = []
transport.time.sleep = sleeps.append
def sse(failure):
    calls = []
    def handler(request):
        calls.append(request.headers.get("last-event-id"))
        if len(calls) == 1:
            return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=b"id: 7\nretry: 100000000000\nevent: tick\ndata: a\n\n")
        if len(calls) == 2:
            return failure(request)
        if len(calls) == 3:
            return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=b"event: tick\ndata: b\n\n")
        return httpx.Response(204)
    with run(handler, sse_reconnect=SseReconnect(max_attempts=3, delay=0.01)) as c:
        events = [e.data for e in c.s.ticks()]
    return events, calls

def refuse(request):
    raise httpx.ConnectError("refused", request=request)
for failure in (refuse, lambda r: httpx.Response(503)):
    sleeps.clear()
    events, calls = sse(failure)
    assert events == ["a", "b"], events
    assert calls == [None, "7", "7", "7"], calls
    assert max(sleeps) <= 30.0, sleeps
events, calls = sse(lambda r: httpx.Response(204))
assert events == ["a"] and len(calls) == 2, (events, calls)

def unavailable(request):
    if request.headers.get("last-event-id") is None:
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=b"id: 1\nevent: tick\ndata: a\n\n")
    return httpx.Response(503)
with run(unavailable, sse_reconnect=SseReconnect(max_attempts=2, delay=0.01)) as c:
    try:
        list(c.s.ticks())
        raise AssertionError("exhausted reconnects")
    except ApiError as exc:
        assert exc.status == 503

if transport._MAX_RESPONSE_SIZE:
    with run(lambda r: httpx.Response(200, json={"id": 1, "pad": "x" * 100})) as c:
        try:
            c.s.pet()
            raise AssertionError("oversize body")
        except ApiError as exc:
            assert exc.status == 200 and "exceeds" in str(exc.body)
    with run(lambda r: httpx.Response(200, json={"id": 1})) as c:
        assert c.s.pet().id == 1
print("PASS")
`;

describe("httpx client transport", () => {
  it.skipIf(!pythonInterpreter())(
    "guards paging, SSE reconnects, cookies and response sizes",
    async () => {
      for (const size of [0, 64]) {
        const { outputs } = await SseTester.emit("@abhigyakrishna/tspgen-python", {
          package: "app.models",
          targets: [{ [TARGETS.client]: { package: "app.client", ...(size ? { "max-response-size": size } : {}) } }],
        }).compile(SPEC);
        expect(runPython({ ...outputs, "transport_check.py": CHECK }, "transport_check.py")).toContain("PASS");
      }
    },
    240000,
  );
});
