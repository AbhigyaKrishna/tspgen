import { Schema } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { emitter } from "./tester.js";
import { cleanup, load, tsc } from "./tsc.js";

afterAll(cleanup);

const both = { zod: true, effect: true };

describe("tuples", () => {
  const spec = `
    @service namespace S;
    model Point { coords: [float64, float64]; label: [string, int32 | null]; }
  `;

  it("emits tuple types with zod and Effect schemas", async () => {
    const { outputs } = await emitter({ layout: "single-file", features: both }).compile(spec);
    const types = outputs["types.ts"];
    expect(types).toContain("export type PointCoords = [number, number];");
    expect(types).toContain("export type PointLabel = [string, number | null];");
    expect(types).toContain("z.tuple([z.number(), z.number()])");
    expect(tsc(outputs, { exactOptionalPropertyTypes: true })).toBe("");
    const { PointSchema, PointEffectSchema } = await load(outputs, "types.ts");
    const value = { coords: [1.5, 2], label: ["a", null] };
    expect(PointSchema.parse(value)).toEqual(value);
    expect(PointSchema.safeParse({ ...value, coords: [1] }).success).toBe(false);
    expect(Schema.decodeUnknownSync(PointEffectSchema)(value)).toEqual(value);
    expect(() => Schema.decodeUnknownSync(PointEffectSchema)({ ...value, coords: [1, "x"] })).toThrow();
  });
});

describe("additional properties", () => {
  const spec = `
    @service namespace S;
    model Labels { name: string; count?: int32; ...Record<string>; }
    model Bag { id: string; ...Record<unknown>; }
    model Derived extends Labels { extra: string; }
  `;

  it("adds an index signature and validates the extra keys", async () => {
    const { outputs } = await emitter({ layout: "single-file", features: both }).compile(spec);
    const types = outputs["types.ts"];
    expect(types).toContain("[key: string]: string | number | undefined;");
    expect(types).toContain("[key: string]: unknown;");
    expect(types).toContain(".catchall(z.string())");
    expect(tsc(outputs, { exactOptionalPropertyTypes: true })).toBe("");
    expect(tsc(outputs)).toBe("");
    const { LabelsSchema, LabelsEffectSchema, DerivedSchema } = await load(outputs, "types.ts");
    const value = { name: "n", count: 1, color: "red" };
    expect(LabelsSchema.parse(value)).toEqual(value);
    expect(LabelsSchema.safeParse({ ...value, color: 3 }).success).toBe(false);
    expect(DerivedSchema.parse({ ...value, extra: "x" })).toEqual({ ...value, extra: "x" });
    expect(Schema.decodeUnknownSync(LabelsEffectSchema)(value)).toEqual(value);
    expect(() => Schema.decodeUnknownSync(LabelsEffectSchema)({ ...value, color: 3 })).toThrow();
  });
});

