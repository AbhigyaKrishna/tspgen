import { describe, expect, it } from "vitest";
import { versionedExpress } from "./tester.js";

const spec = `
  @service @versioned(Versions) namespace Library;
  enum Versions { v1: "2024-01-01", v2: "2024-06-01" }
  model Book { id: int64; title: string }
  @route("/books") interface Books {
    @get list(@query limit?: int32): Book[];
    @get @route("{id}") get(@path id: int64, @header("x-api-version") version?: string): Book;
  }
`;

const HEADER = { "api-version": { in: "header", name: "X-Api-Version" } };

describe("express server api-version (emitted source)", () => {
  it("checks nothing without the option", async () => {
    const { outputs } = await versionedExpress().compile(spec);
    expect(outputs["server/library.ts"]).not.toContain("ApiVersion");
    expect(outputs["server/runtime.ts"]).not.toContain("ApiVersion");
  });

  it("checks the served version in every operation that does not declare the parameter", async () => {
    const { outputs } = await versionedExpress(HEADER).compile(spec);
    const service = outputs["server/library.ts"];
    expect(service).toContain('{ in: "header", name: "X-Api-Version", version: "2024-06-01" }');
    expect(service).toContain("options.validateApiVersion === false ? undefined");
    expect(service.match(/requireApiVersion\(req, apiVersion\);/g)).toHaveLength(1);
    const runtime = outputs["server/runtime.ts"];
    expect(runtime).toContain("validateApiVersion?: boolean;");
    expect(runtime).toContain("export function requireApiVersion(");
  });

  it("serves the version the option selects", async () => {
    const { outputs } = await versionedExpress(
      { "api-version": { in: "query", name: "api-version" } },
      { version: "v1" },
    ).compile(spec);
    expect(outputs["server/library.ts"]).toContain('{ in: "query", name: "api-version", version: "2024-01-01" }');
  });

  it("ignores unversioned services", async () => {
    const { outputs } = await versionedExpress(HEADER).compile(`
      @service namespace Plain;
      model Pet { id: int64 }
      @route("/pets") interface Pets { @get list(): Pet[]; }
    `);
    expect(outputs["server/runtime.ts"]).not.toContain("ApiVersion");
  });

  it("rejects a malformed option", async () => {
    const diagnostics = await versionedExpress({ "api-version": { in: "cookie", name: "v" } }).diagnose(spec);
    expect(diagnostics.length).toBeGreaterThan(0);
  });
});
