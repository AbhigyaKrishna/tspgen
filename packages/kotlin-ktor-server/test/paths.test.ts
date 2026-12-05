import { describe, expect, it } from "vitest";
import { server } from "./tester.js";

const spec = `
  @service namespace S;
  @route("/items") interface Items {
    @get @route("/opt/{id}") simple(@path id?: string): void;
    @get @route("/seg{/id}/x") segment(@path id?: string): void;
    @get @route("/files/{+path}") reserved(@path path: string): void;
    @get @route("/plain/{a}") plain(@path a: string): void;
  }
`;

describe("Ktor server URI-template routes", () => {
  it("routes optional, mid-path optional and reserved parameters (dsl)", async () => {
    const { outputs } = await server().compile(spec);
    const routes = Object.entries(outputs).find(([k]) => k.endsWith("ItemsRoutes.kt"))![1];
    expect(routes).toContain('get("/items/opt/{id?}")');
    expect(routes).toContain('get("/items/seg/{id}/x")');
    expect(routes).toContain('get("/items/seg/x")');
    expect(routes).toContain('get("/items/files/{path...}")');
    expect(routes).toContain('call.parameters.getAll("path")?.joinToString("/")');
    expect(routes).toContain('call.parameters["id"]?.takeIf { it.isNotEmpty() }');
    expect(routes).toContain('get("/items/plain/{a}")');
  });

  it("reports expressions Ktor cannot route", async () => {
    const [, diagnostics] = await server().compileAndDiagnose(`
      @service namespace S;
      @get @route("/m{#color}") op matrix(@path color: string): void;
      @get @route("/f/{+path}/tail") op inner(@path path: string): void;
    `);
    const messages = diagnostics
      .filter((d) => d.code === "@abhigyakrishna/tspgen-core/unsupported-path-expression")
      .map((d) => d.message);
    expect(messages.some((m) => m.includes("'{#color}'"))).toBe(true);
    expect(messages.some((m) => m.includes("'{+path}'") && m.includes("last path segment"))).toBe(true);
  });

  it("uses DSL routes for what type-safe resources cannot express", async () => {
    const [{ outputs }, diagnostics] = await server({ "routing-style": "resources" }).compileAndDiagnose(spec);
    expect(diagnostics).toEqual([]);
    const routes = Object.entries(outputs).find(([k]) => k.endsWith("ItemsRoutes.kt"))![1];
    expect(routes).toContain('get("/items/files/{path...}")');
    expect(routes).toContain('get("/items/seg/{id}/x")');
    expect(routes).toContain('get("/items/seg/x")');
    expect(routes).toContain('@Resource("/items/opt/{id?}")');
  });

  it.each(["dsl", "resources"])("routes optional label and matrix parameters and lists (%s)", async (style) => {
    const [{ outputs }, diagnostics] = await server({ "routing-style": style }).compileAndDiagnose(`
      @service namespace S;
      @get @route("/a{.ext}") op label(@path ext?: string): void;
      @get @route("/b{;color}/x") op matrix(@path color?: string): void;
      @get @route("/c/{.ext}") op alone(@path ext?: string): void;
      @get @route("/d{;p*}") op list(@path p?: string[]): void;
      @get @route("/e{.p*}") op map(@path p: Record<int32>): void;
    `);
    expect(diagnostics).toEqual([]);
    const routes = Object.entries(outputs).find(([k]) => k.endsWith("SRoutes.kt"))![1];
    for (const path of ["/a.{ext}", "/a", "/b;color={color}/x", "/b/x", "/c/.{ext}", "/c/", "/d;{p}", "/d", "/e.{p}"])
      expect(routes).toContain(`get("${path}")`);
    expect(routes).toContain('val ext = call.parameters["ext"]?.takeIf { it.isNotEmpty() }');
    expect(routes).toContain('?.split(";")?.map { it.removePrefix("p=") }');
  });
});
