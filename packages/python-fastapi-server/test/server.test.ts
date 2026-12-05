import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FEATURES_SPEC, HTTP_SPEC, pythonInterpreter, runPython } from "../../python/test/python.js";
import { app, emitter, source, TARGETS, Tester } from "../../python/test/tester.js";

const features = source(readFileSync(FEATURES_SPEC, "utf8"));
const http = readFileSync(HTTP_SPEC, "utf8");

const EDGES = `
  @service namespace S;
  model Pet { id: int32; name: string; }
  @route("/p")
  interface Pets {
    @get @route("/q") q(@query n: int32, @query d?: duration): Pet;
    @get @route("/{id}") read(@path id: int32): Pet;
    @get @route("/sec") @useAuth(BearerAuth) sec(@query n: int32): Pet;
    @post @route("/echo") echo(...Http.Streams.JsonlStream<Pet>): Http.Streams.JsonlStream<Pet>;
    @post @route("/text") txt(@header contentType: "text/plain", @body b: string): string;
  }
`;

const EDGES_CHECK = `
import asyncio, json, sys, warnings
warnings.filterwarnings("ignore")
from fastapi.testclient import TestClient
from app.models import api as _api, models as m
from app.server.routes import create_app

class Pets:
    async def q(self, ctx, n, d=None): return m.Pet(id=n, name=str(d))
    async def read(self, ctx, id): return m.Pet(id=id, name="x")
    async def sec(self, ctx, n): return m.Pet(id=n, name="s")
    async def echo(self, ctx, body):
        async def items():
            async for pet in body:
                yield pet
        return items()
    async def txt(self, ctx, b): return str(len(b))

app = create_app(pets=Pets(), authenticator=_api.Authenticator())
client = TestClient(app, raise_server_exceptions=False)

def check(label, ok):
    if not ok:
        print("FAIL", label)
        sys.exit(1)

r = client.get("/p/sec?n=abc")
check("auth before validation", r.status_code == 401)
r = client.get("/p/q?n=abc")
check("400 for bad query", r.status_code == 400 and r.json()["detail"][0]["loc"] == ["query", "n"])
check("400 for bad path", client.get("/p/abc").status_code == 400)
check("first repeated scalar", client.get("/p/q?n=1&n=2").json()["id"] == 1)
check("shared duration codec", client.get("/p/q?n=1&d=10").json()["name"] == "0:00:10")
r = client.head("/p/1")
check("HEAD", r.status_code == 200 and r.content == b"" and r.headers["content-length"] == str(len(client.get("/p/1").content)))
check("body limit", client.post("/p/text", content=b"x" * 65, headers={"content-type": "text/plain"}).status_code == 413)
check("body within limit", client.post("/p/text", content=b"x" * 64, headers={"content-type": "text/plain"}).status_code == 200)

def chunked(size):
    for _ in range(size):
        yield b"x"
check("chunked body limit", client.post("/p/text", content=chunked(65), headers={"content-type": "text/plain"}).status_code == 413)

async def duplex():
    lines = [(json.dumps({"id": i, "name": "p"}) + "\\n").encode() for i in range(5)]
    sent = []
    async def receive():
        await asyncio.sleep(0.01)
        if lines:
            return {"type": "http.request", "body": lines.pop(0), "more_body": bool(lines)}
        await asyncio.sleep(10)
        return {"type": "http.disconnect"}
    async def send(message):
        sent.append(message)
    scope = {
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"}, "http_version": "1.1", "method": "POST",
        "scheme": "http", "path": "/p/echo", "raw_path": b"/p/echo", "root_path": "", "query_string": b"",
        "headers": [(b"content-type", b"application/jsonl"), (b"host", b"test")], "server": ("test", 80), "client": None,
    }
    await asyncio.wait_for(app(scope, receive, send), 5)
    return b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")

check("duplex stream keeps every request item", asyncio.run(duplex()).count(b"\\n") == 5)
print("PASS")
`;

const edges = Tester.import("@typespec/http/streams").emit("@abhigyakrishna/tspgen-python", {
  package: "app.models",
  targets: [{ [TARGETS.fastapi]: { package: "app.server", "max-body-size": 64 } }],
});

