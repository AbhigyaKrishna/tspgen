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
      @get @route("/m{;color}") op matrix(@path color?: string): void;
      @get @route("/f/{+path}/tail") op inner(@path path: string): void;
    `);
    const messages = diagnostics.filter((d) => d.code === "@abhigyakrishna/tspgen-core/unsupported-path-expression").map((d) => d.message);
    expect(messages.some((m) => m.includes("'{;color}'"))).toBe(true);
    expect(messages.some((m) => m.includes("'{+path}'") && m.includes("last path segment"))).toBe(true);
  });

  it("reports tailcards and mid-path optional segments in resources routing", async () => {
    const [, diagnostics] = await server({ "routing-style": "resources" }).compileAndDiagnose(spec);
    const messages = diagnostics.filter((d) => d.code === "@abhigyakrishna/tspgen-core/unsupported-path-expression").map((d) => d.message);
    expect(messages.some((m) => m.includes("Items.reserved"))).toBe(true);
    expect(messages.some((m) => m.includes("Items.segment"))).toBe(true);
    expect(messages.some((m) => m.includes("Items.simple"))).toBe(false);
  });
});
