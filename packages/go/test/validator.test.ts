import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { runGo } from "./helpers.js";

const Tester = createTester(resolve(import.meta.dirname, ".."), {
  libraries: ["@typespec/http", "@abhigyakrishna/tspgen-core", "@abhigyakrishna/tspgen-go"],
})
  .importLibraries()
  .using("Http");
const module = "example.com/validator/models";
const fixture = (name: string) => readFileSync(resolve(import.meta.dirname, "fixtures", name), "utf8");

describe("Go validator struct tags", () => {
  it("keeps validator tags opt-in", async () => {
    const { outputs } = await Tester.emit("@abhigyakrishna/tspgen-go", { module }).compile(fixture("validator.tsp"));
    expect(outputs["models/models.go"]).not.toContain('validate:"');
    expect(outputs["models/models.go"]).toContain("Validate() error");
    expect(outputs["models/go.mod"]).not.toContain("go-playground");
  });

  it.each(["pointers", "values"])(
    "validates generated structs with optional-fields=%s",
    async (optionalFields) => {
      const { outputs } = await Tester.emit("@abhigyakrishna/tspgen-go", {
        module,
        "optional-fields": optionalFields,
        "scalar-style": "alias",
        features: { validator: true },
      }).compile(fixture("validator.tsp"));
      expect(outputs["models/models.go"]).toContain('validate:"min=2,max=4"');
      expect(outputs["models/models.go"]).toContain(
        'AdditionalProperties map[string]*Child `json:"-" tsp:"additional,m_" validate:"omitempty,dive,required"`',
      );
      const tests = fixture("validator_test.go");
      runGo(
        {
          ...outputs,
          "checks/go.mod": `module example.com/validator/checks\ngo 1.27\nrequire github.com/go-playground/validator/v10 v10.30.1\n`,
        },
        {
          "checks/validator_test.go": tests,
          "checks/go.sum": readFileSync(resolve(import.meta.dirname, "../../../e2e/go/go.sum"), "utf8"),
        },
      );
    },
    180000,
  );

  it("adds format tags for email, uuid and url strings that stay plain strings", async () => {
    const spec = `using TspGen; @service namespace S;
      @format("email") scalar email extends string;
      @format("uuid") scalar uuid extends string;
      model Contact {
        mail: email;
        id: uuid;
        site: url;
        @minLength(3) bounded: email;
        maybe?: email;
        aliases: email[];
        optionalAliases?: email[];
        nullable: email | null;
        encoded: string;
      }
      @post op write(@body contact: Contact): Contact;`;
    const on = await Tester.emit("@abhigyakrishna/tspgen-go", { module, features: { validator: true } }).compile(spec);
    const models = on.outputs["models/models.go"];
    expect(models).toMatch(/Mail string .*validate:"email"/);
    expect(models).toMatch(/Id string .*validate:"uuid"/);
    expect(models).toMatch(/Site string .*validate:"url"/);
    expect(models).toContain('validate:"min=3,email"');
    expect(models).toMatch(/Maybe .*validate:"omitnil,email"/);
    expect(models).toMatch(/Aliases \[\]string .*validate:"required,dive,email"/);
    expect(models).toMatch(/OptionalAliases .*validate:"omitnil,dive,email"/);
    expect(models).toMatch(/Nullable .*validate:"omitnil,email"/);
    expect(models).toMatch(/Encoded string `json:"encoded" tsp:"required,_"`/);
    const google = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module,
      uuid: "google",
      features: { validator: true },
    }).compile(spec);
    expect(google.outputs["models/models.go"]).not.toContain('validate:"uuid"');
    const off = await Tester.emit("@abhigyakrishna/tspgen-go", { module }).compile(spec);
    expect(off.outputs["models/models.go"]).not.toContain("validate:");
  });

  it("supports validator metadata independently of generated Validate methods", async () => {
    const { outputs } = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module,
      features: { validator: false, validation: false },
    }).compile(`using TspGen; @service namespace S;
      @meta("go", #{ features: #{ validator: true } }) model Checked { @minLength(2) name: string; }
      model Plain { checked: Checked; }
      @get op read(): Plain;
    `);
    expect(outputs["models/models.go"]).toContain('validate:"min=2"');
    expect(outputs["models/models.go"]).not.toContain("Validate() error");
  });
});
