import { describe, expect, it } from "vitest";
import { emitter, legacyEmitter } from "./tester.js";

const DIR = "models/com/acme/models";

describe("Kotlin audit regression tests", () => {
  it("escapes nested /* and */ in KDoc comments (Sec 3.6)", async () => {
    const { outputs } = await emitter().compile(`
      @service namespace S;
      @doc("Accepts image/* and */foo media types.")
      model Media {
        @doc("Pattern: /* nested */")
        mime: string;
      }
    `);
    const media = outputs[`${DIR}/Media.kt`];
    expect(media).toContain("image/ *");
    expect(media).toContain("* /foo");
    expect(media).toContain("/ * nested * /");
    // Inside KDoc body lines, neither raw /* nor raw */ may appear.
    const docLines = media.split("\n").filter((l) => l.trimStart().startsWith("* "));
    for (const line of docLines) {
      expect(line).not.toContain("/*");
      expect(line).not.toContain("*/");
    }
  });

  it("treats decimal/decimal128 as JSON numbers in untagged unions when precise-numbers is on (Bug 3.1)", async () => {
    const { outputs } = await emitter().compile(`
      @service namespace S;
      model A { x: string }
      union U { d: decimal, d128: decimal128, a: A }
      model Holder { u: U }
    `);
    const u = outputs[`${DIR}/U.kt`];
    expect(u).toContain("if (element is JsonPrimitive && !element.isString && element.doubleOrNull != null) try {");
    expect(u).not.toContain("if (element is JsonPrimitive && element.isString) try {");

    const legacyUntagged = await legacyEmitter({ features: { "untagged-unions": true } }).compile(`
      @service namespace S;
      model A { x: string }
      union U { d: decimal, a: A }
      model Holder { u: U }
    `);
    expect(legacyUntagged.outputs[`${DIR}/U.kt`]).toContain("if (element is JsonPrimitive && element.isString) try {");
  });

  it("wraps java.time, BigDecimal, and ULong deserializers in try/catch throwing SerializationException (Bug 3.2)", async () => {
    const { outputs } = await legacyEmitter().compile(`
      @service namespace S;
      model M {
        at: utcDateTime;
        amount: decimal;
        @encode(string) count: uint64;
      }
    `);
    const serializers = outputs[`${DIR}/ModelSerializers.kt`];
    expect(serializers).toContain("import java.time.DateTimeException\n");
    expect(serializers).toContain("import kotlinx.serialization.SerializationException\n");
    expect(serializers).toContain(
      'catch (cause: DateTimeException) {\n        throw SerializationException("Invalid Instant", cause)',
    );
    expect(serializers).toContain(
      'catch (cause: IllegalArgumentException) {\n        throw SerializationException("Invalid BigDecimal", cause)',
    );
    expect(serializers).toContain(
      'catch (cause: NumberFormatException) {\n        throw SerializationException("Invalid ULong", cause)',
    );
  });

  it("avoids invalid TSerializer.nullable on unconstrained generic json-class models and hoists knownKeys (Bug 3.7, Perf 3.2)", async () => {
    const { outputs } = await emitter({ features: { generics: true } }).compile(`
      @service namespace S;
      model Page<T> {
        item?: T;
        nullableItem: T | null;
        items: (T | null)[];
        ...Record<string>;
      }
      model Holder { p: Page<string> }
    `);
    const page = outputs[`${DIR}/Page.kt`];
    expect(page).not.toContain("TSerializer.nullable");
    expect(page).toContain("nullableSerializer(TSerializer)");
    expect(page).toContain('@Suppress("UNCHECKED_CAST")');
    expect(page).toContain("private fun <V> nullableSerializer(delegate: KSerializer<V>): KSerializer<V?>");
    expect(page).toContain('private val knownKeys = setOf<String>("item", "nullableItem", "items")');
    expect(page).toContain("fields.filterKeys { it !in knownKeys }");
    expect(page).not.toContain("fields.filterKeys { it !in setOf");
  });

  it("propagates @file:UseSerializers for OptionalValue and List of java.time typealiases (Bug 3.9c)", async () => {
    const { outputs } = await emitter({ "date-time": "java.time", "scalar-style": "typealias" }).compile(`
      @service namespace S;
      scalar When extends utcDateTime;
      model M {
        opt?: When;
        optList?: When[];
      }
    `);
    const m = outputs[`${DIR}/M.kt`];
    expect(m).toContain("@file:UseSerializers(InstantSerializer::class)");
    expect(m).toContain("import kotlinx.serialization.UseSerializers\n");
    expect(outputs[`${DIR}/ModelSerializers.kt`]).toContain("object InstantSerializer");
  });

  it("deduplicates colliding enum and open-enum constant names (Bug 3.9g)", async () => {
    const { outputs } = await emitter().compile(`
      @service namespace S;
      enum Kind {
        \`foo-bar\`,
        foo_bar,
      }
      union Status {
        "in-progress",
        "in_progress",
        string,
      }
      union Choice {
        "a-b",
        "a_b",
      }
      model M { k: Kind; s: Status; c: Choice }
    `);
    const kind = outputs[`${DIR}/Kind.kt`];
    expect(kind).toContain("FOO_BAR,");
    expect(kind).toContain("FOO_BAR_2,");
    const status = outputs[`${DIR}/Status.kt`];
    expect(status).toContain('val IN_PROGRESS = Status("in-progress")');
    expect(status).toContain('val IN_PROGRESS_2 = Status("in_progress")');
    const choice = outputs[`${DIR}/Choice.kt`];
    expect(choice).toContain("A_B,");
    expect(choice).toContain("A_B_2,");
  });

  it("hoists Regex in DecimalTextSerializer, RFC_7231_FORMATTER in EncodingSerializers, and literals in untagged unions (Perf 3.1, 3.3, 3.5)", async () => {
    const { outputs } = await emitter({ decimal: "string", "date-time": "java.time" }).compile(`
      @service namespace S;
      model M {
        d: decimal;
        @encode(DateTimeKnownEncoding.rfc7231) when: utcDateTime;
      }
      union U {
        ok: "ok",
        n: int32,
      }
      model Holder { m: M; u: U }
    `);
    const numSerializers = outputs[`${DIR}/NumberSerializers.kt`];
    expect(numSerializers).toContain("private val decimalPattern = Regex(");
    expect(numSerializers).toContain("if (!decimalPattern.matches(value))");

    const encSerializers = outputs[`${DIR}/EncodingSerializers.kt`];
    expect(encSerializers).toContain("private val RFC_7231_FORMATTER: java.time.format.DateTimeFormatter");
    expect(encSerializers).toContain("RFC_7231_FORMATTER.format(value)");

    const u = outputs[`${DIR}/U.kt`];
    expect(u).toContain('private val literalOk = Json.parseToJsonElement("\\"ok\\"")');
    expect(u).toContain("if (element == literalOk)");
    expect(u).toContain("if (element != literalOk)");
  });

  it("uses toPlainString() for BigDecimalAsStringSerializer (Bug 3.9b)", async () => {
    const { outputs } = await emitter().compile(`
      @service namespace S;
      model M { @encode(string) amount: decimal }
    `);
    const numSerializers = outputs[`${DIR}/NumberSerializers.kt`];
    expect(numSerializers).toContain("JsonPrimitive(value.toPlainString())");
  });
});
