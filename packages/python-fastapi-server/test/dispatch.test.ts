import { describe, expect, it } from "vitest";
import { pythonInterpreter, runPython } from "../../python/test/python.js";
import {
  DOCS_CHECK,
  MOCKS,
  MOCKS_CHECK,
  PATHS,
  PATHS_CHECK,
  SHARED,
  SHARED_CHECK,
} from "../../python/test/server-specs.js";
import { app, emitter, TARGETS } from "../../python/test/tester.js";

describe("fastapi media type dispatch and mocks", () => {
  it("registers one route per method and path, and reports operations nothing tells apart", async () => {
    const [{ outputs }, diagnostics] = await app("fastapi").compileAndDiagnose(SHARED);
    const messages = diagnostics
      .filter((d) => d.code === "@abhigyakrishna/tspgen-python/unsupported-server-route")
      .map((d) => d.message);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("'S.Clash.two'");
    expect(outputs["app/models/operations.py"]).toContain('accept="text/plain"');
    expect(outputs["app/models/api.py"]).toContain("def negotiate(");
    expect(outputs["app/server/routes.py"]).toContain('("image/png",)');
    const plain = await app("fastapi").compile("@service namespace S; op read(): string;");
    expect(plain.outputs["app/models/api.py"]).not.toContain("negotiate");
    expect(plain.outputs["app/server/routes.py"]).not.toContain("_dispatch");
  });

  it.skipIf(!pythonInterpreter())(
    "dispatches by Accept and Content-Type",
    async () => {
      const [{ outputs }] = await app("fastapi").compileAndDiagnose(SHARED);
      expect(runPython({ ...outputs, "shared_check.py": SHARED_CHECK }, "shared_check.py", ["fastapi"])).toContain(
        "PASS",
      );
    },
    180000,
  );

  it("emits mocks on request only", async () => {
    const off = await app("fastapi").compile("@service namespace S; op read(): string;");
    expect(off.outputs["app/server/mocks.py"]).toBeUndefined();
    expect(off.outputs["app/server/__main__.py"]).toBeUndefined();
  });

  it.skipIf(!pythonInterpreter())(
    "serves mocks with schema-valid samples",
    async () => {
      const [{ outputs }, diagnostics] = await emitter({
        package: "app.models",
        targets: [
          { [TARGETS.client]: { package: "app.client" } },
          { [TARGETS.fastapi]: { package: "app.server", features: { mocks: true } } },
        ],
      }).compileAndDiagnose(MOCKS);
      expect(diagnostics.map((d) => d.code)).toEqual(["@abhigyakrishna/tspgen-python/unsupported-mock"]);
      expect(outputs["app/server/mocks.py"]).toContain("class MockSService(SService):");
      expect(runPython({ ...outputs, "mocks_check.py": MOCKS_CHECK }, "mocks_check.py", ["fastapi"])).toContain("PASS");
    },
    180000,
  );
});

describe("fastapi path expressions and Swagger UI", () => {
  it.skipIf(!pythonInterpreter())(
    "routes label, matrix, exploded and mid-segment expressions",
    async () => {
      const [{ outputs }, diagnostics] = await app("fastapi").compileAndDiagnose(PATHS);
      expect(diagnostics.map((d) => d.code)).not.toContain("@abhigyakrishna/tspgen-python/unsupported-server-route");
      expect(runPython({ ...outputs, "paths_check.py": PATHS_CHECK }, "paths_check.py", ["fastapi"])).toContain("PASS");
    },
    180000,
  );

  const docs = (options: Record<string, unknown>) =>
    emitter({
      package: "app.models",
      targets: [{ [TARGETS.fastapi]: { package: "app.server", features: { "swagger-ui": true }, ...options } }],
    });
  const SPEC = '@service(#{ title: "T" }) namespace S; @get @route("/items/{id}") op read(@path id: string): string;';

  it("emits Swagger UI on request only and rejects clashing paths", async () => {
    const off = (await app("fastapi").compile(SPEC)).outputs;
    expect(off["app/server/_docs.py"]).toBeUndefined();
    expect(off["app/server/routes.py"]).not.toContain("_docs");
    const on = (await docs({ "openapi-path": 'a"b.json', "docs-route": "/ui", "openapi-route": "/spec" }).compile(SPEC))
      .outputs;
    expect(on["app/server/_docs.py"]).toContain('OPENAPI: str | None = "a\\"b.json"');
    expect(on["app/server/_docs.py"]).toContain('DOCS_ROUTE = "/ui"');
    const [, clash] = await docs({ "openapi-path": "x" }).compileAndDiagnose(
      '@service namespace S; @get @route("/docs") op read(): string;',
    );
    expect(clash.map((d) => d.message).join()).toContain("change docs-route");
    const [, bad] = await docs({ "openapi-path": "x", "docs-route": "docs" }).compileAndDiagnose(SPEC);
    expect(bad.length).toBeGreaterThan(0);
  });

  it.skipIf(!pythonInterpreter())(
    "serves the page and the document file",
    async () => {
      const { outputs } = await docs({ "openapi-path": "openapi.yaml" }).compile(SPEC);
      expect(runPython({ ...outputs, "docs_check.py": DOCS_CHECK }, "docs_check.py", ["fastapi"])).toContain("PASS");
    },
    180000,
  );

  it.skipIf(!pythonInterpreter())(
    "serves FastAPI's own document or redirects to a URL",
    async () => {
      const check = `
from fastapi.testclient import TestClient
import fastapi
from app.server.routes import create_app, docs_router
http = TestClient(create_app())
assert http.get("/openapi").json()["openapi"].startswith("3.")
assert http.get("/openapi.json").status_code == 404 and http.get("/redoc").status_code == 404
app = fastapi.FastAPI(docs_url=None); app.include_router(docs_router("https://x.example/o.json"), prefix="/api")
http = TestClient(app, follow_redirects=False)
assert http.get("/api/openapi").headers["location"] == "https://x.example/o.json"
assert 'url: "https://x.example/o.json"' in http.get("/api/docs").text
print("PASS")
`;
      const { outputs } = await docs({}).compile(SPEC);
      expect(runPython({ ...outputs, "own_check.py": check }, "own_check.py")).toContain("PASS");
    },
    180000,
  );
});
