import { describe, expect, it } from "vitest";
import { emitter } from "./tester.js";

const spec = `
  @service namespace Dir;
  @format("uuid") scalar uuid extends string;
  model Member {
    id: uuid;
    manager?: uuid | null;
    reports: uuid[];
    byName: Record<uuid>;
    team: uuid = "6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70";
  }
  @route("/members") interface Members {
    @get read(@path id: uuid, @header("x-request-id") requestId?: uuid): Member;
    @get list(@query(#{ explode: true }) ids?: uuid[]): Member[];
  }
`;

const MODELS = "models/com/acme/models";

describe("kotlin: uuid", () => {
  it('keeps @format("uuid") scalars as String by default', async () => {
    const { outputs } = await emitter().compile(spec);
    expect(outputs[`${MODELS}/Member.kt`]).toContain("    val id: String,\n");
    expect(outputs[`${MODELS}/Member.kt`]).not.toContain("UUID");
    expect(outputs[`${MODELS}/ModelSerializers.kt`]).toBeUndefined();
  });

  it("uuid: java maps them to java.util.UUID with a generated strict serializer", async () => {
    const { outputs } = await emitter({ uuid: "java" }).compile(spec);
    const member = outputs[`${MODELS}/Member.kt`];
    expect(member).toContain("@file:UseSerializers(UUIDSerializer::class)\n");
    expect(member).toContain("import java.util.UUID\n");
    expect(member).toContain("    val id: UUID,\n");
    expect(member).toContain("    val manager: OptionalValue<UUID?> = OptionalValue.Absent,\n");
    expect(member).toContain("    val reports: List<UUID>,\n");
    expect(member).toContain("    val byName: Map<String, UUID>,\n");
    expect(member).toContain(
      '    val team: UUID = java.util.UUID.fromString("6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70"),\n',
    );
    const serializers = outputs[`${MODELS}/ModelSerializers.kt`];
    expect(serializers).toContain("object UUIDSerializer : KSerializer<UUID> {");
    expect(serializers).toContain("if (!uuid.toString().equals(text, ignoreCase = true)) throw SerializationException");
    expect(serializers).toContain("    contextual(UUID::class, UUIDSerializer)\n");
    expect(serializers).toContain("import kotlinx.serialization.SerializationException\n");
  });

  it("uuid: kotlin maps them to kotlin.uuid.Uuid and opts the files using it in to ExperimentalUuidApi", async () => {
    const { outputs } = await emitter({ uuid: "kotlin" }).compile(spec);
    const member = outputs[`${MODELS}/Member.kt`];
    expect(member).toContain("@file:OptIn(kotlin.uuid.ExperimentalUuidApi::class)\npackage com.acme.models\n");
    expect(member).toContain("import kotlin.uuid.Uuid\n");
    expect(member).toContain("    val id: Uuid,\n");
    expect(member).toContain('    val team: Uuid = kotlin.uuid.Uuid.parse("6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70"),\n');
    expect(member).not.toContain("UseSerializers");
    expect(outputs[`${MODELS}/ModelSerializers.kt`]).toBeUndefined();
    expect(outputs[`${MODELS}/OptionalValue.kt`]).not.toContain("ExperimentalUuidApi");
  });

  it("leaves @Kotlin.type mappings to java.util.UUID alone", async () => {
    const { outputs } = await emitter({ uuid: "java" }).compile(`
      @service namespace Dir;
      @Kotlin.type("java.util.UUID") scalar ref extends string;
      model Item { id: ref }
    `);
    expect(outputs[`${MODELS}/Item.kt`]).not.toContain("UseSerializers");
    expect(outputs[`${MODELS}/ModelSerializers.kt`]).toBeUndefined();
  });

  it("qualifies the class a same-named value class wraps", async () => {
    const { outputs } = await emitter({ uuid: "kotlin", "scalar-style": "value-class" }).compile(spec);
    expect(outputs[`${MODELS}/Uuid.kt`]).toContain("value class Uuid(val value: kotlin.uuid.Uuid)");
    expect(outputs[`${MODELS}/Member.kt`]).toContain(
      '    val team: Uuid = Uuid(kotlin.uuid.Uuid.parse("6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70")),\n',
    );
  });

  it("uuid: java typealiases need the generated serializer", async () => {
    const { outputs } = await emitter({ uuid: "java", "scalar-style": "typealias" }).compile(spec);
    expect(outputs[`${MODELS}/Uuid.kt`]).toContain("typealias Uuid = UUID");
    expect(outputs[`${MODELS}/Member.kt`]).toContain("@file:UseSerializers(UUIDSerializer::class)\n");
  });
});
