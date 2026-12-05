import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FEATURES_SPEC, HTTP_SPEC, pythonInterpreter, runPython } from "../../python/test/python.js";
import { app, emitter, source, TARGETS, Tester } from "../../python/test/tester.js";

const features = source(readFileSync(FEATURES_SPEC, "utf8"));
const http = readFileSync(HTTP_SPEC, "utf8");

const SHAPES = `
  @service namespace S;
  model Pet { id: string; }
  @route("/pets") interface Pets {
    @get @route("/{id}") read(@path id: string): Pet;
    @delete @route("/{petId}") remove(@path petId: string): void;
    @get @route("/feed") feed(): Http.Streams.JsonlStream<Pet>;
  }
`;

const SHAPES_CHECK = `
import asyncio, sys, time, warnings
warnings.filterwarnings("ignore")
import django
from django.conf import settings
settings.configure(ROOT_URLCONF="check_urls", ALLOWED_HOSTS=["*"], DEBUG=False, SECRET_KEY="test", MIDDLEWARE=[])
django.setup()
import httpx
from app.models import models as m
from app.server.urls import urlpatterns

class Pets:
    def read(self, ctx, id): return m.Pet(id=id)
    def remove(self, ctx, pet_id):
        assert pet_id == "1"
    def feed(self, ctx):
        def items():
            for i in range(3):
                yield m.Pet(id=str(i))
                time.sleep(0.3)
        return items()

module = type(sys)("check_urls")
module.urlpatterns = urlpatterns(pets=Pets())
sys.modules["check_urls"] = module

def check(label, ok):
    if not ok:
        print("FAIL", label)
        sys.exit(1)

from django.core.wsgi import get_wsgi_application
client = httpx.Client(transport=httpx.WSGITransport(app=get_wsgi_application(), raise_app_exceptions=False), base_url="http://test")
check("GET by shape", client.get("/pets/1").json() == {"id": "1"})
check("DELETE by shape", client.delete("/pets/1").status_code == 204)

async def asgi():
    from django.core.asgi import get_asgi_application
    app = get_asgi_application()
    chunks = []
    messages = [{"type": "http.request", "body": b"", "more_body": False}]
    async def receive():
        if messages:
            return messages.pop()
        await asyncio.sleep(30)
        return {"type": "http.disconnect"}
    async def send(message):
        if message["type"] == "http.response.body" and message.get("body"):
            chunks.append(time.monotonic())
    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET", "scheme": "http",
        "path": "/pets/feed", "raw_path": b"/pets/feed", "root_path": "", "query_string": b"", "headers": [],
        "server": ("test", 80), "client": None,
    }
    await app(scope, receive, send)
    return chunks

times = asyncio.run(asgi())
check("ASGI streams chunk by chunk", len(times) == 3 and times[-1] - times[0] > 0.4)
print("PASS")
`;

const shapes = Tester.import("@typespec/http/streams").emit("@abhigyakrishna/tspgen-python", {
  package: "app.models",
  targets: [{ [TARGETS.django]: { package: "app.server" } }],
});

describe("Django server", () => {
  it("emits services and URL patterns, most specific route first", async () => {
    const { outputs } = await app("django").compile(features);
    const urls = outputs["app/server/urls.py"];
    expect(outputs["app/server/service.py"]).toMatch(/    def read\(\n\s+self,/);
    expect(outputs["app/server/service.py"]).not.toContain("async def");
    expect(urls).toContain("def urlpatterns(");
    expect(urls.indexOf('"pets/failure"')).toBeLessThan(urls.indexOf('"pets/<str:p0>"'));
    expect(outputs["app/server/_views.py"]).toContain("return csrf_exempt(handle)");
  });

  it("routes optional segments and reserved expansion; reports WebSockets", async () => {
    const [{ outputs }, diagnostics] = await emitter({ targets: [{ [TARGETS.django]: {} }] }).compileAndDiagnose(`
      @service namespace S;
      model E { a?: string; }
      @get @route("/opt/{id}") op simple(@path id?: string): E;
      @get @route("/files/{+path}") op reserved(@path path: string): E;
      @TspGen.meta("python", #{ webSocket: true }) @get @route("/ws") op chat(): void;
    `);
    const urls = outputs["server/urls.py"];
    expect(urls).toContain('"opt/<str:p0>", "GET", ("id",)');
    expect(urls).toContain('"opt/"');
    expect(urls).toContain('"files/<path:p0>", "GET", ("path",)');
    expect(diagnostics.map((d) => d.message).join("\n")).toContain("Django has no WebSocket support");
  });

  it("validates its options", async () => {
    for (const options of [{ package: "bad name" }, { package: "models" }, { unknown: true }]) {
      const [, diagnostics] = await emitter({ targets: [{ [TARGETS.django]: options }] }).compileAndDiagnose(
        "@service namespace S; model A { a: string; }",
      );
      expect(diagnostics.length).toBeGreaterThan(0);
    }
  });

  it("routes operations by path shape, whatever their path parameters are named", async () => {
    const { outputs } = await shapes.compile(SHAPES);
    const urls = outputs["app/server/urls.py"];
    expect(urls).toContain('("pets/<str:p0>", "GET", ("id",),');
    expect(urls).toContain('("pets/<str:p0>", "DELETE", ("pet_id",),');
  });

  it.skipIf(!pythonInterpreter())(
    "serves operations sharing a path shape and streams under ASGI",
    async () => {
      const { outputs } = await shapes.compile(SHAPES);
      expect(runPython({ ...outputs, "shapes_check.py": SHAPES_CHECK }, "shapes_check.py")).toContain("PASS");
    },
    180000,
  );

  it.skipIf(!pythonInterpreter())(
    "serves the shared features contract to the generated clients",
    async () => {
      const { outputs } = await app("django").compile(features);
      expect(runPython(outputs, "features_roundtrip.py", ["django"])).toContain("PASS");
    },
    180000,
  );

  it.skipIf(!pythonInterpreter())(
    "serves auth, encodings, text/bytes bodies, replies and delimited arrays",
    async () => {
      const { outputs } = await app("django").compile(http);
      expect(runPython(outputs, "http_roundtrip.py", ["django"])).toContain("PASS");
    },
    180000,
  );
});