describe("FastAPI server", () => {
  it("emits services, routes most specific first, and the app factory", async () => {
    const { outputs } = await app("fastapi").compile(features);
    const routes = outputs["app/server/routes.py"];
    expect(outputs["app/server/service.py"]).toContain("class PetsService(_abc.ABC):");
    expect(outputs["app/server/service.py"]).toMatch(
      /async def read\(\n\s+self,\n\s+ctx: _api.RequestContext,\n\s+\*,\n\s+id: /,
    );
    expect(routes).toContain("def create_router(");
    expect(routes).toContain("def create_app(**services: _t.Any) -> fastapi.FastAPI:");
    expect(routes.indexOf('"/pets/failure"')).toBeLessThan(routes.indexOf('"/pets/{id}"'));
    expect(routes).toContain("openapi_extra=_parameters(spec, path)");
    expect(routes).not.toContain("fastapi.Header(");
    expect(outputs["app/server/__init__.py"]).toContain("from .routes import create_app, create_router");
  });

  it("routes optional segments and reserved expansion, and reports what it cannot route", async () => {
    const [{ outputs }, diagnostics] = await emitter({ targets: [{ [TARGETS.fastapi]: {} }] }).compileAndDiagnose(`
      @service namespace S;
      model E { a?: string; }
      @get @route("/opt/{id}") op simple(@path id?: string): E;
      @get @route("/files/{+path}") op reserved(@path path: string): E;
      @get @route("/label{#ext}") op label(@path ext: string): E;
    `);
    const routes = outputs["server/routes.py"];
    expect(routes).toContain('"/opt/{id}"');
    expect(routes).toContain('"/opt/"');
    expect(routes).toContain('"/files/{path:path}"');
    expect(diagnostics.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-python/unsupported-server-route");
    expect(routes).not.toContain("label");
  });

  it("serves WebSockets and validates the API version", async () => {
    const { outputs } = await emitter({
      version: "v1",
      targets: [{ [TARGETS.fastapi]: { "api-version": { in: "header", name: "X-Api-Version" } } }],
    }).compile(`
      @TypeSpec.Versioning.versioned(Versions) @service namespace S;
      enum Versions { v1 }
      @TspGen.meta("python", #{ webSocket: true }) @get @route("/ws") op chat(): void;
    `);
    expect(outputs["server/routes.py"]).toContain("@router.websocket(path)");
  });

  it("validates its options", async () => {
    for (const options of [{ package: "bad name" }, { package: "models" }, { unknown: true }]) {
      const [, diagnostics] = await emitter({ targets: [{ [TARGETS.fastapi]: options }] }).compileAndDiagnose(
        "@service namespace S; model A { a: string; }",
      );
      expect(diagnostics.length).toBeGreaterThan(0);
    }
  });

  it("decodes every parameter after authentication, answers 400, serves HEAD and limits request bodies", async () => {
    const { outputs } = await edges.compile(EDGES);
    const routes = outputs["app/server/routes.py"];
    expect(routes).toContain("_MAX_BODY_SIZE = 64");
    expect(routes).toContain('methods=["HEAD"]');
    expect(routes).not.toContain("fastapi.Query(");
    expect(routes).not.toContain("RequestValidationError");
  });

  it.skipIf(!pythonInterpreter())(
    "authenticates before decoding, answers 400, serves HEAD, limits bodies and keeps duplex request streams",
    async () => {
      const { outputs } = await edges.compile(EDGES);
      expect(runPython({ ...outputs, "edges_check.py": EDGES_CHECK }, "edges_check.py")).toContain("PASS");
    },
    180000,
  );

  it.skipIf(!pythonInterpreter())(
    "serves the shared features contract to the generated clients",
    async () => {
      const { outputs } = await app("fastapi").compile(features);
      expect(runPython(outputs, "features_roundtrip.py", ["fastapi"])).toContain("PASS");
    },
    180000,
  );

  it.skipIf(!pythonInterpreter())(
    "serves auth, encodings, text/bytes bodies, replies and delimited arrays",
    async () => {
      const { outputs } = await app("fastapi").compile(http);
      expect(runPython(outputs, "http_roundtrip.py", ["fastapi"])).toContain("PASS");
    },
    180000,
  );
});
