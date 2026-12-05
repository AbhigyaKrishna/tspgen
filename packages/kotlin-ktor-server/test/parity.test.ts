import { resolvePath } from "@typespec/compiler";
import { createTester, expectDiagnosticEmpty, expectDiagnostics } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { server, TARGET } from "./tester.js";

const DIR = "server/com/acme/server";

describe("XML bodies", () => {
  it("reads and writes XML through the generated codec", async () => {
    const { outputs } = await server().compile(`
  @service namespace S;
  @encodedName("application/xml", "pet") model Pet { @encodedName("application/xml", "Id") id: int32; name?: string; tags: string[] }
  @route("/pet") interface Pets {
    @get read(): { @header contentType: "application/xml"; @body pet: Pet };
    @put save(@header contentType: "application/xml", @body pet: Pet): void;
  }
`);
    const routes = outputs[`${DIR}/PetsRoutes.kt`];
    expect(routes).toContain(
      'call.respondXml(HttpStatusCode.OK, "application/xml", XmlBody(XmlName("pet"), XmlShapes.pet), service.read())',
    );
    expect(routes).toContain('val pet = call.receiveXml<Pet>(XmlBody(XmlName("pet"), XmlShapes.pet))');
    expect(outputs[`${DIR}/ServerSupport.kt`]).toContain("receiveXml");
  });
});

describe("operations sharing a route", () => {
  it("dispatch by Accept", async () => {
    const [{ outputs }, diagnostics] = await server().compileAndDiagnose(`
      @service namespace S;
      @sharedRoute @get @route("/img") op png(@header accept: "image/png"): { @header contentType: "image/png"; @body b: bytes };
      @sharedRoute @get @route("/img") op jpeg(@header accept: "image/jpeg"): { @header contentType: "image/jpeg"; @body b: bytes };
    `);
    expectDiagnosticEmpty(diagnostics);
    const routes = outputs[`${DIR}/SRoutes.kt`];
    expect(routes).toContain('produces("image/png") {');
    expect(routes).toContain('produces("image/jpeg") {');
    expect(outputs[`${DIR}/ServerSupport.kt`]).toContain("NotAcceptable");
  });

  it("dispatch by Content-Type", async () => {
    const { outputs } = await server().compile(`
      @service namespace S;
      @sharedRoute @post @route("/up") op json(@header contentType: "application/json", @body b: { a: string }): void;
      @sharedRoute @post @route("/up") op text(@header contentType: "text/plain", @body b: string): void;
    `);
    expect(outputs[`${DIR}/SRoutes.kt`]).toContain('consumes("application/json") {');
    expect(outputs[`${DIR}/SRoutes.kt`]).toContain('consumes("text/plain") {');
    expect(outputs[`${DIR}/ServerSupport.kt`]).toContain("UnsupportedMediaType");
  });

  it("are reported when nothing tells them apart", async () => {
    const diagnostics = await server().diagnose(`
      @service namespace S;
      @sharedRoute @get @route("/x") op a(@query p: string): string;
      @sharedRoute @get @route("/x") op b(@query q: string): string;
    `);
    expectDiagnostics(diagnostics, [{ code: "@abhigyakrishna/tspgen-kotlin/ambiguous-route" }]);
  });
});

describe("label and matrix parameters", () => {
  it("are routed after their prefix and read back", async () => {
    const [{ outputs }, diagnostics] = await server().compileAndDiagnose(`
      @service namespace S;
      @get @route("/a{.p*}") op label(@path p: string[]): void;
      @get @route("/b{;p}") op matrix(@path p: int32): void;
      @get @route("/c{;p*}") op map(@path p: Record<int32>): void;
      @get @route("/d{/p*}") op segments(@path p: string[]): void;
    `);
    expectDiagnosticEmpty(diagnostics);
    const routes = outputs[`${DIR}/SRoutes.kt`];
    expect(routes).toContain(
      'get("/a.{p}") {\n        val p = (call.parameters["p"]?.takeIf { it.isNotEmpty() }?.split(".")).required("p")',
    );
    expect(routes).toContain('get("/b;p={p}") {');
    expect(routes).toContain('?.split(";")?.decodePathMap<Map<String, Int>>("p", true)).required("p")');
    expect(routes).toContain(
      'get("/d/{p...}") {\n        val p = (call.parameters.getAll("p")?.takeIf { it.isNotEmpty() }).required("p")',
    );
  });
});

