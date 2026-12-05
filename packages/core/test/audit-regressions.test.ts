import { resolvePath } from "@typespec/compiler";
import { resolveVirtualPath } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import {
  buildApiIR,
  lineComments,
  MANIFEST_FILE,
  mergeMeta,
  pascal,
  pathTemplateSegments,
  writeOutputs,
  type ModelIR,
} from "../src/index.js";
import { Tester } from "./tester.js";

describe("core audit regressions", () => {
  it("preserves extra properties on anonymous models that spread one named model", async () => {
    const { program } = await Tester.compile(`
      @service namespace S;
      model Base { id: string; }
      model Wrapper { data: { ...Base; extra: int32; }; }
    `);
    const api = buildApiIR(program);
    const wrapper = api.types.find((t): t is ModelIR => t.kind === "model" && t.name === "Wrapper")!;
    const dataRef = wrapper.properties.find((p) => p.name === "data")!.type;
    expect(dataRef.kind).toBe("named");
    const dataId = dataRef.kind === "named" ? dataRef.id : "";
    expect(dataId).not.toBe("S.Base");
    const anon = api.types.find((t): t is ModelIR => t.kind === "model" && t.id === dataId)!;
    expect(anon.properties.map((p) => p.name)).toEqual(["id", "extra"]);
  });

  it("collects multi-level discriminator inheritance", async () => {
    const { program } = await Tester.compile(`
      @service namespace S;
      @discriminator("kind") model Animal { kind: string; }
      model Mammal extends Animal { warm: boolean; }
      model Dog extends Mammal { kind: "dog"; bark: boolean; }
    `);
    const api = buildApiIR(program);
    const animal = api.types.find((t): t is ModelIR => t.kind === "model" && t.name === "Animal")!;
    expect(animal.discriminator?.mapping).toEqual({ dog: "S.Dog" });
  });

  it("collects paging.itemType under response visibility with payloadVisibility", async () => {
    const { program } = await Tester.compile(`
      @service namespace S;
      model Pet {
        @visibility(Lifecycle.Read) id: string;
        name: string;
      }
      model Page { @pageItems items: Pet[]; }
      @list @post @route("/pets/search") op search(@body q: Pet): Page;
    `);
    const api = buildApiIR(program, { payloadVisibility: true });
    const op = api.services[0].groups[0].operations[0];
    expect(op.paging?.itemType).toEqual({ kind: "named", id: "S.Pet" });
  });

  it("does not permanently cache invalid mutually recursive generic declarations", async () => {
    const { program } = await Tester.compile(`
      @service namespace S;
      model B<T> { c: C<T>; bad: { x: T }; }
      model C<T> { b: B<T>; v: T; }
      model Holder { b: B<string>; c: C<int32>; }
    `);
    const api = buildApiIR(program, { generics: true });
    const anonPropKinds = api.types
      .filter((t): t is ModelIR => t.kind === "model" && t.id.startsWith("$anon."))
      .flatMap((t) => t.properties.map((p) => p.type.kind));
    expect(anonPropKinds).not.toContain("typeParam");
    const cModel = api.types.find((t): t is ModelIR => t.kind === "model" && t.name.startsWith("C"));
    expect(cModel?.typeParameters).toBeUndefined();
  });

  it("does not leak first instance scalar constraints onto generic template properties", async () => {
    const { program } = await Tester.compile(`
      @service namespace S;
      @minValue(1) scalar PosInt extends int32;
      model Box<T> { value: T; }
      model Holder { a: Box<PosInt>; b: Box<string>; }
    `);
    const api = buildApiIR(program, { generics: true });
    const box = api.types.find((t): t is ModelIR => t.kind === "model" && t.name === "Box")!;
    expect(box.typeParameters).toEqual(["T"]);
    expect(box.properties[0].constraints).toBeUndefined();
  });

  it("includes literal arguments in templateArgsName", async () => {
    const { program } = await Tester.compile(`
      @service namespace S;
      model Env<K extends string, V> { kind: K; value: V; }
      model Holder { a: Env<"user", string>; b: Env<"admin", string>; }
    `);
    const api = buildApiIR(program, { generics: false });
    const names = api.types
      .filter((t) => t.name.startsWith("Env"))
      .map((t) => t.name)
      .toSorted();
    expect(names).toEqual(["EnvAdminString", "EnvUserString"]);
  });

  it("splits CR/LS/PS in lineComments in linear time and strips trailing punctuation in pascal", () => {
    expect(lineComments("a\rb\u2028c\u2029d\r\n", "//")).toBe("// a\n// b\n// c\n// d");
    const start = performance.now();
    lineComments(`${"\n".repeat(40000)}x`, "//");
    expect(performance.now() - start).toBeLessThan(200);
    expect(pascal("foo_")).toBe("Foo");
    expect(pascal("a-b!")).toBe("AB");
    expect(pascal("---")).toBe("");
  });

  it("handles {/path}.json and literal ?query in pathTemplateSegments", () => {
    expect(pathTemplateSegments("/files{/path}.json")).toEqual([
      [{ kind: "literal", text: "files" }],
      [
        { kind: "param", operator: "/", name: "path", continued: false },
        { kind: "literal", text: ".json" },
      ],
    ]);
    expect(pathTemplateSegments("/pets?a=1")).toEqual([[{ kind: "literal", text: "pets" }]]);
  });

  it("rejects path traversal on writeOutputs and clears stale outputDirs", async () => {
    const { program } = await Tester.compile(`model M {}`);
    const out = resolveVirtualPath("safe-out");
    await expect(writeOutputs(program, out, [{ path: "../escape.txt", content: "bad" }])).rejects.toThrow(
      /Unsafe output file path/,
    );
    await writeOutputs(program, out, [], { owner: "ts", outputDirs: ["../other"] });
    await writeOutputs(program, out, [], { owner: "ts", outputDirs: [] });
    await expect(program.host.readFile(resolvePath(out, MANIFEST_FILE))).rejects.toThrow();
  });

  it("avoids prototype mutation in mergeMeta", () => {
    const merged = mergeMeta({}, JSON.parse('{"__proto__":{"polluted":true}}'));
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
  });
});
