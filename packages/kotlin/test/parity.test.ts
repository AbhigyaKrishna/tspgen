import { expectDiagnosticEmpty } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { emitter } from "./tester.js";

const DIR = "models/com/acme/models";

const xml = `
  @service namespace S;
  @encodedName("application/xml", "pet") model Pet { @encodedName("application/xml", "Id") id: int32; name?: string; tags: string[] }
  @route("/pet") interface Pets {
    @get read(): { @header contentType: "application/xml"; @body pet: Pet };
    @put save(@header contentType: "application/xml", @body pet: Pet): void;
  }
`;

describe("XML bodies", () => {
  it("emits the codec and the shape of every model of an XML body", async () => {
    const { outputs } = await emitter().compile(xml);
    const support = outputs[`${DIR}/xml/XmlSupport.kt`];
    expect(support).toContain("package com.acme.models.xml\n");
    expect(support).toContain('XmlName("Id")');
    expect(support).toContain('XmlArray(XmlName("string")');
    expect(support).toContain("override fun startDTD(");
  });

  it("emits nothing for JSON specs", async () => {
    const { outputs } = await emitter().compile(
      xml
        .replaceAll('application/xml"; @body', 'application/json"; @body')
        .replaceAll('application/xml", @body', 'application/json", @body'),
    );
    expect(Object.keys(outputs).filter((f) => f.includes("Xml"))).toEqual([]);
  });

  it("reports bodies XML cannot express", async () => {
    const [, diagnostics] = await emitter().compileAndDiagnose(`
      @service namespace S;
      model A { a: string } model B { b: string }
      model Box { value: A | B }
      @put op save(@header contentType: "application/xml", @body box: Box): void;
    `);
    expect(diagnostics.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-kotlin/unsupported-xml");
  });
});

describe("types of the same name", () => {
  it("prefixes them with their namespace, keeping the outermost one's name", async () => {
    const [{ outputs }, diagnostics] = await emitter().compileAndDiagnose(`
      @service namespace S;
      model Pet { id: int32 }
      namespace Cats { model Pet { meow: boolean } }
      namespace Dogs { model Pet { bark: boolean } }
      @get op read(): { a: Pet; b: Cats.Pet; c: Dogs.Pet };
    `);
    expectDiagnosticEmpty(diagnostics);
    expect(outputs[`${DIR}/Pet.kt`]).toContain("val id: Int");
    expect(outputs[`${DIR}/CatsPet.kt`]).toContain("val meow: Boolean");
    expect(outputs[`${DIR}/DogsPet.kt`]).toContain("val bark: Boolean");
  });
});

describe("nested discriminators", () => {
  it("selects the subtype level by level and writes every discriminator", async () => {
    const { outputs } = await emitter().compile(`
      @service namespace S;
      @discriminator("kind") model Fish { age: int32 }
      @discriminator("sharktype") model Shark extends Fish { kind: "shark"; sharktype: string }
      model Saw extends Shark { sharktype: "saw" }
      model Salmon extends Fish { kind: "salmon" }
      @get op read(): Fish;
    `);
    expect(outputs[`${DIR}/Fish.kt`]).toContain('"shark" -> Shark.serializer()');
    expect(outputs[`${DIR}/Shark.kt`]).toContain('"saw" -> Saw.serializer()');
    expect(outputs[`${DIR}/Saw.kt`]).toContain('val kind: String = "shark"');
    expect(outputs[`${DIR}/Saw.kt`]).toContain('val sharktype: String = "saw"');
  });
});

describe("features.package-files", () => {
  const spec = "@service namespace S; @get op read(): string;";

  it("emits a publishable Gradle build and a README", async () => {
    const { outputs } = await emitter({
      "package-name": "com.shop:shop-api",
      "package-version": "2.3.4",
      features: { "package-files": true },
    }).compile(spec);
    const build = outputs["build.gradle.kts"];
    expect(build).toContain('group = "com.shop"\nversion = "2.3.4"\n');
    expect(build).toContain('artifactId = "shop-api"');
    expect(outputs["settings.gradle.kts"]).toContain('rootProject.name = "shop-api"');
    expect(outputs["README.md"]).toContain("com.shop:shop-api:2.3.4");
  });

  it("is off by default", async () => {
    const { outputs } = await emitter().compile(spec);
    expect(outputs["build.gradle.kts"]).toBeUndefined();
    expect(outputs["README.md"]).toBeUndefined();
  });
});

describe("untagged unions of enums sharing values", () => {
  it("takes the first variant declaring a value", async () => {
    const { outputs } = await emitter().compile(`
      @service namespace S;
      enum A { x, y } enum B { y, z } enum C { w }
      model Box { v: A | B | C }
      @get op read(): Box;
    `);
    const union = Object.values(outputs).find((text) => text.includes("sealed interface BoxV"))!;
    expect(union).toContain("if (matches.none { it is A }) if (");
    expect(union.split("matches.none").length).toBe(2);
  });
});

describe("discriminated models nothing extends", () => {
  it("are data classes with their discriminator", async () => {
    const { outputs } = await emitter().compile(`
      @service namespace S;
      @discriminator("kind") model Fish { kind: string; size: int32 }
      @get op read(): Fish;
    `);
    expect(outputs[`${DIR}/Fish.kt`]).toContain("data class Fish(\n    val kind: String,\n    val size: Int,\n)");
  });
});
