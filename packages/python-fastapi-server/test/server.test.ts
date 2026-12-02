import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FEATURES_SPEC, HTTP_SPEC, pythonInterpreter, runPython } from "../../python/test/python.js";
import { app, emitter, source, TARGETS } from "../../python/test/tester.js";

const features = source(readFileSync(FEATURES_SPEC, "utf8"));
const http = readFileSync(HTTP_SPEC, "utf8");

describe("FastAPI server", () => {
  it("emits services, routes most specific first, and the app factory", async () => {
    const { outputs } = await app("fastapi").compile(features);
    const routes = outputs["app/server/routes.py"]!;
    expect(outputs["app/server/service.py"]).toContain("class PetsService(_abc.ABC):");
    expect(outputs["app/server/service.py"]).toMatch(/async def read\(\n\s+self,\n\s+ctx: _api.RequestContext,\n\s+\*,\n\s+id: /);
    expect(routes).toContain("def create_router(");
    expect(routes).toContain("def create_app(**services: _t.Any) -> fastapi.FastAPI:");
    expect(routes.indexOf('"/pets/failure"')).toBeLessThan(routes.indexOf('"/pets/{id}"'));
    expect(routes).toContain('fastapi.Header(alias="x-trace", convert_underscores=False)');
    expect(outputs["app/server/__init__.py"]).toContain("from .routes import create_app, create_router");
  });

  it("routes optional segments and reserved expansion, and reports what it cannot route", async () => {
    const [{ outputs }, diagnostics] = await emitter({ targets: [{ [TARGETS.fastapi]: {} }] }).compileAndDiagnose(`
      @service namespace S;
      model E { a?: string; }
      @get @route("/opt/{id}") op simple(@path id?: string): E;
      @get @route("/files/{+path}") op reserved(@path path: string): E;
      @get @route("/label{.ext}") op label(@path ext: string): E;
    `);
    const routes = outputs["server/routes.py"]!;
    expect(routes).toContain('"/opt/{id}"');
    expect(routes).toContain('"/opt/"');
    expect(routes).toContain('"/files/{path:path}"');
    expect(diagnostics.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-python/unsupported-server-route");
    expect(routes).not.toContain("label");
  });

  it("serves WebSockets and validates the API version", async () => {
    const { outputs } = await emitter({ version: "v1", targets: [{ [TARGETS.fastapi]: { "api-version": { in: "header", name: "X-Api-Version" } } }] }).compile(`
      @TypeSpec.Versioning.versioned(Versions) @service namespace S;
      enum Versions { v1 }
      @TspGen.meta("python", #{ webSocket: true }) @get @route("/ws") op chat(): void;
    `);
    expect(outputs["server/routes.py"]).toContain("@router.websocket(path)");
  });

  it("validates its options", async () => {
    for (const options of [{ package: "bad name" }, { package: "models" }, { unknown: true }]) {
      const [, diagnostics] = await emitter({ targets: [{ [TARGETS.fastapi]: options }] }).compileAndDiagnose("@service namespace S; model A { a: string; }");
      expect(diagnostics.length).toBeGreaterThan(0);
    }
  });

  it.skipIf(!pythonInterpreter())("serves the shared features contract to the generated clients", async () => {
    const { outputs } = await app("fastapi").compile(features);
    expect(runPython(outputs, "features_roundtrip.py", ["fastapi"])).toContain("PASS");
  }, 180000);

  it.skipIf(!pythonInterpreter())("serves auth, encodings, text/bytes bodies, replies and delimited arrays", async () => {
    const { outputs } = await app("fastapi").compile(http);
    expect(runPython(outputs, "http_roundtrip.py", ["fastapi"])).toContain("PASS");
  }, 180000);
});
