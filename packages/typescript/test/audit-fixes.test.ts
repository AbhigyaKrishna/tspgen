import { afterAll, describe, expect, it } from "vitest";
import { tsHelpers } from "../src/helpers.js";
import { renderImports } from "../src/imports.js";
import { constrain } from "../src/transform/constraints.js";
import { arrayOf, bigUse, scalarUse } from "../src/transform/type-map.js";
import { emitter } from "./tester.js";
import { cleanup, load, tsc } from "./tsc.js";

afterAll(cleanup);

describe("TypeScript emitter audit regression tests", () => {
  it("Sec 4.1: rejects path-traversal @TS.name and escapes import specifiers", async () => {
    const [{ outputs }, diagnostics] = await emitter().compileAndDiagnose(`
      using TspGen;
      @service namespace S;
      @TS.name("../../pwn") model Safe { x: string }
    `);
    expect(diagnostics.some((d) => d.code === "@abhigyakrishna/tspgen-typescript/invalid-name")).toBe(true);
    expect(Object.keys(outputs).some((p) => p.includes(".."))).toBe(false);
    expect(outputs["models/Safe.ts"]).toBeDefined();

    const lines = renderImports(
      "models/A",
      [{ name: "X", from: 'evil"; console.log(1); //', typeOnly: true, external: true }],
      "",
    );
    expect(lines).toEqual(['import type { X } from "evil\\"; console.log(1); //";']);
  });

  it("Sec 4.5 & 4.6: toIntegerText rejects huge exponents without OOM/RangeError and stringifyJson fallback resists injection", async () => {
    const { outputs } = await emitter({
      features: { zod: true, effect: true },
      layout: "single-file",
      "big-numbers": "bigint",
    }).compile(`
      @service namespace S;
      model Item { id: int64; note: string }
    `);
    const mod = await load(outputs, "types.ts");

    // Sec 4.6: huge exponents must return undefined immediately (not RangeError / OOM / CPU hang).
    const started = Date.now();
    expect(mod.toIntegerText("1e999999999")).toBeUndefined();
    expect(mod.toIntegerText("1e500000000")).toBeUndefined();
    expect(mod.toIntegerText("1e100000000")).toBeUndefined();
    expect(mod.toIntegerText("1e10001")).toBeUndefined();
    expect(mod.toIntegerText("1e999999999999999999999999999")).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(mod.toIntegerText("1e3")).toBe("1000");
    expect(mod.ItemSchema.safeParse({ id: new mod.JsonNumber("1e999999999"), note: "ok" }).success).toBe(false);

    // Sec 4.5: simulate fallback runtime without JSON.rawJSON.
    const fallbackOutputs = {
      ...outputs,
      "types.ts": outputs["types.ts"].replace(
        "const nativeRawJson = (JSON as { rawJSON?: (text: string) => unknown }).rawJSON;",
        "const nativeRawJson: ((text: string) => unknown) | undefined = undefined;",
      ),
    };
    const fallbackMod = await load(fallbackOutputs, "types.ts");
    const injected = fallbackMod.stringifyJson({
      id: 9007199254740993n,
      evil1: "\u0000tspgen-number:true",
      evil2: "\u0000tspgen-number:[1,2]",
      evil3: "\u0000tspgen-number:123",
    });
    const parsed = JSON.parse(injected) as Record<string, unknown>;
    expect(parsed.evil1).toBe("\u0000tspgen-number:true");
    expect(parsed.evil2).toBe("\u0000tspgen-number:[1,2]");
    expect(parsed.evil3).toBe("\u0000tspgen-number:123");
    expect(injected).toContain('"id":9007199254740993');
  });

  it("Sec 4.9: escapes */ and newlines in jsdoc deprecated/defaultDoc/extra and banner", () => {
    const doc = tsHelpers.jsdoc("hello */ world", "", "old */ \n break", '"x */ \n y"', ["@see */ \n z"]);
    expect(doc).not.toMatch(/\*\/(?!\n$)/);
    expect(
      doc
        .split("\n")
        .slice(1, -2)
        .every((l) => l.startsWith(" *")),
    ).toBe(true);

    const b = tsHelpers.banner("Title\nconsole.log(1)\u2028bad");
    expect(b).not.toMatch(/[\r\n\u2028\u2029]/);
  });

  it("Bug 4.2 & 4.10: bigintBound guards non-numeric input, handles exclusive/fractional/exact bounds, and preserves array bounds on exactKeys", async () => {
    // Fractional bounds: >= 1.5 -> >= 2n, <= 1.5 -> <= 1n, > 1.5 -> >= 2n, < 1.5 -> <= 1n
    const frac = constrain(scalarUse("int64", "string"), {
      minValue: 1.5,
      maxValue: 3.5,
      minValueExclusive: 1.5,
      maxValueExclusive: 3.5,
    });
    expect(frac.schema).toContain("BigInt(v) >= 2n");
    expect(frac.schema).toContain("BigInt(v) <= 3n");

    // Exact numericBounds beyond 2^53
    const exact = constrain(scalarUse("int64", "string"), {
      minValue: 9007199254740992,
      numericBounds: { minValue: "9007199254740993" },
    });
    expect(exact.schema).toContain("BigInt(v) >= 9007199254740993n");
    expect(exact.effectSchema).toContain("BigInt(v) >= 9007199254740993n");

    // exactKeys(z.array(...)) keeps @minItems/@maxItems
    const arr = constrain(arrayOf(bigUse("bigIntNumber", "models/codecs", false)), { minItems: 1, maxItems: 5 });
    expect(arr.schema).toBe('exactKeys(z.array(bigIntNumber).min(1).max(5), "*")');
    expect(arr.effectSchema).toBe(
      'exactKeysEffect(Schema.mutable(Schema.Array(BigIntNumberEffect)).check(Schema.isMinLength(1), Schema.isMaxLength(5)), "*")',
    );

    // Runtime check: non-numeric string fails cleanly without SyntaxError, exclusive & exactKeys array bounds enforced
    const { outputs } = await emitter({
      features: { zod: true, effect: true },
      layout: "single-file",
      "big-numbers": "bigint",
    }).compile(`
      @service namespace S;
      model M {
        @minValueExclusive(1) @maxValueExclusive(5) @encode(string) strInt: int32;
        @minItems(1) @maxItems(2) ids: int64[];
      }
    `);
    expect(tsc(outputs)).toBe("");
    const { MSchema } = await load(outputs, "types.ts");
    expect(MSchema.safeParse({ strInt: "abc", ids: [1n] }).success).toBe(false);
    expect(MSchema.safeParse({ strInt: "1", ids: [1n] }).success).toBe(false);
    expect(MSchema.safeParse({ strInt: "5", ids: [1n] }).success).toBe(false);
    expect(MSchema.safeParse({ strInt: "2", ids: [] }).success).toBe(false);
    expect(MSchema.safeParse({ strInt: "2", ids: [1n, 2n, 3n] }).success).toBe(false);
    expect(MSchema.safeParse({ strInt: "2", ids: [1n, 2n] }).success).toBe(true);
  });

  it("Bug 4.4: handles recursive unions in isStructured() and recursive models in objectDefaultable() without stack overflow", async () => {
    const { outputs } = await emitter({
      features: { zod: true, defaults: true },
      layout: "single-file",
    }).compile(`
      @service namespace S;
      union Rec { s: string, a: Rec[] }
      model Tree { kids?: Tree[] = #[] }
      @route("/q") op query(@query r?: Rec): Tree;
    `);
    expect(outputs["types.ts"]).toContain("export type Rec =");
    expect(outputs["types.ts"]).toContain("export interface Tree");
    expect(tsc(outputs)).toBe("");
  });

  it("Bug 4.10: deduplicates colliding enum keys and emits valid code for empty enums", async () => {
    const { outputs } = await emitter({
      features: { zod: true, effect: true },
      layout: "single-file",
    }).compile(`
      @service namespace S;
      enum Empty {}
      union Colliding { "a-b", "a_b", "a b" }
    `);
    const types = outputs["types.ts"];
    expect(types).toContain("export type Empty = never;");
    expect(types).toContain("z.never()");
    expect(types).toContain("Schema.Never");
    expect(types).toContain('AB: "a-b"');
    expect(types).toContain('AB2: "a_b"');
    expect(types).toContain('AB3: "a b"');
    expect(tsc(outputs)).toBe("");
  });
});
