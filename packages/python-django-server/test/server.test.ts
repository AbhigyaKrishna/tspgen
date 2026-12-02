import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FEATURES_SPEC, HTTP_SPEC, pythonInterpreter, runPython } from "../../python/test/python.js";
import { app, emitter, source, TARGETS } from "../../python/test/tester.js";

const features = source(readFileSync(FEATURES_SPEC, "utf8"));
const http = readFileSync(HTTP_SPEC, "utf8");

describe("Django server", () => {
  it("emits services and URL patterns, most specific route first", async () => {
    const { outputs } = await app("django").compile(features);
    const urls = outputs["app/server/urls.py"]!;
    expect(outputs["app/server/service.py"]).toMatch(/    def read\(\n\s+self,/);
    expect(outputs["app/server/service.py"]).not.toContain("async def");
    expect(urls).toContain("def urlpatterns(");
    expect(urls.indexOf('"pets/failure"')).toBeLessThan(urls.indexOf('"pets/<str:id>"'));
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
    const urls = outputs["server/urls.py"]!;
    expect(urls).toContain('"opt/<str:id>"');
    expect(urls).toContain('"opt/"');
    expect(urls).toContain('"files/<path:path>"');
    expect(diagnostics.map((d) => d.message).join("\n")).toContain("Django has no WebSocket support");
  });

  it("validates its options", async () => {
    for (const options of [{ package: "bad name" }, { package: "models" }, { unknown: true }]) {
      const [, diagnostics] = await emitter({ targets: [{ [TARGETS.django]: options }] }).compileAndDiagnose("@service namespace S; model A { a: string; }");
      expect(diagnostics.length).toBeGreaterThan(0);
    }
  });

  it.skipIf(!pythonInterpreter())("serves the shared features contract to the generated clients", async () => {
    const { outputs } = await app("django").compile(features);
    expect(runPython(outputs, "features_roundtrip.py", ["django"])).toContain("PASS");
  }, 180000);

  it.skipIf(!pythonInterpreter())("serves auth, encodings, text/bytes bodies, replies and delimited arrays", async () => {
    const { outputs } = await app("django").compile(http);
    expect(runPython(outputs, "http_roundtrip.py", ["django"])).toContain("PASS");
  }, 180000);
});
