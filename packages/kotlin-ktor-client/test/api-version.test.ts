import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { TARGET } from "./tester.js";

const VersionedTester = createTester(resolvePath(import.meta.dirname, ".."), {
  libraries: ["@typespec/http", "@typespec/versioning", "@abhigyakrishna/tspgen-core", "@abhigyakrishna/tspgen-kotlin"],
})
  .importLibraries()
  .using("Http", "Versioning");

function versioned(targetOptions: Record<string, unknown> = {}, emitterOptions: Record<string, unknown> = {}) {
  return VersionedTester.emit("@abhigyakrishna/tspgen-kotlin", {
    package: "com.acme",
    targets: [{ [TARGET]: targetOptions }],
    ...emitterOptions,
  });
}

const DIR = "client/com/acme/client";

const spec = `
  @service @versioned(Versions) namespace Library;
  enum Versions { v1: "2024-01-01", v2: "2024-06-01" }
  model Book { id: int64; title: string }
  @route("/books") interface Books {
    @get list(@query limit?: int32): Book[];
    @get get(@path id: int64, @header("x-api-version") version?: string): Book;
  }
`;

describe("ktor client api-version", () => {
  it("sends nothing without the option", async () => {
    const { outputs } = await versioned().compile(spec);
    expect(outputs[`${DIR}/BooksClient.kt`]).not.toContain("apiVersion");
    expect(outputs[`${DIR}/LibraryApiClient.kt`]).not.toContain("apiVersion");
  });

  it("sends the selected version as a header, once, overridable by the constructor", async () => {
    const { outputs } = await versioned({ "api-version": { in: "header", name: "X-Api-Version" } }).compile(spec);
    const books = outputs[`${DIR}/BooksClient.kt`];
    expect(books).toContain('private val apiVersion: String? = "2024-06-01",');
    expect(books).toContain('this@BooksClient.apiVersion?.let { header("X-Api-Version", it) }');
    expect(books).toContain("import io.ktor.client.request.header");
    // list sends it; get declares the same header (case-insensitively for another name) -> see below
    expect(books.match(/X-Api-Version/g)).toHaveLength(2);
    expect(outputs[`${DIR}/LibraryApiClient.kt`]).toContain('apiVersion: String? = "2024-06-01"');
    expect(outputs[`${DIR}/LibraryApiClient.kt`]).toContain("BooksClient(http, baseUrl, apiVersion = apiVersion)");
  });

  it("does not add a header the operation declares (case-insensitive)", async () => {
    const { outputs } = await versioned({ "api-version": { in: "header", name: "X-API-Version" } }).compile(spec);
    const books = outputs[`${DIR}/BooksClient.kt`];
    // list: version header; get: only its own x-api-version parameter.
    expect(books.match(/header\("X-API-Version"/g)).toHaveLength(1);
    expect(books).toContain('version?.let { header("x-api-version", it) }');
  });

  it("sends the selected version as a query parameter", async () => {
    const { outputs } = await versioned({ "api-version": { in: "query", name: "api-version" } }).compile(spec);
    const books = outputs[`${DIR}/BooksClient.kt`];
    expect(books).toContain('this@BooksClient.apiVersion?.let { parameters.append("api-version", it) }');
    expect(books).toContain('limit?.let { parameters.append("limit", it.toString()) }');
    // get has no query parameters but still sends the version
    expect(books.match(/parameters\.append\("api-version"/g)).toHaveLength(2);
  });

  it("sends the version of the version option's selection", async () => {
    const { outputs } = await versioned(
      { "api-version": { in: "header", name: "X-Api-Version" } },
      { version: "v1" },
    ).compile(spec);
    expect(outputs[`${DIR}/BooksClient.kt`]).toContain('"2024-01-01"');
  });

  it("sends nothing for unversioned services", async () => {
    const { outputs } = await versioned({ "api-version": { in: "header", name: "X-Api-Version" } }).compile(`
      @service namespace Plain;
      model Pet { id: int64 }
      @route("/pets") interface Pets { @get list(): Pet[]; }
    `);
    expect(outputs[`${DIR}/PetsClient.kt`]).not.toContain("apiVersion");
  });

  it("rejects a malformed option", async () => {
    const diagnostics = await versioned({ "api-version": { in: "cookie", name: "v" } }).diagnose(spec);
    expect(diagnostics.length).toBeGreaterThan(0);
  });
});
