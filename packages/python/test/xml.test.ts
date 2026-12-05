import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { pythonInterpreter, runPython } from "./python.js";
import { TARGETS } from "./tester.js";

// e2e/conformance has every TypeSpec library, @typespec/xml included.
const XmlTester = createTester(resolvePath(resolve(import.meta.dirname, "../../../e2e/conformance")), {
  libraries: ["@typespec/http", "@typespec/xml", "@abhigyakrishna/tspgen-core", "@abhigyakrishna/tspgen-python"],
})
  .importLibraries()
  .using("Http");

const SPEC = readFileSync(join(import.meta.dirname, "fixtures/xml.tsp"), "utf8");

function emitter(server: "fastapi" | "django", options: Record<string, unknown> = {}) {
  return XmlTester.emit("@abhigyakrishna/tspgen-python", {
    package: "app.models",
    features: { generics: false },
    targets: [{ [TARGETS.client]: { package: "app.client" } }, { [TARGETS[server]]: { package: "app.server" } }],
    ...options,
  });
}

describe("XML bodies", () => {
  it("emits an XML codec and XML body specs only for APIs with XML bodies", async () => {
    const { outputs } = await emitter("fastapi").compile(SPEC);
    expect(outputs["app/models/operations.py"]).toContain(
      '_api.Body("xml", "application/xml", lambda: _m.Book, xml=_xml.Root("{http://example.com/schema}XmlBook", ("model", "S.Book")))',
    );
    expect(outputs["app/models/operations.py"]).toContain('accept="application/xml"');
    expect(outputs["app/models/_xml.py"]).toContain('("id", "book-id", "attribute", ("text", "int"))');
    expect(outputs["app/models/_xml.py"]).toContain('("authors", "Author", "items", ("text", "str"))');
    const json = await emitter("fastapi").compile("@service namespace S; model A { a: string; } op read(): A;");
    expect(json.outputs["app/models/_xml.py"]).toBeUndefined();
    expect(json.outputs["app/models/api.py"]).not.toContain("xml");
  });

  it("describes generic models per type argument", async () => {
    const { outputs } = await emitter("fastapi", { features: {} }).compile(SPEC);
    expect(outputs["app/models/_xml.py"]).toContain(
      '("items", "Items", "element", ("list", "Tag", ("model", "S.Tag")))',
    );
  });

  it("reports what XML cannot carry and never sends it as JSON", async () => {
    const bodies: Record<string, string> = {
      "an XML body must be a model": "string[]",
      "has no XML form": "{ a: { x: string } | { y: int32 } }",
      "mixes str and int values": "{ a: string | int32 }",
      "nests an array": "{ a: string[][] }",
      "null items": "{ a: (string | null)[] }",
      "cannot be an XML attribute": "{ @Xml.attribute a: { b: string } }",
      "array used as an XML attribute": "{ @Xml.attribute a: string[] }",
      "is @unwrapped but neither": "{ @Xml.unwrapped a: { b: string } }",
      "is not an XML name": '{ @Xml.name("a b") a: string }',
      "share the XML text content": "{ @Xml.unwrapped a: string, @Xml.unwrapped b: string }",
      "(unknown) without an XML form": "{ a: unknown }",
    };
    for (const [reason, body] of Object.entries(bodies)) {
      const source = body.startsWith("{")
        ? `model M ${body.replaceAll(", @", "; @")} op read(): { @header contentType: "application/xml"; @body b: M };`
        : `op read(): { @header contentType: "application/xml"; @body b: ${body} };`;
      const [{ outputs }, diagnostics] = await emitter("fastapi").compileAndDiagnose(`@service namespace S; ${source}`);
      const found = diagnostics.filter((d) => d.code === "@abhigyakrishna/tspgen-python/unsupported-operation");
      expect(found.map((d) => d.message).join(), reason).toContain(reason);
      expect(outputs["app/models/operations.py"] ?? "").not.toContain("READ");
    }
  });

  it("sends JSON as JSON when a body offers both", async () => {
    const { outputs } = await emitter("fastapi").compile(`@service namespace S; model A { a: string; }
      @post op read(@header contentType: "application/xml" | "application/json", @body b: A): void;`);
    expect(outputs["app/models/operations.py"]).toContain('_api.Body("json", "application/json"');
  });

  for (const server of ["fastapi", "django"] as const) {
    it.skipIf(!pythonInterpreter())(
      `round-trips XML through the client and ${server}`,
      async () => {
        const { outputs } = await emitter(server).compile(SPEC);
        expect(runPython(outputs, "xml_roundtrip.py", [server])).toContain("PASS");
      },
      180000,
    );
  }
});
