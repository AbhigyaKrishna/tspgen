import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { runGo } from "./helpers.js";

const Tester = createTester(resolve(import.meta.dirname, ".."), {
  libraries: ["@typespec/http", "@abhigyakrishna/tspgen-core", "@abhigyakrishna/tspgen-go"],
})
  .importLibraries()
  .using("Http");

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const target = (name: string) => resolve(import.meta.dirname, `../../${name}/dist/index.js`);

describe("Go parity with the Kotlin and TypeScript emitters", () => {
  it("decodes and writes nested @discriminator hierarchies and discriminated unions of them", async () => {
    const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/nested/models",
    }).compileAndDiagnose(fixture("nested-discriminators.tsp"));
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(outputs["models/models.go"]).toContain(
      'var unionTagsSaw = []unionTag{{Property: "kind", Values: []string{"shark"}}',
    );
    runGo(outputs, { "models/nested_test.go": fixture("nested-discriminators_test.go") });
  }, 180000);

  it("keeps @encode wire forms with time.Time and time.Duration in models, headers and delimited queries", async () => {
    const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/wire/models",
      "date-time": "time.Time",
      duration: "time.Duration",
      "models-output-dir": "{emitter-output-dir}/shared",
      targets: [
        {
          [target("go-nethttp-client")]: {
            module: "example.com/wire/client",
            "output-dir": "{emitter-output-dir}/http",
          },
        },
        {
          [target("go-nethttp-server")]: {
            module: "example.com/wire/server",
            "output-dir": "{emitter-output-dir}/http",
          },
        },
      ],
    }).compileAndDiagnose(fixture("wire-encodings.tsp"));
    expect(diagnostics).toEqual([]);
    runGo(outputs, {
      "shared/models/wire_test.go": fixture("wire-encodings_test.go"),
      "http/client/wire_test.go": fixture("wire-encodings-http_test.go"),
    });
  }, 180000);

  it("types encoded values as their wire form with the default string mappings", async () => {
    const { outputs } = await Tester.emit("@abhigyakrishna/tspgen-go", { module: "example.com/wire/models" }).compile(
      fixture("wire-encodings.tsp"),
    );
    const source = outputs["models/models.go"];
    expect(source).toMatch(/HttpDate\s+string/);
    expect(source).toMatch(/Unix\s+int64/);
    expect(source).toMatch(/Seconds\s+float64/);
    expect(source).toMatch(/Tags\s+PipeDelimited\[string\]/);
    runGo(outputs, {});
  }, 180000);

  it("writes docs and Deprecated paragraphs on declarations, members, fields and operations", async () => {
    const [{ outputs }] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/docs/models",
      targets: [
        { [target("go-nethttp-client")]: { module: "example.com/docs/client" } },
        { [target("go-nethttp-server")]: { module: "example.com/docs/server" } },
      ],
    }).compileAndDiagnose(`
      @service namespace Docs;
      /** A pet. */
      #deprecated "use Animal"
      model Pet {
        /** The name. */
        name: string;
        #deprecated "use name"
        nick?: string;
      }
      enum Kind {
        /** A dog. */
        dog,
        #deprecated "gone"
        cat,
      }
      @route("/pets") interface Pets {
        /** Reads a pet. */
        #deprecated "use get"
        @get read(/** The id. */ @path id: int32): Pet;
      }
    `);
    const models = outputs["models/models.go"];
    expect(models).toContain("// A pet.\n//\n// Deprecated: use Animal\ntype Pet struct");
    expect(models).toContain("\t// Deprecated: use name\n\tNick");
    expect(models).toContain("\t// A dog.\n\tKindDog");
    expect(models).toContain("\t// Deprecated: gone\n\tKindCat");
    expect(outputs["client/client.go"]).toContain(
      "// Reads a pet.\n//\n// Deprecated: use get\nfunc (c *Client) PetsRead(",
    );
    expect(outputs["client/client.go"]).toContain("\t// The id.\n\tPathId int32");
    expect(outputs["server/server.go"]).toContain("\t// Deprecated: use get\n\tPetsRead(");
  });
});
