import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { SseTester, server, TARGET } from "./tester.js";

const DIR = "server/com/acme/server";

const VersionedTester = createTester(resolvePath(import.meta.dirname, ".."), {
  libraries: ["@typespec/http", "@typespec/versioning", "@abhigyakrishna/tspgen-core", "@abhigyakrishna/tspgen-kotlin"],
})
  .importLibraries()
  .using("Http", "Versioning", "TspGen");

describe("Ktor server audit regression tests", () => {
  it("sanitizes multipart response part contentType against CRLF/NUL injection (Sec 3.3)", async () => {
    const { outputs } = await server().compile(`
      @service namespace S;
      model Resp { file: HttpPart<File> }
      @get @route("/dl") op dl(): { @header contentType: "multipart/form-data"; @multipartBody body: Resp };
    `);
    const support = outputs[`${DIR}/ServerSupport.kt`];
    expect(support).toContain("ContentType.parse(part.contentType.also {");
    expect(support).toContain("ch == '\\r' || ch == '\\n' || ch == '\\u0000'");
  });

  it("bounds receiveJsonLines readLine and checks Content-Type before receiveText in receiveJson (Sec 3.4)", async () => {
    const { outputs } = await SseTester.import("@typespec/http/streams").emit("@abhigyakrishna/tspgen-kotlin", {
      package: "com.acme",
      targets: [{ [TARGET]: { "max-upload-size": 102400 } }],
    }).compile(`
      @service namespace S;
      model Pet { name: string }
      @encode(string) scalar BigId extends int64;
      @post @route("/ingest") op ingest(...TypeSpec.Http.Streams.JsonlStream<Pet>): void;
      @post @route("/ids") op ids(@body ids: BigId[]): void;
    `);
    const support = outputs[`${DIR}/ServerSupport.kt`];
    expect(support).toContain("maxLineLength: Int = 102400");
    expect(support).toContain("channel.readBoundedLine(maxLineLength)");
    expect(support).toContain(
      "} catch (cause: JsonLineTooLongException) {\n            throw PayloadTooLargeException(maxLineLength.toLong())",
    );
    // receiveJson checks Content-Type before calling receiveText()
    const receiveJson = support.slice(support.indexOf("internal suspend fun <T> ApplicationCall.receiveJson"));
    expect(receiveJson.indexOf("val type = request.contentType()")).toBeLessThan(
      receiveJson.indexOf("val text = receiveText()"),
    );
  });

  it("escapes */ and /* in api-version comment and validates api-version on WebSocket handshakes (Sec 3.6, Bug 3.9g)", async () => {
    const { outputs } = await VersionedTester.emit("@abhigyakrishna/tspgen-kotlin", {
      package: "com.acme",
      targets: [{ [TARGET]: { "api-version": { in: "header", name: "x-ver/*test*/" } } }],
    }).compile(`
      @service @versioned(Versions) namespace S;
      enum Versions { v1: "1" }
      @meta("kotlin:ktor-server", #{ webSocket: true })
      @get @route("/ws") op ws(): void;
      @meta("kotlin:ktor-server", #{ webSocket: true })
      @get @route("/ws/{room}") op wsRoom(@path room: string): void;
    `);
    const apiVer = outputs[`${DIR}/SApiVersion.kt`];
    expect(apiVer).toContain("x-ver/ *test* /");
    const routes = outputs[`${DIR}/SRoutes.kt`];
    expect(routes).toContain("install(WebSocketHandshakeValidation)");
    expect(routes).toContain("call.requireSApiVersion()");
  });

  it("scopes installAuthCombinations per service/route-set, evaluates lazily, and preserves delegate challenges (Bug 3.5, Perf 3.4)", async () => {
    const { outputs } = await server().compile(`
      @service namespace ServiceA {
        model KeyA is ApiKeyAuth<ApiKeyLocation.header, "X-A">;
        @get @route("/a") @useAuth([BearerAuth, KeyA] | BasicAuth) op a(): void;
      }
      @service namespace ServiceB {
        model KeyB is ApiKeyAuth<ApiKeyLocation.header, "X-B">;
        @get @route("/b") @useAuth([BearerAuth, KeyB] | BasicAuth) op b(): void;
      }
    `);
    const routesA = outputs[`${DIR}/ServiceARoutes.kt`];
    const routesB = outputs[`${DIR}/ServiceBRoutes.kt`];
    expect(routesA).toContain('installAuthCombinations(setOf("tspgen:ServiceA.a"))');
    expect(routesA).not.toContain("ServiceB.b");
    expect(routesB).toContain('installAuthCombinations(setOf("tspgen:ServiceB.b"))');
    expect(routesB).not.toContain("ServiceA.a");

    const authSupport = outputs[`${DIR}/AuthenticationSupport.kt`];
    expect(authSupport).toContain("if (names != null && name !in names) continue");
    expect(authSupport).toContain("suspend fun evaluate(providerName: String?): AuthenticationContext?");
    expect(authSupport).not.toContain("challenge.register");
    expect(authSupport).toContain(
      "for ((providerName, _) in failed) delegates.getValue(providerName).onAuthenticate(context)",
    );
  });

  it("installs modelSerializersModule in paramJson and uses paramJson.serializersModule.serializer<T>() (Bug 3.8)", async () => {
    const { outputs } = await server().compile(`
      @service namespace S;
      @get @route("/q") op query(@query m?: Record<utcDateTime>): void;
    `);
    const support = outputs[`${DIR}/ServerSupport.kt`];
    expect(support).toContain("import com.acme.models.modelSerializersModule\n");
    expect(support).toContain("import kotlinx.serialization.serializer\n");
    expect(support).toContain(
      "internal val paramJson: Json = Json {\n    isLenient = true\n    serializersModule = modelSerializersModule\n}",
    );
    expect(support).toContain("val serializer = paramJson.serializersModule.serializer<T>()");
    expect(support).toContain("paramJson.encodeToJsonElement(paramJson.serializersModule.serializer<T>(), value)");
  });

  it("routes non-exploded query lists via DSL in resources style and skips unused @Resource classes (Bug 3.9d)", async () => {
    const { outputs } = await server({ "routing-style": "resources" }).compile(`
      @service namespace S;
      @route("/items") interface Items {
        @get @route("/csv") csv(@query tags: string[]): void;
        @get @route("/simple") simple(@query q?: string): void;
      }
    `);
    const routes = outputs[`${DIR}/ItemsRoutes.kt`];
    expect(routes).not.toContain("class CsvResource");
    expect(routes).toContain("class SimpleResource");
    expect(routes).toContain('get("/items/csv")');
    expect(routes).toContain('call.queryParam("tags")?.split(",")');
    expect(routes).toContain("get<ItemsResources.SimpleResource>");
  });

  it("rejects empty tailcard {+path} when required (Bug 3.9e)", async () => {
    const { outputs } = await server().compile(`
      @service namespace S;
      @get @route("/files/{+path}") op getFile(@path path: string): void;
    `);
    const routes = outputs[`${DIR}/SRoutes.kt`];
    expect(routes).toContain(
      '(call.parameters.getAll("path")?.joinToString("/")?.takeIf { it.isNotEmpty() }).required("path")',
    );
  });

  it("validates file.contentTypes in receiveFile and supports optional file bodies (Bug 3.9f)", async () => {
    const { outputs } = await server().compile(`
      @service namespace S;
      @put @route("/png") op uploadPng(@bodyRoot file: File<"image/png">): void;
      @put @route("/opt") op uploadOpt(@bodyRoot file?: File<"image/png">): void;
    `);
    const routes = outputs[`${DIR}/SRoutes.kt`];
    expect(routes).toContain('call.receiveFile(52428800L, setOf("image/png"))');
    expect(routes).toContain('call.receiveFileOrNull(52428800L, setOf("image/png"))');
    const support = outputs[`${DIR}/ServerSupport.kt`];
    expect(support).toContain(
      "internal suspend fun ApplicationCall.receiveFile(limit: Long, allowedContentTypes: Set<String>): HttpFile",
    );
    expect(support).toContain(
      "internal suspend fun ApplicationCall.receiveFileOrNull(limit: Long, allowedContentTypes: Set<String> = emptySet()): HttpFile?",
    );
    expect(support).toContain("throw UnsupportedMediaTypeException(contentType)");
  });

  it("qualifies Flow in withSseResume when a model is named Flow (Bug 3.9g)", async () => {
    const { outputs } = await SseTester.emit("@abhigyakrishna/tspgen-kotlin", {
      package: "com.acme",
      targets: [{ [TARGET]: { features: { "sse-resume": true } } }],
    }).compile(`
      @service namespace S;
      model Flow { rate: int32 }
      @events union Readings { flow: Flow }
      @get @route("/r") op readings(): SSEStream<Readings>;
    `);
    const service = outputs[`${DIR}/SService.kt`];
    expect(service).toContain("kotlinx.coroutines.flow.Flow<SseEnvelope<Readings>>");
    expect(service).not.toContain("import kotlinx.coroutines.flow.Flow\n");
  });
});
