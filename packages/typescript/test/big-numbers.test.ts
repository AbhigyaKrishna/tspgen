import { afterAll, describe, expect, it } from "vitest";
import { emitter } from "./tester.js";
import { cleanup, load, tsc } from "./tsc.js";

afterAll(cleanup);

const SPEC = `
  @service namespace S;
  model Account {
    id: int64;
    balance: uint64;
    big: integer;
    @minValue(10) @maxValue(9007199254740993) bounded: int64;
    ratio: numeric;
    price: decimal;
    small: int32;
    ratioF: float64;
    @encode(string) idStr: int64;
    ids: int64[];
    byName: Record<int64>;
    maybe?: int64 | null;
    nested?: Account;
  }
  union IdOrName { int64, string }
  model Holder { key: IdOrName; pair: [int64, string] }
  @route("/accounts/{id}") op get(@path id: int64, @query since?: int64): Account;
  @route("/count") op count(): int64;
`;

const WIRE =
  '{"id":9007199254740993,"balance":18446744073709551615,"big":123456789012345678901234567890,"bounded":9007199254740993,' +
  '"ratio":0.1000000000000000000001,"price":12.50,"small":1,"ratioF":1.0,"idStr":"9007199254740993",' +
  '"ids":[1,9007199254740993],"byName":{"a":9007199254740995},"maybe":null,' +
  '"nested":{"id":-9007199254740993,"balance":0,"big":1e3,"bounded":10,"ratio":1,"price":"2.5","small":2,"ratioF":0.5,"idStr":"1","ids":[],"byName":{}}}';

async function generate(mode: string, features: Record<string, boolean> = { zod: true, effect: true }) {
  const { outputs } = await emitter({ features, layout: "single-file", "big-numbers": mode }).compile(SPEC);
  return outputs;
}

