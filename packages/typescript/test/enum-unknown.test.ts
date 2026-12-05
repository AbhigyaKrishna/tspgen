import { Schema } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { emitter } from "./tester.js";
import { cleanup, load, tsc } from "./tsc.js";

afterAll(cleanup);

const spec = `
  using TspGen;
  @service namespace S;
  enum Kind { small, large }
  enum Code { ok: 1, failed: 2 }
  union Mode { "fast", "slow" }
  @meta("typescript", #{ features: #{ \`enum-unknown\`: false } }) enum Closed { a, b }
  model M { kind: Kind; code: Code; mode: Mode; closed: Closed }
`;

describe("features.enum-unknown", () => {
  it("keeps enums closed by default", async () => {
    const { outputs } = await emitter({ layout: "single-file", features: { zod: true } }).compile(spec);
    expect(outputs["types.ts"]).toContain('export type Kind = "small" | "large";');
  });

  it("opens enums and literal unions to unknown values", async () => {
    const { outputs } = await emitter({
      layout: "single-file",
      features: { zod: true, effect: true, "enum-unknown": true },
    }).compile(spec);
    const types = outputs["types.ts"];
    expect(types).toContain('export type Kind = "small" | "large" | (string & {});');
    expect(types).toContain("export type Code = 1 | 2 | (number & {});");
    expect(types).toContain('export type Mode = "fast" | "slow" | (string & {});');
    expect(types).toContain('export type Closed = "a" | "b";');
    expect(tsc(outputs, { exactOptionalPropertyTypes: true })).toBe("");
    const { MSchema, MEffectSchema } = await load(outputs, "types.ts");
    const value = { kind: "medium", code: 7, mode: "turbo", closed: "a" };
    expect(MSchema.parse(value)).toEqual(value);
    expect(Schema.decodeUnknownSync(MEffectSchema)(value)).toEqual(value);
    expect(MSchema.safeParse({ ...value, kind: 3 }).success).toBe(false);
    expect(MSchema.safeParse({ ...value, closed: "z" }).success).toBe(false);
  });
});
