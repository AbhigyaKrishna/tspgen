import { resolvePath, type EmitContext } from "@typespec/compiler";
import { createTester, resolveVirtualPath } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import {
  emitLanguage,
  type LanguageEmitterOptions,
  type LanguageModule,
  buildApiIR,
  isXmlBody,
  loadXmlLibrary,
  loadVersioning,
  type ModelIR,
} from "../../src/index.js";
import { serviceVersions } from "../../src/ir/versioning.js";
import { Tester } from "../tester.js";

const XmlTester = createTester(resolvePath(import.meta.dirname, "../.."), {
  libraries: ["@typespec/http", "@typespec/xml", "@typespec/versioning"],
})
  .importLibraries()
  .using("Http", "Versioning");

describe("group names", () => {
  const spec = `
    @service namespace Api;
    namespace A.X { @route("/ax") interface Things { @get list(): string; } }
    namespace B.X { @route("/bx") interface Things { @get list(): string; } }
    @route("/o") interface Others { @get list(): string; }
  `;
  const names = async (uniqueGroups: boolean) => {
    const { program } = await Tester.compile(spec);
    return buildApiIR(program, { uniqueGroups })
      .services[0].groups.map((g) => g.name)
      .toSorted();
  };
  it("takes enclosing namespaces until unique, only when asked to", async () => {
    expect(await names(true)).toEqual(["AXThings", "BXThings", "Others"]);
    expect(await names(false)).toEqual(["Others", "Things", "Things"]);
  });
});

describe("discriminators", () => {
  it("maps members of extensible unions", async () => {
    const { program } = await Tester.compile(`
      @service namespace Api;
      union Kind { string, Golden: "golden" }
      @discriminator("kind") model Dog { kind: Kind }
      model Golden extends Dog { kind: Kind.Golden }
      @get op read(): Dog;
    `);
    const dog = buildApiIR(program).types.find((t) => t.id === "Api.Dog") as ModelIR;
    expect(dog.discriminator).toEqual({ property: "kind", mapping: { golden: "Api.Golden" } });
  });
});

describe("server variables", () => {
  it("keeps defaults and allowed values", async () => {
    const { program } = await Tester.compile(`
      @service
      @server("https://{region}.example.com/{tenant}", "x", { region: "eu" | "us" = "eu", tenant: string })
      namespace Api;
      @get op read(): string;
    `);
    expect(buildApiIR(program).services[0].servers[0].variables).toEqual([
      { name: "region", default: "eu", values: ["eu", "us"] },
      { name: "tenant" },
    ]);
  });
});

it("lists servers in declaration order and encodes header dates as rfc7231", async () => {
  const { program } = await Tester.compile(`
    @service @server("https://a.example.com", "a") @server("https://b.example.com", "b") namespace Api;
    @get op read(@header since: utcDateTime, @header @encode("rfc3339") iso: utcDateTime, @query at: utcDateTime): void;
  `);
  const [service] = buildApiIR(program, { wireEncodings: true }).services;
  expect(service.servers.map((s) => s.url)).toEqual(["https://a.example.com", "https://b.example.com"]);
  const encodings = service.groups[0].operations[0].params.map((p) =>
    p.type.kind === "scalar" ? p.type.wireEncoding?.name : undefined,
  );
  expect(encodings).toEqual(["rfc7231", "rfc3339", undefined]);
});

describe("docs", () => {
  it("adds @summary and examples", async () => {
    const { program } = await Tester.compile(`
      @service namespace Api;
      @example(#{ name: "Rex" }) model Pet { name: string }
      @summary("Short") @doc("Long")
      @opExample(#{ parameters: #{ id: "1" }, returnType: #{ name: "Rex" } })
      @get op read(@query id: string): Pet;
    `);
    const ir = buildApiIR(program);
    expect(ir.types.find((t) => t.id === "Api.Pet")?.docs).toBe('Example:\n{"name":"Rex"}');
    expect(ir.services[0].groups[0].operations[0].docs).toBe(
      'Short\n\nLong\n\nExample:\nParameters: {"id":"1"}\nReturns: {"name":"Rex"}',
    );
  });
});

describe("XML", () => {
  it("describes names, attributes, unwrapping and namespaces of specs with XML bodies", async () => {
    const { program } = await XmlTester.compile(`
      @service namespace Api;
      @Xml.name("pet") model Pet {
        @Xml.attribute id: string;
        @Xml.unwrapped tags: string[];
        @Xml.ns("https://example.com", "e") @Xml.name("label") title: string;
      }
      @get op read(): { @header contentType: "application/xml"; @body pet: Pet };
    `);
    const pet = buildApiIR(program, { xml: true, xmlLibrary: await loadXmlLibrary() }).types.find(
      (t) => t.id === "Api.Pet",
    ) as ModelIR;
    expect(pet.xml).toEqual({ name: "pet" });
    expect(pet.properties.map((p) => p.xml)).toEqual([
      { name: "id", attribute: true },
      { name: "tags", unwrapped: true, item: { name: "string" } },
      { name: "label", ns: { namespace: "https://example.com", prefix: "e" } },
    ]);
  });
  it("leaves specs without XML bodies alone", async () => {
    const { program } = await XmlTester.compile(
      "@service namespace Api; model Pet { id: string } @get op read(): Pet;",
    );
    expect((buildApiIR(program, { xml: true }).types[0] as ModelIR).xml).toBeUndefined();
  });
  it("treats a body also offering JSON as JSON", () => {
    expect(isXmlBody(["application/xml; charset=utf-8"])).toBe(true);
    expect(isXmlBody(["application/atom+xml"])).toBe(true);
    expect(isXmlBody(["application/xml", "application/json"])).toBe(false);
    expect(isXmlBody([])).toBe(false);
  });
});

describe("version: all", () => {
  const emit = async (members: string) => {
    const { program } = await XmlTester.compile(
      `@service @versioned(V) namespace Api; enum V { ${members} } @get op read(): string;`,
    );
    const seen: unknown[] = [];
    const language: LanguageModule = {
      name: "fake",
      templates: resolveVirtualPath("templates"),
      transform: (ir, ctx) => seen.push([ir.services[0].version?.name, ctx.options["all-versions"]]),
    };
    const context = { program, emitterOutputDir: resolveVirtualPath("out"), options: { version: "all" } };
    await emitLanguage(context as unknown as EmitContext<LanguageEmitterOptions>, language, []);
    return { seen, codes: program.diagnostics.map((d) => d.code) };
  };
  it("runs once per version", async () => {
    expect(await emit("v1, v2")).toEqual({
      seen: [
        ["v1", "v1"],
        ["v2", "v2"],
      ],
      codes: [],
    });
  });
  it("rejects versions whose names clash", async () => {
    expect(await emit("`1.0`, `1_0`")).toEqual({ seen: [], codes: ["@abhigyakrishna/tspgen-core/version-name-clash"] });
  });
});

it("leaves out never properties", async () => {
  const { program } = await Tester.compile(
    "@service namespace Api; model Pet { id: string; gone: never } @get op read(): Pet;",
  );
  const pet = buildApiIR(program).types.find((t) => t.id === "Api.Pet") as ModelIR;
  expect(pet.properties.map((p) => p.name)).toEqual(["id"]);
});

it("lists the versions of versioned services", async () => {
  const { program } = await XmlTester.compile(
    "@service @versioned(V) namespace Api; enum V { v1, v2 } @get op read(): string;",
  );
  expect(serviceVersions(program, (await loadVersioning(program)).versioning)).toEqual(["v1", "v2"]);
});
