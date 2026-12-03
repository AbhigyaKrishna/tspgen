/** Specs and checks both servers' dispatch and mock tests share. */
export const SHARED = `
  @service namespace S;
  model A { a: string; }
  model B { b: string; }
  @route("/v/{id}") interface Views {
    @sharedRoute @get json(@path id: string, @header accept: "application/json"): { @header contentType: "application/json"; @body body: A };
    @sharedRoute @get png(@path id: string, @header accept: "image/png"): { @header contentType: "image/png"; @body body: bytes };
    @sharedRoute @get text(@path id: string): { @header contentType: "text/plain"; @body body: string };
  }
  @route("/w") interface Writes {
    @sharedRoute @post json(@header contentType: "application/json", @body body: A): string;
    @sharedRoute @post merge(@header contentType: "application/merge-patch+json", @body body: B): string;
    @sharedRoute @post text(@header contentType: "text/plain", @body body: string): string;
  }
  @route("/c") interface Clash {
    @sharedRoute @get one(@query a?: string): A;
    @sharedRoute @get two(@query b?: string): B;
  }
`;

export const SHARED_CHECK = `
import sys
from harness import sync_client
from app.client import Client
from app.models import A, B

class Views:
    def json(self, ctx, id, accept): return A(a=id + accept)
    def png(self, ctx, id, accept): return b"png"
    def text(self, ctx, id): return id
class Writes:
    def json(self, ctx, body): return "json" + body.a
    def merge(self, ctx, body): return "merge" + body.b
    def text(self, ctx, body): return "text" + body

http = sync_client(sys.argv[1], "app.server", {"views": Views(), "writes": Writes()})
def get(accept):
    r = http.get("http://t/v/1", headers={"accept": accept})
    return r.status_code, r.headers["content-type"].split(";")[0]
J, P, T = "application/json", "image/png", "text/plain"
for accept, expected in {
    J: J, P: P, T: T, "*/*": J, "image/*": P, "IMAGE/PNG": P, "text/*;q=0.5, image/png;q=0.4": T,
    "application/json;q=0, */*;q=0.1": P, "*/*;q=0.1, text/plain": T, "application/json;q=0.2, image/*;q=0.9": P,
}.items():
    assert get(accept) == (200, expected), (accept, get(accept))
for accept in ("application/pdf", "*/*;q=0", "text/html", "image/png;q=0"):
    assert get(accept)[0] == 406, (accept, get(accept))
assert http.get("http://t/v/1", headers={"accept": "*/*"}).json() == {"a": "1application/json"}
assert http.head("http://t/v/1", headers={"accept": P}).headers["content-type"].startswith(P)
def post(ct, body):
    r = http.post("http://t/w", content=body, headers={"content-type": ct} if ct else {})
    return r.status_code, r.text
assert post("application/json; charset=utf-8", b'{"a":"x"}') == (200, 'jsonx'), post(J, b'{"a":"x"}')
assert post("application/merge-patch+json", b'{"b":"x"}') == (200, 'mergex')
assert post(T, b"x") == (200, 'textx')
assert post("application/xml", b"x")[0] == 415 and post(None, b"x")[0] == 415
with Client("http://t", http_client=http) as c:
    assert c.views.json("i", J) == A(a="i" + J) and c.views.png("i", P) == b"png" and c.views.text("i") == "i"
    assert c.writes.merge(B(b="q")) == "mergeq" and c.writes.text("q") == "textq"
if sys.argv[1] == "fastapi":
    only = sync_client("fastapi", "app.server", {"writes": Writes()})
    assert only.get("http://t/v/1").status_code == 404 and only.post("http://t/w", content=b"x", headers={"content-type": T}).status_code == 200
else:
    from app.server.urls import urlpatterns
    assert [str(p.pattern) for p in urlpatterns(writes=Writes())] == ["w"]
print("PASS")
`;

