import { resolvePath } from "@typespec/compiler";
import { expectDiagnostics, createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { client, TARGET, sseClient } from "./tester.js";

const DIR = "client/com/acme/client";

describe("XML bodies", () => {
  it("encodes and decodes XML and asks for it", async () => {
    const code = (
      await client().compile(`
  @service namespace S;
  @encodedName("application/xml", "pet") model Pet { @encodedName("application/xml", "Id") id: int32; name?: string; tags: string[] }
  @route("/pet") interface Pets {
    @get read(): { @header contentType: "application/xml"; @body pet: Pet };
    @put save(@header contentType: "application/xml", @body pet: Pet): void;
  }
`)
    ).outputs[`${DIR}/PetsClient.kt`];
    expect(code).toContain('header("Accept", "application/xml")');
    expect(code).toContain(
      'decodeXml(XmlBody(XmlName("pet"), XmlShapes.pet), response.body<ByteArray>(), response.xmlCharset())',
    );
    expect(code).toContain(
      'setBody(TextContent(encodeXml(XmlBody(XmlName("pet"), XmlShapes.pet), pet), ContentType.parse("application/xml")))',
    );
  });
});

describe("features.retry", () => {
  const spec = `@service namespace S; @get @route("/a") op read(): string; @post @route("/b") op send(@header contentType: "application/octet-stream", @body body: bytes): void;`;

  it("is off by default", async () => {
    const { outputs } = await client().compile(spec);
    expect(Object.values(outputs).join("\n")).not.toContain("RetryPolicy");
  });

  it("adds a trailing constructor parameter and retries in executeApiRequest", async () => {
    const { outputs } = await client({ features: { retry: true } }).compile(spec);
    expect(outputs[`${DIR}/SApiClient.kt`]).toContain(
      "class SApiClient(http: HttpClient, baseUrl: String, retry: RetryPolicy? = RetryPolicy()) {",
    );
    expect(outputs[`${DIR}/SClient.kt`]).toContain("}, this@SClient.retry)");
    const support = outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain("data class RetryPolicy(");
    expect(support).toContain("setOf(408, 429, 500, 502, 503, 504)");
    expect(support).toContain("catch (e: kotlinx.coroutines.CancellationException) {\n            throw e");
  });
});

describe("features.server-url", () => {
  const spec = (server: string) => `@service @server(${server}) namespace S; @get op read(): string;`;
  const api = async (server: string, features = {}) =>
    (await client({ features }).compile(spec(server))).outputs[`${DIR}/SApiClient.kt`];

  it("defaults baseUrl to a server needing no argument", async () => {
    const code = await api(
      '"https://{region}.example.com/{tier}", "Main", { region: "eu" | "us" = "eu", tier?: string = "free" }',
    );
    expect(code).toContain("class SApiClient(http: HttpClient, baseUrl: String = SServers.url()) {");
    expect(code).toContain('    enum class Region(val value: String) {\n        EU("eu"),\n        US("us"),\n    }\n');
    expect(code).toContain('fun url(region: Region = Region.EU, tier: String = "free"): String {');
    expect(code).toContain('return "https://" + region.value + ".example.com/" + tier');
  });

  it("demands variables without a default", async () => {
    const code = await api('"https://{tenant}.example.com", "Main", { tenant: string }');
    expect(code).toContain("class SApiClient(http: HttpClient, baseUrl: String) {");
    expect(code).toContain("fun url(tenant: String): String {");
    expect(code).toContain('require(tenant.isNotBlank()) { "Server variable tenant must not be blank" }');
  });

  it("can be turned off", async () => {
    expect(await api('"https://example.com", "Main"', { "server-url": false })).not.toContain("Servers");
  });
});

describe("paging", () => {
  it("follows continuation tokens of response headers", async () => {
    const { outputs } = await client().compile(`
      @service namespace S;
      model Pet { id: int64 }
      @list op list(@query @continuationToken token?: string): {
        @header("x-next") @continuationToken next?: string;
        @body body: { @pageItems items: Pet[] };
      };
    `);
    const code = outputs[`${DIR}/SClient.kt`];
    expect(code).toContain("kotlinx.coroutines.flow.Flow<ListResult.Ok>");
    expect(code).toContain("val currentPage = list(token = pageCursor) as ListResult.Ok");
    expect(code).toContain("val nextToken = currentPage.next ?: break");
    expect(code).toContain("itemsPage.body.items.forEach");
  });

  const links = `
    @service namespace S;
    model Page { @pageItems items: string[]; @nextLink next?: url; @prevLink prev?: url; @firstLink first?: url; @lastLink last?: url }
    @list op list(): Page;
  `;

  it("adds link helpers with features.page-links only", async () => {
    const on = (await client({ features: { "page-links": true } }).compile(links)).outputs[`${DIR}/SClient.kt`];
    for (const name of ["listPrevPage", "listFirstPage", "listLastPage"])
      expect(on).toContain(`suspend fun ${name}(page: Page): Page?`);
    const off = (await client().compile(links)).outputs[`${DIR}/SClient.kt`];
    expect(off).not.toContain("PrevPage");
  });
});

describe("features.head-as-boolean", () => {
  const spec = `@service namespace S; @head @route("/a") op exists(): void; @head @route("/b") op meta(): { @header("x-a") a: string };`;

  it("returns a Boolean for HEAD operations without response headers", async () => {
    const code = (await client({ features: { "head-as-boolean": true } }).compile(spec)).outputs[`${DIR}/SClient.kt`];
    expect(code).toContain("suspend fun exists(): Boolean {");
    expect(code).toContain("if (response.status.value == 404) return@executeApiRequest false");
    expect(code).toContain("suspend fun meta(): MetaResult {");
  });

  it("is off by default", async () => {
    expect((await client().compile(spec)).outputs[`${DIR}/SClient.kt`]).toContain("suspend fun exists() {");
  });
});

describe("path lists and maps", () => {
  it("expands them per RFC 6570 rather than as JSON", async () => {
    const code = (
      await client().compile(`
      @service namespace S;
      @get @route("/a{.p*}") op label(@path p: string[]): void;
      @get @route("/b{;p*}") op matrix(@path p: Record<int32>): void;
      @get @route("/c/{p}") op simple(@path p: int32[]): void;
      @get @route("/d{/p*}") op segments(@path p: string[]): void;
    `)
    ).outputs[`${DIR}/SClient.kt`];
    expect(code).toContain('"." + p.joinToString(".")');
    expect(code).toContain('";" + p.entries.joinToString(";") { it.key + "=" + it.value.toString() }');
    expect(code).toContain('p.joinToString(",") { it.toString() }');
    expect(code).toContain("addAll(p.map { it })");
  });
});

describe("version: all", () => {
  it("gives every version its own packages", async () => {
    const Versioned = createTester(resolvePath(import.meta.dirname, ".."), {
      libraries: [
        "@typespec/http",
        "@typespec/versioning",
        "@abhigyakrishna/tspgen-core",
        "@abhigyakrishna/tspgen-kotlin",
      ],
    })
      .importLibraries()
      .using("Http", "Versioning");
    for (const pkg of [undefined, "org.other"]) {
      const { outputs } = await Versioned.emit("@abhigyakrishna/tspgen-kotlin", {
        package: "com.acme",
        version: "all",
        targets: [{ [TARGET]: pkg ? { package: pkg } : {} }],
      }).compile(`
        @service @versioned(Versions) namespace S;
        enum Versions { v1, v2 }
        @get op read(): string;
      `);
      for (const v of ["v1", "v2"]) {
        const name = pkg ? `${pkg}.${v}` : `com.acme.${v}.client`;
        expect(outputs[`${v}/client/${name.replaceAll(".", "/")}/SApiClient.kt`]).toContain(`package ${name}\n`);
      }
    }
  });
});

describe("features.request-helpers", () => {
  const spec = `
    @service namespace S;
    model Pet { name?: string }
    @put @route("/a") op save(@header ifMatch?: string, @header ifUnmodifiedSince?: utcDateTime, @body pet: Pet): void;
    @post @route("/b") op send(@header("Repeatability-Request-ID") id: string, @header("Repeatability-First-Sent") sent: utcDateTime): void;
    @patch @route("/c") op patch(@header contentType: "application/merge-patch+json", @body pet: Pet): void;
  `;

  it("adds conditions, repeatability values and merge-patch nulls", async () => {
    const { outputs } = await client({ features: { "request-helpers": true } }).compile(spec);
    const code = outputs[`${DIR}/SClient.kt`];
    expect(code).toContain("suspend fun save(conditions: RequestConditions, pet: Pet) {");
    expect(code).toContain(
      "return save(ifMatch = conditions.ifMatch, ifUnmodifiedSince = conditions.ifUnmodifiedSince, pet = pet)",
    );
    expect(code).toContain('require(conditions.ifNoneMatch == null) { "save does not take ifNoneMatch" }');
    expect(code).toContain("suspend fun send(id: String? = null, sent: Instant? = null) {");
    expect(code).toContain("val id = id ?: java.util.UUID.randomUUID().toString()");
    expect(code).toContain("val sent = sent ?: java.time.Instant.now()");
    expect(code).toContain("nullProperties: Set<String> = emptySet()");
    expect(code).toContain("setBody(mergePatch(http.apiJson.encodeToJsonElement(pet), nullProperties))");
    expect(outputs[`${DIR}/RequestConditions.kt`]).toContain("class RequestConditions(");
  });

  it("is off by default", async () => {
    const { outputs } = await client().compile(spec);
    expect(Object.values(outputs).join("\n")).not.toMatch(/RequestConditions|nullProperties|randomUUID/);
  });
});

describe("features.request-helpers on streams, sockets and pages", () => {
  const COND = '@header ifMatch?: string, @header("Repeatability-Request-ID") rid: string';
  const on = { features: { "request-helpers": true, streaming: true, "page-links": true } };
  const FILL = "val rid = rid ?: java.util.UUID.randomUUID().toString()";

  it("covers streams, raw streams and scoped streams", async () => {
    const { outputs } = await sseClient(on).compile(`
      @service namespace S;
      @events union Ev { string, @terminalEvent "[done]" }
      model Pet { name?: string }
      @get @route("/sse") op sse(${COND}): SSEStream<Ev>;
      @get @route("/lines") op lines(${COND}): TypeSpec.Http.Streams.JsonlStream<Pet>;
      @get @route("/blob") op blob(${COND}): bytes;
      @get @route("/scoped") op scoped(${COND}): { @statusCode _: 200; @header trace: string; ...TypeSpec.Http.Streams.JsonlStream<Pet> } | { @statusCode _: 202 };
      @patch @route("/patch") op patch(@header contentType: "application/merge-patch+json", @body pet: Pet): SSEStream<Ev>;
    `);
    const code = outputs[`${DIR}/SClient.kt`];
    // Inside flow { }, before connecting: new per collection, kept by reconnects.
    expect(code).toContain(`Flow<Ev> = flow {\n        @Suppress("NAME_SHADOWING") ${FILL}\n`);
    expect(code).toContain(`Flow<Pet> = flow {\n        @Suppress("NAME_SHADOWING") ${FILL}\n`);
    expect(code.split(FILL)).toHaveLength(6);
    expect(code).toContain("fun sse(conditions: RequestConditions, rid: String? = null): Flow<Ev> {");
    expect(code).toContain("fun lines(conditions: RequestConditions, rid: String? = null): Flow<Pet> {");
    expect(code).toContain("return blobStream(ifMatch = conditions.ifMatch, rid = rid, consume)");
    expect(code).toContain("return scoped(ifMatch = conditions.ifMatch, rid = rid, consume)");
    expect(code).toContain(
      "fun patch(contentType: String, pet: Pet, nullProperties: Set<String> = emptySet()): Flow<Ev> = flow {",
    );
  });

  it("sends conditions with the WebSocket handshake", async () => {
    const { outputs } = await client(on).compile(`
      @service namespace S;
      @TspGen.meta("kotlin:ktor-client", #{ webSocket: true }) @get op connect(${COND}): void;
    `);
    const code = outputs[`${DIR}/SClient.kt`];
    expect(code).toContain(FILL);
    expect(code).toContain("return connect(ifMatch = conditions.ifMatch, rid = rid, consume)");
  });

  it("sends conditions with the first page only and new repeatability values with each page", async () => {
    const { outputs } = await client(on).compile(`
      @service namespace S;
      model Link { @pageItems items: string[]; @nextLink next?: string; @prevLink prev?: string }
      model Token { @pageItems items: string[]; @continuationToken token?: string }
      @list @get @route("/link") op link(${COND}): Link;
      @list @get @route("/token") op tok(${COND}, @query @continuationToken token?: string): Token;
    `);
    const code = outputs[`${DIR}/SClient.kt`];
    expect(code).toContain("linkNextPage(nextLink, null, rid)");
    expect(code).toContain("tok(ifMatch = if (firstPage) ifMatch else null, rid = rid, token = pageCursor)");
    expect(code).toContain(
      "private suspend fun linkNextPage(link: String, ifMatch: String?, rid: String?): Link {\n        @Suppress",
    );
    expect(code).toContain("fun linkPages(conditions: RequestConditions, rid: String? = null)");
    expect(code).toContain("fun tokItems(conditions: RequestConditions, rid: String? = null, token: String? = null)");
    expect(code).toContain(
      "suspend fun linkPrevPage(page: Link, conditions: RequestConditions, rid: String? = null): Link? {",
    );
    expect(code).toContain("apply to the first page only: an ETag or date identifies one page.");
  });

  it.each([
    ["value-class", "conditions.ifMatch?.let { ETag(it) }"],
    ["typealias", "ifMatch = conditions.ifMatch,"],
  ])("takes custom scalars (%s)", async (style, expected) => {
    const { outputs } = await client(on, { "scalar-style": style }).compile(`
      @service namespace S;
      scalar ETag extends string;
      scalar When extends utcDateTime;
      @get op read(@header ifMatch?: ETag, @header ifModifiedSince?: When): void;
    `);
    expect(outputs[`${DIR}/SClient.kt`]).toContain(expected);
    expect(outputs[`${DIR}/RequestConditions.kt`]).toContain("val ifModifiedSince: Instant? = null");
  });

  it("reports what it cannot help with", async () => {
    const [, diagnostics] = await client(on).compileAndDiagnose(`
      @service namespace S;
      model Page { @pageItems items: string[]; @nextLink next?: string }
      @get @route("/a") op a(@header ifMatch?: int32): void;
      @get @route("/b") op b(@header("Repeatability-Request-ID") id: int32): void;
      @list @get @route("/c") op c(@header ifMatch: string): Page;
      @patch @route("/d") op d(@header contentType: "application/merge-patch+json", @body body: bytes): void;
    `);
    expectDiagnostics(
      diagnostics,
      ["S.a", "S.b", "S.d", "S.c"].map((id) => ({
        code: "@abhigyakrishna/tspgen-core/unsupported-feature",
        message: new RegExp(`'${id}'`),
      })),
    );
  });
});
