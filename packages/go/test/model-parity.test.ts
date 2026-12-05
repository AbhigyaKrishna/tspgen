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
const module = "example.com/parity/models";
const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const clientTarget = resolve(import.meta.dirname, "../../go-nethttp-client/dist/index.js");
const serverTarget = resolve(import.meta.dirname, "../../go-nethttp-server/dist/index.js");
const targets = [
  { [clientTarget]: { module: "example.com/parity/client" } },
  { [serverTarget]: { module: "example.com/parity/server" } },
];
const emit = (options: Record<string, unknown> = {}) =>
  Tester.emit("@abhigyakrishna/tspgen-go", { module, ...options });

describe("Go model parity: tuples, mixed enums, string encodings", () => {
  it("declares tuple structs, mixed enums and string-encoded scalar types", async () => {
    const { outputs } = await emit().compile(fixture("model-parity.tsp"));
    const models = outputs["models/models.go"];
    const runtime = outputs["models/runtime.go"];
    expect(models).toMatch(/type TuplesPair struct \{\s+Item1 string `json:"item1" tsp:"required,_"`\s+Item2 int32/);
    expect(models).toContain("return marshalTuple(plain(value))");
    expect(models).toContain('MixedOne  Mixed = "1"');
    expect(models).toContain('Strings: []string{"text"}, Numbers: []string{"1", "1.5"}');
    expect(models).toMatch(/Id\s+StringInt64\s+`json:"id" tsp:"required,_"`/);
    expect(models).toMatch(/Big\s+StringInteger\s+`json:"big" tsp:"required,_"`/);
    expect(models).toContain('default:"\\"7\\""');
    expect(models).toContain("Generic *Box[StringInt64]");
    expect(runtime).toContain("type StringInt64 int64");
    expect(runtime).toContain("type StringBool bool");
    expect(runtime).not.toContain("type StringUint8 ");
    expect(runtime).not.toContain("type Optional[T any]");
  });

  it("round-trips the wire forms in Go", async () => {
    const { outputs } = await emit().compile(fixture("model-parity.tsp"));
    runGo(outputs, { "models/model-parity_test.go": fixture("model-parity_test.go") });
  }, 180000);

  it("keeps decimals mapped to string as plain strings", async () => {
    const { outputs } = await emit({ decimal: "string" }).compile(`
      @service namespace S;
      model Price { @encode(string) amount: decimal; }
      @get op read(): Price;
    `);
    expect(outputs["models/models.go"]).toMatch(/Amount string/);
    expect(outputs["models/runtime.go"]).not.toMatch(/type String\w+ /);
  });

  it("reserves runtime names of string-encoded scalars", async () => {
    const [, diagnostics] = await emit().compileAndDiagnose(`
      @service namespace S;
      model StringInt64 { @encode(string) id: int64; }
      @get op read(): StringInt64;
    `);
    expect(diagnostics.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-go/duplicate-name");
  });

  it("diagnoses mixed enum members sharing text", async () => {
    const [, diagnostics] = await emit().compileAndDiagnose(`
      @service namespace S;
      enum Clash { A: "1", B: 1 }
      model M { c: Clash; }
      @get op read(): M;
    `);
    expect(
      diagnostics.some((d) => d.code === "@abhigyakrishna/tspgen-go/unsupported-type" && d.message.includes("share")),
    ).toBe(true);
  });
});

describe("Go optional presence (features.optional-presence)", () => {
  const presence = { "go-version": "1.24", features: { "optional-presence": true } };

  it("declares Optional[T] fields with omitzero for optional nullable properties only", async () => {
    const { outputs } = await emit(presence).compile(fixture("presence.tsp"));
    const models = outputs["models/models.go"];
    expect(models).toContain('Label Optional[string] `json:"label,omitzero" tsp:"optional,?_"`');
    expect(models).toContain('Inner Optional[*Inner] `json:"inner,omitzero" tsp:"optional,?_"`');
    expect(models).toContain('Count Optional[StringInt64] `json:"count,omitzero" tsp:"optional,?_"`');
    expect(models).toContain('Plain *string `json:"plain,omitempty" tsp:"optional,_"`');
    expect(models).toContain('Required *string `json:"required" tsp:"required,?_"`');
    expect(outputs["models/runtime.go"]).toContain("type Optional[T any] struct");
  });

  it("round-trips absent, null and values in Go", async () => {
    const { outputs } = await emit(presence).compile(fixture("presence.tsp"));
    runGo(outputs, { "models/presence_test.go": fixture("presence_test.go") });
  }, 180000);

  it("keeps pointers unless enabled", async () => {
    const { outputs } = await emit().compile(fixture("presence.tsp"));
    expect(outputs["models/models.go"]).toContain('Label *string `json:"label,omitempty" tsp:"optional,?_"`');
    expect(outputs["models/runtime.go"]).not.toContain("Optional[T any]");
  });

  it("requires Go 1.24 and reserves runtime names", async () => {
    const [, old] = await emit({ features: { "optional-presence": true } }).compileAndDiagnose(fixture("presence.tsp"));
    expect(old.some((d) => d.code === "@abhigyakrishna/tspgen-go/unsupported-type" && d.message.includes("1.24"))).toBe(
      true,
    );
    const [, clash] = await emit(presence).compileAndDiagnose(`
      @service namespace S;
      model Optional { name?: string | null; }
      @get op read(): Optional;
    `);
    expect(clash.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-go/duplicate-name");
  });
});

describe("Go lifecycle payloads (features.lifecycle-models)", () => {
  it("generates read/create/update projections used by client and server", async () => {
    const { outputs } = await emit({ features: { "lifecycle-models": true }, targets }).compile(
      fixture("lifecycle.tsp"),
    );
    const models = outputs["models/models.go"];
    expect(models).toMatch(/type UserCreate struct \{[^}]*Password string/);
    expect(models).toMatch(/type UserUpdate struct \{[^}]*Nested \*UserUpdate/);
    expect(models).not.toMatch(/type User struct \{[^}]*Password/);
    expect(outputs["client/client.go"]).toContain("Body *models.UserCreate");
    runGo(outputs, { "models/lifecycle_test.go": fixture("lifecycle_test.go") });
  }, 180000);

  it("retains the existing model shapes unless enabled", async () => {
    const { outputs } = await emit().compile(fixture("lifecycle.tsp"));
    expect(outputs["models/models.go"]).toMatch(/type User struct \{[^}]*Password string/);
    expect(outputs["models/models.go"]).not.toContain("UserCreate");
  });
});

describe("Go HTTP targets with the new model shapes", () => {
  it("compiles clients and servers using tuples, mixed enums, string-encoded and Optional fields", async () => {
    const { outputs } = await emit({ "go-version": "1.24", features: { "optional-presence": true }, targets }).compile(`
      @service namespace S;
      @encode(string) scalar BigId extends int64;
      enum Mixed { Text: "text", One: 1 }
      model Item { pair: [string, int32]; @encode(string) id: int64; mixed: Mixed; label?: string | null; }
      @route("/items/{kind}") op write(@path kind: Mixed, @query id: BigId, @body item: Item): Item;
    `);
    runGo(outputs, {});
  }, 180000);
});