export const MOCKS = `
  @service @useAuth(BearerAuth) namespace S;
  enum Color { red, green }
  @discriminator("kind") model Shape { kind: string; }
  model Circle extends Shape { kind: "circle"; @minValue(5) radius: int32; }
  model Node { next?: Node; kids: Node[]; }
  union Either { string, int32 }
  model Pet {
    @pattern("^[A-Z]{2}\\\\d{3,}$") @minLength(8) code: string;
    @minLength(20) long: string; @maxLength(2) short: string;
    @minValueExclusive(0) @maxValue(0.5) ratio: float64; @maxValue(-3) low: int64;
    @minItems(2) tags: string[]; at: utcDateTime; day: plainDate; wait: duration; data: bytes; color: Color;
    shape: Shape; node: Node; either: Either; map: Record<int32>; maybe: string | null; @encode(string) big: int64;
  }
  model Bad { @pattern("^(?=x)y$") code: string; }
  @get @route("/pet") op pet(): Pet;
  @get @route("/headers") op headers(): { @statusCode _: 202; @header tag: string; @body body: Pet };
  @get @route("/bytes") op raw(): { @header contentType: "image/png"; @body body: bytes };
  @get @route("/text") op text(): { @header contentType: "text/plain"; @body body: string };
  @delete @route("/gone") op gone(): void;
  @get @route("/bad") op bad(): Bad;
`;

export const MOCKS_CHECK = `
import importlib, sys
import httpx
from app.client import ApiError, Client
from app.models import Pet

main = importlib.import_module("app.server.__main__")
if sys.argv[1] == "fastapi":
    from fastapi.testclient import TestClient
    http = TestClient(main.app)
else:
    http = httpx.Client(transport=httpx.WSGITransport(app=main.application))
with Client("http://localhost", http_client=http, bearer_auth="any") as c:
    pet = c.s.pet()
    assert isinstance(pet, Pet) and len(pet.code) >= 8 and len(pet.tags) == 2 and 0 < pet.ratio <= 0.5 and pet.low == -3, pet
    assert pet.shape.radius == 5 and pet.node.kids == []
    reply = c.s.headers()
    assert reply.status == 202 and reply.headers["tag"] == "sample"
    assert c.s.raw() == b"sample" and c.s.text() == "sample" and c.s.gone() is None
    try:
        c.s.bad()
        raise AssertionError("expected 501")
    except ApiError as error:
        assert error.status == 501
print("PASS")
`;

export const PATHS = `
  @service namespace S;
  model Point { x: int32; y: int32; }
  @get @route("/label{.ext}") op label(@path ext: string): string;
  @get @route("/labels{.exts*}") op labels(@path exts: string[]): string[];
  @get @route("/opt{.ext}") op opt(@path ext?: string): string;
  @get @route("/matrix{;id}/rest") op matrix(@path id: int32): int32;
  @get @route("/matrices{;ids*}") op matrices(@path ids: int32[]): int32[];
  @get @route("/matrixlist{;ids}") op matrixList(@path ids: int32[]): int32[];
  @get @route("/point{;at*}") op point(@path at: Point): Point;
  @get @route("/pointlist/{at}") op pointList(@path at: Point): Point;
  @get @route("/segments{/parts*}") op segments(@path parts: string[]): string[];
  @get @route("/mid/a{id}b") op mid(@path id: string): string;
  @get @route("/mid/a{id}") op start(@path id: string): string;
  @get @route("/mid/{id}") op whole(@path id: string): string;
  @get @route("/pair/{a,b}") op pair(@path a: string, @path b: string): string;
  @get @route("/deep/{+path}/end") op deep(@path path: string): string;
  @get @route("/list/{ids}") op list(@path ids: string[]): string[];
`;