describe("big-numbers", () => {
  it("number (default) keeps int64/numeric as number and decimal as string", async () => {
    const { outputs } = await emitter({ features: { zod: true }, layout: "single-file" }).compile(SPEC);
    expect(outputs["types.ts"]).toContain("id: number;");
    expect(outputs["types.ts"]).toContain("ratio: number;");
    expect(outputs["types.ts"]).not.toContain("parseJson");
    expect(outputs["types.ts"]).not.toContain("exactKeys");
  });

  it("bigint: int64/uint64/integer are bigint, numeric/decimal exact strings, other numbers unchanged", async () => {
    const types = (await generate("bigint"))["types.ts"];
    expect(types).toContain("  id: bigint;");
    expect(types).toContain("  balance: bigint;");
    expect(types).toContain("  big: bigint;");
    expect(types).toContain("  ratio: string;");
    expect(types).toContain("  price: string;");
    expect(types).toContain("  small: number;");
    expect(types).toContain("  idStr: bigint;");
    expect(types).toContain("  ids: bigint[];");
    expect(types).toContain('balance: bigIntNumber.refine((v) => v >= 0n, "Expected a non-negative integer"),');
    expect(types).toContain(
      'bounded: bigIntNumber.refine((v) => compareDecimal(String(v), "10") >= 0, "Expected a value >= 10").refine((v) => compareDecimal(String(v), "9007199254740993") <= 0, "Expected a value <= 9007199254740993"),',
    );
    expect(types).toContain('ids: exactKeys(z.array(bigIntNumber), "*"),');
    expect(types).toContain('}), ["id","balance","big","bounded","ratio","price","maybe"]);');
    expect(types).toContain("idStr: bigIntString,");
    expect(types).toContain('}), ["key"]);');
    expect(types).toContain("export const IdOrNameSchema: z.ZodType<IdOrName> = z.union([bigIntNumber, z.string()]);");
    expect(types).toContain('exactKeys(z.tuple([bigIntNumber, z.string()]), ["0"])');
  });

  it("string: int64/uint64/integer/numeric are exact strings", async () => {
    const types = (await generate("string"))["types.ts"];
    expect(types).toContain("  id: string;");
    expect(types).toContain("  idStr: string;");
    expect(types).toContain("id: integerText,");
    expect(types).toContain("ratio: decimalText,");
  });

  it("type-checks (zod + Effect, both modes)", async () => {
    for (const mode of ["bigint", "string"]) expect(tsc(await generate(mode))).toBe("");
    expect(tsc(await generate("bigint", { zod: true }))).toBe("");
    expect(tsc(await generate("bigint", { effect: true }))).toBe("");
  }, 300_000);

  it("warns and keeps numbers without zod or Effect", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      "big-numbers": "bigint",
      layout: "single-file",
    }).compileAndDiagnose(SPEC);
    expect(outputs["types.ts"]).toContain("id: number;");
    expect(diagnostics.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-core/unsupported-feature");
  });

  describe("runtime", () => {
    it("bigint: parseJson + schema decode exactly; encode + stringifyJson write the same JSON numbers", async () => {
      const m = await load(await generate("bigint"), "types.ts");
      const account = m.AccountSchema.parse(m.parseJson(WIRE));
      expect(account.id).toBe(9007199254740993n);
      expect(account.balance).toBe(18446744073709551615n);
      expect(account.big).toBe(123456789012345678901234567890n);
      expect(account.ratio).toBe("0.1000000000000000000001");
      expect(account.price).toBe("12.50");
      expect(account.small).toBe(1);
      expect(account.ratioF).toBe(1);
      expect(account.idStr).toBe(9007199254740993n);
      expect(account.ids).toEqual([1n, 9007199254740993n]);
      expect(account.byName).toEqual({ a: 9007199254740995n });
      expect(account.nested.id).toBe(-9007199254740993n);
      expect(account.nested.big).toBe(1000n);
      expect(account.nested.price).toBe("2.5");
      const text = m.stringifyJson(m.AccountSchema.encode(account));
      expect(text).toContain('"id":9007199254740993,');
      expect(text).toContain('"balance":18446744073709551615,');
      expect(text).toContain('"ratio":0.1000000000000000000001,');
      expect(text).toContain('"price":12.50,');
      expect(text).toContain('"idStr":"9007199254740993"');
      expect(text).toContain('"ids":[1,9007199254740993]');
      expect(text).toContain('"ratioF":1,');
      // Round trip
      expect(m.AccountSchema.parse(m.parseJson(text))).toEqual(account);
    });

    it("checks bounds and signs exactly", async () => {
      const m = await load(await generate("bigint"), "types.ts");
      const base = JSON.parse(WIRE.replaceAll(/\d{16,}/g, "1"));
      delete base.nested;
      base.bounded = 10;
      const parse = (patch: string) =>
        m.AccountSchema.safeParse(m.parseJson(JSON.stringify(base).replace(/}$/, `,${patch}}`))).success;
      expect(parse('"bounded":9007199254740993')).toBe(true);
      expect(parse('"bounded":9007199254740994')).toBe(false);
      expect(parse('"bounded":9')).toBe(false);
      expect(parse('"balance":-1')).toBe(false);
      expect(parse('"id":1.5')).toBe(false);
      expect(parse('"id":"12"')).toBe(true);
    });

    it("unions, tuples and root numbers keep their exact text; floats elsewhere are untouched", async () => {
      const m = await load(await generate("bigint"), "types.ts");
      const holder = m.HolderSchema.parse(m.parseJson('{"key":9007199254740993,"pair":[9007199254740995,"x"]}'));
      expect(holder).toEqual({ key: 9007199254740993n, pair: [9007199254740995n, "x"] });
      expect(m.HolderSchema.parse(m.parseJson('{"key":"name","pair":[1,"x"]}'))).toEqual({
        key: "name",
        pair: [1n, "x"],
      });
      const root = m.parseJson("9007199254740993");
      expect(root).toBeInstanceOf(m.JsonNumber);
      expect(m.parseJson("12.5")).toBe(12.5);
      expect(m.parseJson('{"a":1.0,"b":[0.1]}')).toEqual({ a: 1, b: [0.1] });
      expect(m.stringifyJson({ a: 9007199254740993n })).toBe('{"a":9007199254740993}');
    });

    it("string: decodes exact decimal text and encodes JSON numbers", async () => {
      const m = await load(await generate("string"), "types.ts");
      const account = m.AccountSchema.parse(m.parseJson(WIRE));
      expect(account.id).toBe("9007199254740993");
      expect(account.big).toBe("123456789012345678901234567890");
      expect(account.nested.big).toBe("1000");
      expect(account.idStr).toBe("9007199254740993");
      const text = m.stringifyJson(m.AccountSchema.encode(account));
      expect(text).toContain('"id":9007199254740993,');
      expect(text).toContain('"idStr":"9007199254740993"');
    });

    it("Effect schemas decode and encode the same way", async () => {
      const m = await load(await generate("bigint"), "types.ts");
      const { Schema } = await import("effect");
      const account = Schema.decodeUnknownSync(m.AccountEffectSchema)(m.parseJson(WIRE)) as Record<string, unknown>;
      expect(account.id).toBe(9007199254740993n);
      expect(account.ids).toEqual([1n, 9007199254740993n]);
      expect(account.ratio).toBe("0.1000000000000000000001");
      const text = m.stringifyJson(Schema.encodeUnknownSync(m.AccountEffectSchema)(account));
      expect(text).toContain('"id":9007199254740993,');
      expect(() =>
        Schema.decodeUnknownSync(m.AccountEffectSchema)(
          m.parseJson(WIRE.replace('"bounded":9007199254740993', '"bounded":9')),
        ),
      ).toThrow();
    });

    it("falls back to a lossless parser and placeholder serializer without reviver source text or JSON.rawJSON", async () => {
      const outputs = await generate("bigint");
      const json = JSON as unknown as { parse: typeof JSON.parse; rawJSON?: unknown };
      const parse = json.parse;
      const rawJSON = json.rawJSON;
      json.parse = function (text: string, reviver?: (this: unknown, key: string, value: unknown) => unknown) {
        return parse(
          text,
          reviver &&
            function (this: unknown, key: string, value: unknown) {
              return reviver.call(this, key, value);
            },
        );
      } as typeof JSON.parse;
      delete json.rawJSON;
      try {
        const m = await load(outputs, "types.ts");
        const account = m.AccountSchema.parse(m.parseJson(WIRE));
        expect(account.id).toBe(9007199254740993n);
        expect(account.ids).toEqual([1n, 9007199254740993n]);
        expect(account.ratio).toBe("0.1000000000000000000001");
        expect(m.parseJson('{"__proto__":1,"s":"a\\"b","n":[true,false,null]}')).toEqual(
          parse('{"__proto__":1,"s":"a\\"b","n":[true,false,null]}'),
        );
        expect(() => m.parseJson("{")).toThrow(SyntaxError);
        const text = m.stringifyJson(m.AccountSchema.encode(account));
        expect(text).toContain('"id":9007199254740993,');
        expect(text).toContain('"ratio":0.1000000000000000000001,');
      } finally {
        json.parse = parse;
        if (rawJSON) json.rawJSON = rawJSON;
      }
    });

    it("compareDecimal compares exactly", async () => {
      const m = await load(await generate("bigint"), "types.ts");
      expect(m.compareDecimal("9007199254740993", "9007199254740992")).toBe(1);
      expect(m.compareDecimal("-1.50", "-1.5")).toBe(0);
      expect(m.compareDecimal("1e3", "999.9999")).toBe(1);
      expect(m.compareDecimal("-2", "1")).toBe(-1);
      expect(m.compareDecimal("0.00", "-0")).toBe(0);
    });
  });
});
