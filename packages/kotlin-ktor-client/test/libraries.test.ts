import { describe, expect, it } from "vitest";
import { client } from "./tester.js";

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

const DIR = "client/com/acme/client";

describe("ktor client: uuid parameters", () => {
  it("uuid: java writes path, query and header UUIDs as their text", async () => {
    const { outputs } = await client({}, { uuid: "java" }).compile(spec);
    const members = outputs[`${DIR}/MembersClient.kt`];
    expect(members).toContain("import java.util.UUID\n");
    expect(members).toContain("suspend fun read(id: UUID, requestId: UUID? = null): Member {");
    expect(members).toContain('listOf("members", id.toString())');
    expect(members).toContain('ids?.forEach { parameters.append("ids", it.toString()) }');
    expect(members).toContain('requestId?.let { header("x-request-id", it.toString()) }');
    expect(outputs[`${DIR}/DirApiClient.kt`]).toContain("serializersModule = modelSerializersModule");
  });

  it("uuid: kotlin opts the client files using Uuid in", async () => {
    const { outputs } = await client({}, { uuid: "kotlin" }).compile(spec);
    const members = outputs[`${DIR}/MembersClient.kt`];
    expect(members).toContain("@file:OptIn(kotlin.uuid.ExperimentalUuidApi::class)\npackage com.acme.client\n");
    expect(members).toContain("suspend fun list(ids: List<Uuid>? = null): List<Member> {");
    expect(outputs[`${DIR}/DirApiClient.kt`]).not.toContain("ExperimentalUuidApi");
  });
});

describe("ktor client: features.opentelemetry", () => {
  it("is off by default", async () => {
    const { outputs } = await client().compile(spec);
    expect(outputs[`${DIR}/DirApiClient.kt`]).not.toContain("Telemetry");
  });

  it("installs KtorClientTelemetry in the defaults function", async () => {
    const { outputs } = await client({ features: { opentelemetry: true } }).compile(spec);
    const api = outputs[`${DIR}/DirApiClient.kt`];
    expect(api).toContain(
      "import io.opentelemetry.api.GlobalOpenTelemetry\nimport io.opentelemetry.api.OpenTelemetry\nimport io.opentelemetry.instrumentation.ktor.v3_0.KtorClientTelemetry\n",
    );
    expect(api).toContain(
      "fun HttpClientConfig<*>.dirDefaults(format: Json = DirJson, openTelemetry: OpenTelemetry = GlobalOpenTelemetry.get()) {\n" +
        "    install(KtorClientTelemetry) {\n" +
        "        setOpenTelemetry(openTelemetry)\n" +
        "    }\n" +
        "    install(ContentNegotiation) {\n",
    );
    // The client classes take any HttpClient: one not configured with dirDefaults is not instrumented.
    expect(api).toContain("class DirApiClient(http: HttpClient, baseUrl: String) {");
  });
});