export const PATHS_CHECK = `
import sys
import httpx
from harness import sync_client
from app.client import Client
from app.models import Point

class S:
    def label(self, ctx, ext): return ext
    def labels(self, ctx, exts): return exts
    def opt(self, ctx, ext=None): return ext or "none"
    def matrix(self, ctx, id): return id
    def matrices(self, ctx, ids): return ids
    def matrix_list(self, ctx, ids): return ids
    def point(self, ctx, at): return at
    def point_list(self, ctx, at): return at
    def segments(self, ctx, parts): return parts
    def mid(self, ctx, id): return "mid " + id
    def start(self, ctx, id): return "start " + id
    def whole(self, ctx, id): return "whole " + id
    def pair(self, ctx, a, b): return a + "|" + b
    def deep(self, ctx, path): return path
    def list(self, ctx, ids): return ids

CALLS = [
    ("label", ("json",), "/label.json", "json"), ("labels", (["a", "b"],), "/labels.a.b", ["a", "b"]),
    ("matrix", (5,), "/matrix;id=5/rest", 5), ("matrices", ([1, 2],), "/matrices;ids=1;ids=2", [1, 2]),
    ("matrix_list", ([1, 2],), "/matrixlist;ids=1,2", [1, 2]), ("point", (Point(x=1, y=2),), "/point;x=1;y=2", Point(x=1, y=2)),
    ("point_list", (Point(x=1, y=2),), "/pointlist/x,1,y,2", Point(x=1, y=2)), ("segments", (["a", "b"],), "/segments/a/b", ["a", "b"]),
    ("mid", ("x",), "/mid/axb", "mid x"), ("start", ("x",), "/mid/ax", "start x"), ("whole", ("x",), "/mid/x", "whole x"),
    ("pair", ("x", "y"), "/pair/x,y", "x|y"), ("deep", ("x/y",), "/deep/x/y/end", "x/y"), ("list", (["a", "b"],), "/list/a,b", ["a", "b"]),
]
sent = []
http = sync_client(sys.argv[1], "app.server", {"s": S()})
http.event_hooks = {"request": [lambda r: sent.append(r.url.raw_path.decode())], "response": []}
with Client("http://t", http_client=http) as c:
    for name, args, path, expected in CALLS:
        got = getattr(c.s, name)(*args)
        assert got == expected and sent[-1] == path, (name, got, sent[-1])
    assert c.s.opt() == "none" and sent[-1] == "/opt"
    assert c.s.opt(ext="e") == "e" and sent[-1] == "/opt.e"
    assert http.get("http://t/matrix;id=x/rest").status_code == 400
    assert http.get("http://t/pointlist/x,1,y").status_code == 400
    assert http.get("http://t/nothing").status_code == 404
print("PASS")
`;

export const DOCS_CHECK = `
import os, sys
from harness import sync_client
from app.server import _docs
class S:
    def read(self, ctx, id): return id
http = sync_client(sys.argv[1], "app.server", {"s": S()})
open("openapi.yaml", "w").write("openapi: 3.0.0")
page = http.get("http://t/docs")
assert page.status_code == 200 and page.headers["content-type"].startswith("text/html"), page
for asset, digest in (
    ("swagger-ui.css", "sha384-z/AtSaOHGn5MJ5auAHXUypohywlIWLBZo1jeGmhdpVIbCnFhxAH92cwdV41oyINc"),
    ("swagger-ui-bundle.js", "sha384-fUpRgC19yPykTqzdrUbdAg8NTiu16NEKf9U12J+IJWCg8/1mEI8f2+PEIz60Wyd+"),
):
    assert f'"https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0/{asset}" integrity="{digest}" crossorigin="anonymous">' in page.text, page.text
assert 'url: "openapi"' in page.text
doc = http.get("http://t/openapi")
assert doc.content == b"openapi: 3.0.0" and doc.headers["content-type"].startswith("application/yaml"), doc
open("openapi.yaml", "w").write("openapi: 3.1.0")
assert http.get("http://t/openapi").text == "openapi: 3.1.0"
assert http.head("http://t/docs").status_code == 200
assert http.post("http://t/docs").status_code == 405
os.remove("openapi.yaml")
assert http.get("http://t/openapi").status_code == 404
for path in ("/openapi/../_docs.py", "/openapi/%2e%2e/harness.py", "/docs/harness.py", "/openapi.json", "/redoc"):
    assert http.get("http://t" + path).status_code in (400, 404), path
assert http.get("http://t/items/other").text == "other"
_docs.TITLE = "<script>alert(1)</script>"
text = _docs.page("https://x/</script>&", "/docs", "/openapi")
assert "<script>alert" not in text and "x/</script>" not in text and "x3c/script" in text, text
assert _docs.page(None, "/a/docs", "/b/spec").count('url: "../b/spec"') == 1
print("PASS")
`;
