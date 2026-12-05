import { afterAll, describe, expect, it } from "vitest";
import { emitter } from "./tester.js";
import { cleanup, load, tsc } from "./tsc.js";

afterAll(cleanup);

const spec = `
  @service namespace Shop;
  model Pet { @encodedName("application/xml", "pet-name") name: string; age?: int32; ok: boolean; at: utcDateTime; tags: string[] }
  @route("/pets") @post op create(@header contentType: "application/xml", @body pet: Pet): void;
`;

describe("XML codec", () => {
  it("round-trips a model", async () => {
    const { outputs } = await emitter().compile(spec);
    expect(tsc(outputs)).toBe("");
    const { encodeXml, decodeXml } = await load(outputs, "models/xml-codec.ts");
    const pet = { name: 'a<b>&"c', ok: true, at: "2024-01-01T00:00:00Z", tags: ["x", ""] };
    const xml = encodeXml("Pet", pet);
    expect(xml).toContain("<pet-name>a&lt;b&gt;&amp;");
    expect(decodeXml("Pet", xml)).toEqual(pet);
    expect(
      decodeXml(
        "Pet",
        "<?xml version='1.0'?><!-- c --><Pet><pet-name><![CDATA[<&>]]>&#65;</pet-name><ok>false</ok><at>x</at><tags/></Pet>",
      ),
    ).toMatchObject({ name: "<&>A", ok: false, tags: [] });
  });

  it.each([
    ["a DTD", "<!DOCTYPE Pet><Pet/>"],
    ["an entity declaration", '<!DOCTYPE Pet [<!ENTITY x SYSTEM "file:///etc/passwd">]><Pet>&x;</Pet>'],
    ["an unknown entity", "<Pet><pet-name>&x;</pet-name></Pet>"],
    ["unclosed elements", "<Pet><pet-name>"],
    ["mismatched tags", "<Pet><pet-name></Pet></pet-name>"],
    ["a second root", "<Pet/><Pet/>"],
    ["very deep nesting", `<Pet>${"<a>".repeat(5000)}${"</a>".repeat(5000)}</Pet>`],
  ])("refuses %s", async (_name, xml) => {
    const { outputs } = await emitter().compile(spec);
    const { decodeXml, XmlError } = await load(outputs, "models/xml-codec.ts");
    expect(() => decodeXml("Pet", xml)).toThrow(XmlError);
  });

  it("emits no codec without XML bodies, and warns about what XML cannot express", async () => {
    const plain = await emitter().compile("@service namespace S; model A { a: string } op get(): A;");
    expect(Object.keys(plain.outputs).some((p) => p.includes("xml"))).toBe(false);
    const diagnostics = await emitter().diagnose(
      '@service namespace S; model A { a: unknown } @post op send(@header contentType: "application/xml", @body a: A): void;',
    );
    expect(diagnostics.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-typescript/unsupported-xml");
  });
});

describe("package-files", () => {
  const service = '@service(#{ title: "Pet Shop" }) namespace PetShop; model Pet { name: string } op get(): Pet;';

  it("is off by default", async () => {
    const { outputs } = await emitter().compile(service);
    expect(outputs["package.json"]).toBeUndefined();
    expect(outputs["README.md"]).toBeUndefined();
  });

  it("emits package.json, tsconfig.json and README.md", async () => {
    const { outputs } = await emitter({
      features: { zod: true, "package-files": true },
      "package-name": "@acme/pets",
      "package-version": "2.1.0",
    }).compile(service);
    const pkg = JSON.parse(outputs["package.json"]) as Record<string, any>;
    expect(pkg).toMatchObject({
      name: "@acme/pets",
      version: "2.1.0",
      type: "module",
      dependencies: { zod: expect.any(String) },
    });
    expect(pkg["main"]).toBe("./dist/models/index.js");
    expect(JSON.parse(outputs["tsconfig.json"])).toMatchObject({ compilerOptions: { strict: true, outDir: "dist" } });
    expect(outputs["README.md"]).toContain("# @acme/pets");
  });

  it("names the package after the service, and refuses a bad name", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      features: { "package-files": true },
      "package-name": "Not Valid",
    }).compileAndDiagnose(service);
    expect((JSON.parse(outputs["package.json"]) as { name: string }).name).toBe("pet-shop");
    expect(diagnostics.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-typescript/invalid-package-name");
  });
});

describe("operation names", () => {
  it("renames an operation called constructor and keeps shared names unique", async () => {
    const { outputs } = await emitter().compile(
      '@service namespace S; interface A { @route("/c") @get constructor(): void; }',
    );
    expect(tsc(outputs)).toBe("");
  });
});

describe("models sharing a name", () => {
  it("are qualified by namespace only where names collide", async () => {
    const { outputs } = await emitter({ features: { zod: true } }).compile(`
      @service namespace S;
      namespace One { model Cat { a: string } model Only { x: string } }
      namespace Two { model Cat { b: string } }
      @TS.name("Kitty") model Cat { c: string }
      op use(@body b: { one: One.Cat; two: Two.Cat; own: Cat; only: One.Only }): void;
    `);
    expect(tsc(outputs)).toBe("");
    expect(
      Object.keys(outputs)
        .filter((p) => /models\/(.*Cat|Kitty|.*Only)/.test(p))
        .toSorted(),
    ).toEqual(["models/Kitty.ts", "models/OneCat.ts", "models/Only.ts", "models/TwoCat.ts"]);
  });

  it("keep @TS.name, and still report names nothing tells apart", async () => {
    const { outputs } = await emitter().compile(`
      @service namespace S;
      namespace One { @TS.name("Cat") model Cat { a: string } }
      namespace Two { model Cat { b: string } }
      op use(@body b: { one: One.Cat; two: Two.Cat }): void;
    `);
    expect([outputs["models/Cat.ts"], outputs["models/TwoCat.ts"]]).not.toContain(undefined);
    const diagnostics = await emitter().diagnose(
      '@service namespace S; @TS.name("X") model A { a: string } @TS.name("X") model B { b: string } op use(@body b: { a: A; b: B }): void;',
    );
    expect(diagnostics.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-typescript/duplicate-type-name");
  });
});
