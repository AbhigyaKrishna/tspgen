import { expectDiagnostics } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { server } from "./tester.js";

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

const DIR = "server/com/acme/server";

describe("ktor server: uuid parameters", () => {
  it("uuid: java parses path, query and header UUIDs strictly (400 on malformed values)", async () => {
    const { outputs } = await server({}, { uuid: "java" }).compile(spec);
    const routes = outputs[`${DIR}/MembersRoutes.kt`];
    const parse =
      'UUID.fromString(it).also { uuid -> require(uuid.toString().equals(it, ignoreCase = true)) { "Invalid UUID: $it" } }';
    expect(routes).toContain("import java.util.UUID\n");
    expect(routes).toContain(`val id = call.pathParam("id").convertParam("id") { ${parse} }`);
    expect(routes).toContain(`?.map { it.convertParam("ids") { ${parse} } }`);
    expect(routes).toContain(`call.headerParam("x-request-id")?.convertParam("x-request-id") { ${parse} }`);
    expect(outputs[`${DIR}/MembersService.kt`]).toContain("suspend fun read(id: UUID, requestId: UUID?): Member");
  });

  it("uuid: java resources register the generated serializer file-wide", async () => {
    const { outputs } = await server({ "routing-style": "resources" }, { uuid: "java" }).compile(spec);
    const routes = outputs[`${DIR}/MembersRoutes.kt`];
    expect(routes).toContain("@file:UseSerializers(UUIDSerializer::class)\n");
    expect(routes).toContain("class ReadResource(val id: UUID)");
  });

  it("uuid: kotlin parses with Uuid.parse and opts in", async () => {
    const { outputs } = await server({}, { uuid: "kotlin" }).compile(spec);
    const routes = outputs[`${DIR}/MembersRoutes.kt`];
    expect(routes).toContain("@file:OptIn(kotlin.uuid.ExperimentalUuidApi::class)\npackage com.acme.server\n");
    expect(routes).toContain('val id = call.pathParam("id").convertParam("id") { Uuid.parse(it) }');
  });
});

describe("ktor server: features.opentelemetry", () => {
  it("is off by default", async () => {
    const { outputs } = await server().compile(spec);
    expect(outputs[`${DIR}/DirModule.kt`]).not.toContain("Telemetry");
  });

  it("installs KtorServerTelemetry first in the module", async () => {
    const { outputs } = await server({ features: { opentelemetry: true } }).compile(spec);
    const module = outputs[`${DIR}/DirModule.kt`];
    expect(module).toContain("import io.opentelemetry.instrumentation.ktor.v3_0.KtorServerTelemetry\n");
    expect(module).toContain(
      "fun Application.dirModule(membersService: MembersService, openTelemetry: OpenTelemetry = GlobalOpenTelemetry.get()) {\n" +
        "    install(KtorServerTelemetry) {\n" +
        "        setOpenTelemetry(openTelemetry)\n" +
        "    }\n" +
        "    install(ContentNegotiation) {\n",
    );
  });

  it("warns when there is no module to install it in", async () => {
    const [, diagnostics] = await server({ features: { opentelemetry: true, module: false } }).compileAndDiagnose(spec);
    expectDiagnostics(diagnostics, { code: "@abhigyakrishna/tspgen-core/unsupported-feature", severity: "warning" });
  });
});