describe("features.mocks", () => {
  const spec = `
    @service namespace S;
    enum Color { red }
    model Pet { @minValue(5) id: int32; @minLength(3) @maxLength(4) name: string; @pattern("^[A-Z]{2}-\\\\d+$") code: string; color: Color; at: utcDateTime; note?: string }
    @get @route("/pets") op read(): Pet;
    @delete @route("/pets") op remove(): void;
  `;

  it("emits mocks with valid samples and an entry point", async () => {
    const [{ outputs }, diagnostics] = await server({ features: { mocks: true } }).compileAndDiagnose(spec);
    expectDiagnosticEmpty(diagnostics);
    const mock = outputs[`${DIR}/MockSService.kt`];
    expect(mock).toContain("open class MockSService : SService {");
    expect(mock).toContain(
      String.raw`{\"id\":5,\"name\":\"samp\",\"code\":\"AA-1\",\"color\":\"red\",\"at\":\"2024-01-01T00:00:00Z\"}`,
    );
    expect(mock).toContain("override suspend fun remove() {}");
    expect(outputs[`${DIR}/SMockServer.kt`]).toContain("fun main() {");
    expect(outputs[`${DIR}/SMockServer.kt`]).toContain("sModule(MockSService())");
  });

  it("reports operations without a sample", async () => {
    const [{ outputs }, diagnostics] = await server({ features: { mocks: true } }).compileAndDiagnose(`
      @service namespace S;
      model Odd { @pattern("^(?=x)x$") a: string }
      @get op read(): Odd;
    `);
    expectDiagnostics(diagnostics, [{ code: "@abhigyakrishna/tspgen-kotlin/mock-sample" }]);
    expect(outputs[`${DIR}/MockSService.kt`]).toContain("TODO(");
  });

  it("is off by default", async () => {
    const { outputs } = await server().compile(spec);
    expect(Object.keys(outputs).filter((f) => f.includes("Mock"))).toEqual([]);
  });
});

describe("version: all", () => {
  it("gives every version its own packages", async () => {
    const Versioned = createTester(resolvePath(import.meta.dirname, ".."), {
      libraries: [
        "@typespec/http",
        "@typespec/versioning",
        "@abhigyakrishna/tspgen-core",
        "@abhigyakrishna/tspgen-kotlin",
      ],
    })
      .importLibraries()
      .using("Http", "Versioning");
    for (const pkg of [undefined, "org.other"]) {
      const { outputs } = await Versioned.emit("@abhigyakrishna/tspgen-kotlin", {
        package: "com.acme",
        version: "all",
        targets: [{ [TARGET]: pkg ? { package: pkg } : {} }],
      }).compile(`
        @service @versioned(Versions) namespace S;
        enum Versions { v1, v2 }
        @get op read(): string;
      `);
      for (const v of ["v1", "v2"]) {
        const name = pkg ? `${pkg}.${v}` : `com.acme.${v}.server`;
        expect(outputs[`${v}/server/${name.replaceAll(".", "/")}/SModule.kt`]).toContain(`package ${name}\n`);
      }
    }
  });
});

describe("features.swagger-ui", () => {
  const spec = "@service namespace S; @get op read(): string;";

  it("serves the document and a pinned Swagger UI page", async () => {
    const { outputs } = await server({
      features: { "swagger-ui": true },
      "openapi-path": 'api/$x".json',
      "docs-path": "/help",
    }).compile(spec);
    const docs = outputs[`${DIR}/SDocs.kt`];
    expect(docs).toContain("swagger-ui-dist@5.36.0");
    expect(docs).toContain(
      'integrity="sha384-z/AtSaOHGn5MJ5auAHXUypohywlIWLBZo1jeGmhdpVIbCnFhxAH92cwdV41oyINc" crossorigin="anonymous"',
    );
    expect(docs).toContain(
      'integrity="sha384-fUpRgC19yPykTqzdrUbdAg8NTiu16NEKf9U12J+IJWCg8/1mEI8f2+PEIz60Wyd+" crossorigin="anonymous"',
    );
    expect(docs).toContain('openApi: String = "api/\\$x\\".json"');
    expect(docs).toContain('docsPath: String = "/help"');
    expect(docs).toContain("url.escapeHTML()");
    expect(outputs[`${DIR}/SModule.kt`]).toContain("        sDocs()\n");
  });

  it("needs openapi-path", async () => {
    const diagnostics = await server({ features: { "swagger-ui": true } }).diagnose(spec);
    expectDiagnostics(diagnostics, [{ code: "@abhigyakrishna/tspgen-core/invalid-target-options" }]);
  });

  it("is off by default", async () => {
    const { outputs } = await server().compile(spec);
    expect(outputs[`${DIR}/SDocs.kt`]).toBeUndefined();
    expect(outputs[`${DIR}/SModule.kt`]).not.toContain("Docs");
  });
});
