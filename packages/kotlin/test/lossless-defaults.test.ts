import { describe, expect, it } from "vitest";
import { emitter, legacyEmitter } from "./tester.js";

const models = "models/com/acme/models";

const spec = `
  @service namespace S;
  enum Code { ok: 1, failed: 2 }
  union Level { "low", "high", string }
  model Shape { a: string; b: int32 }
  model Other { c: string; d: boolean }
  union Either { s: Shape, o: Other }
  model M { count: integer; code: Code; level: Level; name?: string; either: Either; }
`;

describe("lossless Kotlin features default to on (0.3.2)", () => {
  it("uses exact numbers, numeric enums, open enums, strict optionals and untagged unions by default", async () => {
    const { outputs } = await emitter().compile(spec);
    expect(outputs[`${models}/M.kt`]).toContain("val count: BigInteger");
    expect(outputs[`${models}/M.kt`]).toContain("OptionalValue<String>");
    expect(outputs[`${models}/Code.kt`]).toContain("enum class Code");
    expect(outputs[`${models}/Level.kt`]).toContain("value class Level");
    expect(outputs[`${models}/Either.kt`]).toContain("sealed interface Either");
  });

  it("restores the legacy output when every gate is false", async () => {
    const [{ outputs }] = await legacyEmitter().compileAndDiagnose(spec); // legacy untagged unions warn
    expect(outputs[`${models}/M.kt`]).toContain("val count: Long");
    expect(outputs[`${models}/M.kt`]).toContain("val name: String? = null");
    expect(outputs[`${models}/M.kt`]).not.toContain("OptionalValue");
    expect(outputs[`${models}/Code.kt`]).not.toContain("enum class Code");
    expect(outputs[`${models}/Level.kt`] ?? "").not.toContain("value class Level");
    expect(outputs[`${models}/Either.kt`] ?? "").not.toContain("sealed interface Either");
  });
});
