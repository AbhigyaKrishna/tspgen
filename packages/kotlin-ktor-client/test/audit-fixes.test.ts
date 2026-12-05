import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { SseTester, client, sseClient, TARGET } from "./tester.js";

const DIR = "client/com/acme/client";

const VersionedTester = createTester(resolvePath(import.meta.dirname, ".."), {
  libraries: ["@typespec/http", "@typespec/versioning", "@abhigyakrishna/tspgen-core", "@abhigyakrishna/tspgen-kotlin"],
})
  .importLibraries()
  .using("Http", "Versioning");

describe("Ktor client audit regression tests", () => {
  it("guards nextLink credential and header forwarding with isSameOrigin (Sec 3.1)", async () => {
    const { outputs } = await client().compile(`
      @service @useAuth(BearerAuth) namespace S;
      model Pet { id: int64 }
      model Page { @pageItems items: Pet[]; @nextLink next?: url }
      @list @get @route("/pets") op list(@header("x-tenant") tenant?: string): Page;
    `);
    const code = outputs[`${DIR}/SClient.kt`];
    expect(code).toContain("val targetUrl = resolvePageLink(this@SClient.baseUrl, link)");
    expect(code).toContain("val sameOrigin = isSameOrigin(this@SClient.baseUrl, targetUrl)");
    expect(code).toContain("if (sameOrigin) {");
    expect(code).toContain("applyAuth(credentials)");
    expect(code).toContain("if (sameOrigin) credentials.checkRetry(response)");

    const support = outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain("internal fun isSameOrigin(baseUrl: String, targetUrl: String): Boolean");
    expect(support).toContain("base.protocol.name.equals(target.protocol.name, ignoreCase = true)");
    expect(support).toContain("base.host.equals(target.host, ignoreCase = true)");
    expect(support).toContain("base.port == target.port");
  });

  it("validates file.contentType in multipart fileHeaders (Sec 3.3)", async () => {
    const { outputs } = await client().compile(`
      @service namespace S;
      model Upload { avatar: HttpPart<File> }
      @post @route("/up") op up(@header contentType: "multipart/form-data", @multipartBody body: Upload): void;
    `);
    const support = outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain("require(rawContentType.none { it == '\\r' || it == '\\n' || it == '\\u0000' })");
    expect(support).toContain("ContentType.parse(rawContentType).toString()");
  });

  it("bounds readJsonLines with maxLineLength (Sec 3.4)", async () => {
    const { outputs } = await SseTester.import("@typespec/http/streams").emit("@abhigyakrishna/tspgen-kotlin", {
      package: "com.acme",
      targets: [{ [TARGET]: { "max-response-size": 65536 } }],
    }).compile(`
      @service namespace S;
      model Pet { name: string }
      @get @route("/pets") op pets(): TypeSpec.Http.Streams.JsonlStream<Pet>;
    `);
    const support = outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain("maxLineLength: Int = 65536");
    expect(support).toContain("val line = readBoundedLine(maxLineLength) ?: break");
    expect(support).toContain("if (readLineTo(line) < 0) null else line.text.toString()");
  });

  it("qualifies this@<Group>Client.http/baseUrl/sseReconnect to prevent parameter shadowing (Sec 3.5)", async () => {
    const { outputs } = await sseClient().compile(`
      @service namespace S;
      model Item { id: int64 }
      @route("/items") interface Items {
        @get get(@query baseUrl: string, @query http: string, @query sseReconnect: string): Item;
        @get @route("/stream") watch(@query baseUrl: string, @query http: string, @query sseReconnect: string): { @header contentType: "text/event-stream"; @body body: string };
      }
    `);
    const code = outputs[`${DIR}/ItemsClient.kt`];
    expect(code).toContain("executeApiRequest(this@ItemsClient.http, this@ItemsClient.baseUrl,");
    expect(code).toContain("val sse = TspgenSseState(this@ItemsClient.sseReconnect, HttpMethod.Get)");
    expect(code).toContain("this@ItemsClient.http.prepareRequest {");
    expect(code).toContain("takeFrom(this@ItemsClient.baseUrl)");
  });

  it("escapes */ and /* in client apiVersion doc comments (Sec 3.6)", async () => {
    const { outputs } = await VersionedTester.emit("@abhigyakrishna/tspgen-kotlin", {
      package: "com.acme",
      targets: [{ [TARGET]: { "api-version": { in: "header", name: "x-ver/*a*/" } } }],
    }).compile(`
      @service @versioned(Versions) namespace S;
      enum Versions { v1: "1" }
      @get @route("/ping") op ping(): void;
    `);
    const code = outputs[`${DIR}/SClient.kt`];
    expect(code).toContain("x-ver/ *a* /");
  });

  it("clamps SSE retry, prevents MAX_SSE_SIZE overflow and pre-checks data length, and filters Last-Event-ID control chars (Sec 3.7)", async () => {
    const { outputs } = await sseClient().compile(`
      @service namespace S;
      @get @route("/events") op events(): { @header contentType: "text/event-stream"; @body body: string };
    `);
    const support = outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain("val minRetry = minOf(100L, settings.maxDelayMillis)");
    expect(support).toContain(
      "kotlinx.coroutines.delay(retry?.coerceIn(minRetry, settings.maxDelayMillis) ?: backoff)",
    );
    expect(support).toContain("check(size <= MAX_SSE_SIZE - lineSize)");
    expect(support).toContain(
      "val extra = (if (hasData) 1 else 0) + value.length\n                    check(extra <= MAX_SSE_SIZE - data.length)",
    );
    const code = outputs[`${DIR}/SClient.kt`];
    expect(code).toContain("it.none { ch -> ch.code < 0x20 || ch.code == 0x7F }");
  });

  it("rejects '.' and '..' path segments via validatePathSegments (Sec 3.8)", async () => {
    const { outputs } = await client().compile(`
      @service namespace S;
      @get @route("/users/{id}") op get(@path id: string): string;
    `);
    const support = outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain('require(it != "." && it != "..")');
    expect(support).toContain("appendPathSegments(validatePathSegments(segments), encodeSlash = true)");
  });

  it("sorts sealed success variants by specificity, disambiguates shared status by Content-Type, and preserves declared problem+json typed errors (Bug 3.4)", async () => {
    const { outputs } = await client().compile(`
      @service namespace S;
      model Item { id: int64 }
      @error model ProblemDetail {
        @statusCode _: 400;
        @header contentType: "application/problem+json";
        title: string;
      }
      @error model NotFound { @statusCode _: 404; message: string }
      @get @route("/multi") op multi():
        | { @statusCode _: 200; @header contentType: "application/json"; @body item: Item }
        | { @statusCode _: 200; @header contentType: "text/plain"; @body text: string }
        | { @statusCode _: 201; @body item: Item }
        | ProblemDetail
        | NotFound;
    `);
    const code = outputs[`${DIR}/SClient.kt`];
    expect(code).toContain(
      'response.status.value == 200 && response.headers["Content-Type"]?.substringBefore(\';\')?.trim()?.equals("application/json", ignoreCase = true) == true',
    );
    expect(code).toContain(
      'response.status.value == 200 && response.headers["Content-Type"]?.substringBefore(\';\')?.trim()?.equals("text/plain", ignoreCase = true) == true',
    );
    expect(code).toContain("response.status.value == 201 ->");
    // Declared problem+json typed error is matched before fallback ApiException
    expect(code).toContain(
      "if (response.isProblem()) {\n                throw when (response.status.value) {\n                    400 -> ProblemDetailException(",
    );
    expect(code).toContain("404 -> NotFoundException(");
  });

  it("places isProblem() after success branches in scoped-stream responses (Bug 3.4)", async () => {
    const { outputs } = await SseTester.import("@typespec/http/streams").emit("@abhigyakrishna/tspgen-kotlin", {
      package: "com.acme",
      targets: [{ [TARGET]: {} }],
    }).compile(`
      @service namespace S;
      model Pet { name: string }
      @error model Bad { @statusCode _: 400; code: string }
      @get @route("/watch") op watch():
        | { @statusCode _: 200; @header trace: string; ...TypeSpec.Http.Streams.JsonlStream<Pet> }
        | { @statusCode _: 204 }
        | Bad;
    `);
    const code = outputs[`${DIR}/SClient.kt`];
    const successIdx = code.indexOf("response.status.value == 200 ->");
    const problemIdx = code.indexOf("response.isProblem() ->");
    const errorIdx = code.indexOf("response.status.value == 400 ->");
    expect(successIdx).toBeGreaterThan(-1);
    expect(problemIdx).toBeGreaterThan(successIdx);
    expect(errorIdx).toBeGreaterThan(problemIdx);
  });

  it("installs modelSerializersModule in paramJson and uses paramJson.serializersModule.serializer<T>() (Bug 3.8)", async () => {
    const { outputs } = await client().compile(`
      @service namespace S;
      @get @route("/q") op query(@query m?: Record<utcDateTime>): void;
    `);
    const support = outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain("import com.acme.models.modelSerializersModule\n");
    expect(support).toContain("import kotlinx.serialization.serializer\n");
    expect(support).toContain(
      "internal val paramJson: Json = Json {\n    isLenient = true\n    serializersModule = modelSerializersModule\n}",
    );
    expect(support).toContain("val serializer = paramJson.serializersModule.serializer<T>()");
    expect(support).toContain("paramJson.encodeToJsonElement(paramJson.serializersModule.serializer<T>(), value)");
  });
});