describe("wire encodings", () => {
  const spec = `
    @service namespace S;
    model Event {
      @encode(DateTimeKnownEncoding.rfc7231) httpDate: utcDateTime;
      @encode(DateTimeKnownEncoding.unixTimestamp, int64) epoch: utcDateTime;
      @encode(DurationKnownEncoding.seconds, int32) ttl: duration;
      @encode(DurationKnownEncoding.seconds, float64) delay: duration;
      @encode(BytesKnownEncoding.base64url) token: bytes;
      @encode(string) flag: boolean;
      @encode(string) ratio: float64;
      @encode(ArrayEncoding.pipeDelimited) tags: string[];
    }
  `;

  it("types each wire form", async () => {
    const { outputs } = await emitter({ layout: "single-file", features: both }).compile(spec);
    const types = outputs["types.ts"];
    expect(types).toContain(`export interface Event {
  httpDate: string;
  epoch: number;
  ttl: number;
  delay: number;
  token: string;
  flag: string;
  ratio: string;
  tags: string;
}`);
    expect(tsc(outputs)).toBe("");
    const { EventSchema, EventEffectSchema } = await load(outputs, "types.ts");
    const value = {
      httpDate: "Sun, 06 Nov 1994 08:49:37 GMT",
      epoch: 784111777,
      ttl: 30,
      delay: 1.5,
      token: "a-_b",
      flag: "true",
      ratio: "0.5",
      tags: "a|b",
    };
    expect(EventSchema.parse(value)).toEqual(value);
    expect(EventSchema.safeParse({ ...value, ttl: 1.5 }).success).toBe(false);
    expect(EventSchema.safeParse({ ...value, flag: "yes" }).success).toBe(false);
    expect(EventSchema.safeParse({ ...value, token: "a+b" }).success).toBe(false);
    expect(Schema.decodeUnknownSync(EventEffectSchema)(value)).toEqual(value);
  });

  it("decodes and encodes dates per wire form with date-type: date", async () => {
    const { outputs } = await emitter({ layout: "single-file", "date-type": "date", features: both }).compile(`
      @service namespace S;
      model Stamp {
        iso: utcDateTime;
        @encode(DateTimeKnownEncoding.rfc7231) http: utcDateTime;
        @encode(DateTimeKnownEncoding.unixTimestamp, int64) epoch: utcDateTime;
      }
    `);
    expect(tsc(outputs)).toBe("");
    const { StampSchema, StampEffectSchema } = await load(outputs, "types.ts");
    const { z } = await import("zod");
    const wire = { iso: "1994-11-06T08:49:37.000Z", http: "Sun, 06 Nov 1994 08:49:37 GMT", epoch: 784111777 };
    const decoded = StampSchema.parse(wire);
    expect(decoded.http.getTime()).toBe(Date.UTC(1994, 10, 6, 8, 49, 37));
    expect(decoded.epoch.getTime()).toBe(Date.UTC(1994, 10, 6, 8, 49, 37));
    expect(z.encode(StampSchema, decoded)).toEqual(wire);
    const effect = Schema.decodeUnknownSync(StampEffectSchema)(wire);
    expect(Schema.encodeSync(StampEffectSchema)(effect)).toEqual(wire);
  });
});

describe("defaults", () => {
  const spec = `
    @service namespace S;
    enum Mode { fast, slow }
    model Options { retries?: int32 = 3; mode?: Mode = Mode.slow; tags?: string[] = #["a"]; name?: string; }
  `;

  it("documents defaults but leaves them out of the schemas by default", async () => {
    const { outputs } = await emitter({ layout: "single-file", features: { zod: true } }).compile(spec);
    expect(outputs["types.ts"]).toContain("@default 3");
    const { OptionsSchema } = await load(outputs, "types.ts");
    expect(OptionsSchema.parse({})).toEqual({});
  });

  it("fills missing keys with features.defaults", async () => {
    const { outputs } = await emitter({ layout: "single-file", features: { ...both, defaults: true } }).compile(spec);
    expect(outputs["types.ts"]).toContain("retries: z.number().int().default(() => (3 as const)),");
    expect(tsc(outputs, { exactOptionalPropertyTypes: true })).toBe("");
    const { OptionsSchema, OptionsEffectSchema } = await load(outputs, "types.ts");
    const filled = { retries: 3, mode: "slow", tags: ["a"] };
    expect(OptionsSchema.parse({})).toEqual(filled);
    expect(OptionsSchema.parse({ retries: 1 })).toEqual({ ...filled, retries: 1 });
    expect(Schema.decodeUnknownSync(OptionsEffectSchema)({})).toEqual(filled);
  });
});

describe("constraints", () => {
  it("checks exclusive bounds and constrained scalar array items", async () => {
    const { outputs } = await emitter({ layout: "single-file", features: both }).compile(`
      @service namespace S;
      @minLength(2) scalar Slug extends string;
      model M { @minValueExclusive(0) @maxValueExclusive(1) ratio: float64; slugs: Slug[]; }
    `);
    expect(tsc(outputs)).toBe("");
    const { MSchema, MEffectSchema } = await load(outputs, "types.ts");
    expect(MSchema.safeParse({ ratio: 0.5, slugs: ["ab"] }).success).toBe(true);
    expect(MSchema.safeParse({ ratio: 0, slugs: ["ab"] }).success).toBe(false);
    expect(MSchema.safeParse({ ratio: 1, slugs: ["ab"] }).success).toBe(false);
    expect(MSchema.safeParse({ ratio: 0.5, slugs: ["a"] }).success).toBe(false);
    expect(() => Schema.decodeUnknownSync(MEffectSchema)({ ratio: 0, slugs: ["ab"] })).toThrow();
    expect(() => Schema.decodeUnknownSync(MEffectSchema)({ ratio: 0.5, slugs: ["a"] })).toThrow();
  });
});
