import { describe, expect, it } from "vitest";
import { versionedNextjs } from "./tester.js";

const spec = `
  @service @versioned(Versions) namespace Library;
  enum Versions { v1: "2024-01-01", v2: "2024-06-01" }
  model Book { id: int64; title: string }
  @route("/books") interface Books {
    @get list(@query limit?: int32): Book[];
  }
`;

const HEADER = { "api-version": { in: "header", name: "X-Api-Version" } };
const QUERY = { "api-version": { in: "query", name: "api-version" } };
const GROUPED = { features: { "react-query": false, "server-actions": false } };

describe("nextjs client api-version (emitted source)", () => {
  it("emits nothing without the option", async () => {
    const { outputs } = await versionedNextjs(GROUPED).compile(spec);
    expect(outputs["client/core.ts"]).not.toContain("apiVersion");
    expect(outputs["client/books.ts"]).not.toContain("apiVersion");
    const flat = await versionedNextjs({ "client-style": "flat", features: { "react-query": false } }).compile(spec);
    expect(flat.outputs["client.ts"]).not.toContain("ApiVersion");
  });

  it("grouped: the spec carries the version and the core sends it as a header", async () => {
    const { outputs } = await versionedNextjs({ ...HEADER, ...GROUPED }).compile(spec);
    expect(outputs["client/books.ts"]).toContain('apiVersion: "2024-06-01",');
    const core = outputs["client/core.ts"];
    expect(core).toContain("apiVersion?: string | false;");
    expect(core).toContain('if (apiVersion) headers.set("X-Api-Version", apiVersion);');
  });

  it("grouped: query location", async () => {
    const { outputs } = await versionedNextjs({ ...QUERY, ...GROUPED }, { version: "v1" }).compile(spec);
    expect(outputs["client/books.ts"]).toContain('apiVersion: "2024-01-01",');
    expect(outputs["client/core.ts"]).toContain('url.searchParams.append("api-version", apiVersion)');
  });

  it("flat: the client class defaults to the generated version", async () => {
    const { outputs } = await versionedNextjs({
      ...HEADER,
      "client-style": "flat",
      features: { "react-query": false },
    }).compile(spec);
    const client = outputs["client.ts"];
    expect(client).toContain(
      'this.defaultApiVersion = options.apiVersion === false ? undefined : (options.apiVersion ?? "2024-06-01");',
    );
    expect(client).toContain('headers.set("X-Api-Version", this.defaultApiVersion)');
    expect(client).not.toContain("withApiVersion");
    const query = await versionedNextjs({
      ...QUERY,
      "client-style": "flat",
      features: { "react-query": false },
    }).compile(spec);
    expect(query.outputs["client.ts"]).toContain("withApiVersion(`${this.baseUrl}${path}`, this.defaultApiVersion)");
  });

  it("sends nothing for unversioned services", async () => {
    const { outputs } = await versionedNextjs({ ...HEADER, ...GROUPED }).compile(`
      @service namespace Plain;
      model Pet { id: int64 }
      @route("/pets") interface Pets { @get list(): Pet[]; }
    `);
    expect(outputs["client/core.ts"]).not.toContain("apiVersion");
    expect(outputs["client/pets.ts"]).not.toContain("apiVersion");
  });

  it("rejects a malformed option", async () => {
    const diagnostics = await versionedNextjs({ "api-version": { in: "cookie", name: "v" } }).diagnose(spec);
    expect(diagnostics.length).toBeGreaterThan(0);
  });
});
