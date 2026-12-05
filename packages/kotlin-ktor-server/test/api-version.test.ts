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

const DIR = "server/com/acme/server";

const spec = `
  @service @versioned(Versions) namespace Library;
  enum Versions { v1: "2024-01-01", v2: "2024-06-01" }
  model Book { id: int64; title: string }
  @route("/books") interface Books {
    @get list(@query limit?: int32): Book[];
    @get get(@path id: int64, @header("x-api-version") version?: string): Book;
  }
`;

describe("ktor server api-version", () => {
  it("checks nothing without the option", async () => {
    const { outputs } = await versioned().compile(spec);
    expect(outputs[`${DIR}/LibraryApiVersion.kt`]).toBeUndefined();
    expect(outputs[`${DIR}/BooksRoutes.kt`]).not.toContain("ApiVersion");
    expect(outputs[`${DIR}/LibraryModule.kt`]).not.toContain("validateApiVersion");
  });

  it("validates the header in every operation that does not declare it, switchable at runtime", async () => {
    const { outputs } = await versioned({ "api-version": { in: "header", name: "X-Api-Version" } }).compile(spec);
    const file = outputs[`${DIR}/LibraryApiVersion.kt`];
    expect(file).toContain("val LibraryApiVersionValidation: AttributeKey<Boolean>");
    expect(file).toContain('const val LIBRARY_SERVED_API_VERSION: String = "2024-06-01"');
    expect(file).toContain("internal fun ApplicationCall.requireLibraryApiVersion()");
    expect(file).toContain('request.headers["X-Api-Version"]');
    expect(file).toContain('throw BadRequestException("Missing X-Api-Version header: expected \\"2024-06-01\\"")');
    expect(file).toContain('throw BadRequestException("Unsupported X-Api-Version header: expected \\"2024-06-01\\"")');
    const routes = outputs[`${DIR}/BooksRoutes.kt`];
    expect(routes.match(/call\.requireLibraryApiVersion\(\)/g)).toHaveLength(1);
    const module = outputs[`${DIR}/LibraryModule.kt`];
    expect(module).toContain(
      "fun Application.libraryModule(booksService: BooksService, validateApiVersion: Boolean = true) {",
    );
    expect(module).toContain("attributes.put(LibraryApiVersionValidation, validateApiVersion)");
  });

  it("validates a query parameter, with the resources routing style", async () => {
    const { outputs } = await versioned({
      "api-version": { in: "query", name: "api-version" },
      "routing-style": "resources",
    }).compile(spec);
    expect(outputs[`${DIR}/LibraryApiVersion.kt`]).toContain('request.queryParameters["api-version"]');
    expect(outputs[`${DIR}/BooksRoutes.kt`]).toContain("call.requireLibraryApiVersion()");
  });

  it("checks the version the option selects", async () => {
    const { outputs } = await versioned(
      { "api-version": { in: "header", name: "X-Api-Version" } },
      { version: "v1" },
    ).compile(spec);
    expect(outputs[`${DIR}/LibraryApiVersion.kt`]).toContain('"2024-01-01"');
  });

  it("ignores unversioned services", async () => {
    const { outputs } = await versioned({ "api-version": { in: "header", name: "X-Api-Version" } }).compile(`
      @service namespace Plain;
      model Pet { id: int64 }
      @route("/pets") interface Pets { @get list(): Pet[]; }
    `);
    expect(outputs[`${DIR}/PlainApiVersion.kt`]).toBeUndefined();
    expect(outputs[`${DIR}/PetsRoutes.kt`]).not.toContain("ApiVersion");
  });
});
