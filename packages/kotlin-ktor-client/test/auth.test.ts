import { expectDiagnostics } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { client, sseClient, TARGET, Tester } from "./tester.js";

const DIR = "client/com/acme/client";

const authSpec = `
  @service @useAuth(BearerAuth) namespace Shop;
  model Key is ApiKeyAuth<ApiKeyLocation.query, "api-key">;
  model Session is ApiKeyAuth<ApiKeyLocation.cookie, "sid">;
  model Partner is ApiKeyAuth<ApiKeyLocation.header, "X-Partner">;
  @route("/items") interface Items {
    @get list(): string[];
    @post @useAuth(NoAuth) create(): void;
    @get @route("/either") @useAuth(BasicAuth | Key | NoAuth) either(): void;
    @get @route("/both") @useAuth([Session, Partner]) both(): void;
  }
`;

describe("ktor client generated auth", () => {
  it("declares <Service>Auth and passes it through the API client", async () => {
    const api = (await client().compile(authSpec)).outputs[`${DIR}/ShopApiClient.kt`];
    expect(api).toContain(`class ShopApiClient(http: HttpClient, baseUrl: String, auth: ShopAuth? = null) {
    val items = ItemsClient(http, baseUrl, auth)
}

/**
 * Credentials of the Shop API by auth scheme. Each provider is called at most once per request and may return
 * null (no credential); an operation sends the first of its \`@useAuth\` alternatives whose providers all return one.
 */
class ShopAuth(
    /** Bearer token, sent as \`Authorization: Bearer …\`. */
    val bearerAuth: (suspend () -> String?)? = null,
    /** Username and password, sent as \`Authorization: Basic …\`. */
    val basicAuth: (suspend () -> BasicCredentials?)? = null,
    /** API key, sent as the \`api-key\` query parameter. */
    val key: (suspend () -> String?)? = null,
    /** API key, sent as the \`sid\` cookie. */
    val session: (suspend () -> String?)? = null,
    /** API key, sent as the \`X-Partner\` header. */
    val partner: (suspend () -> String?)? = null,
    /** Credentials of schemes the client cannot send itself (e.g. http Digest), by scheme id: returns what to apply to the request (headers, query parameters), or null when it has none. */
    val customAuth: (suspend (scheme: String) -> (HttpRequestBuilder.() -> Unit)?)? = null,
    /** Called once per request answered 401 (\`schemes\`: the ids sent), e.g. to refresh a token; true sends it once more with credentials resolved again. Streamed request bodies and WebSockets are not retried. */
    val onUnauthorized: (suspend (schemes: List<String>, response: HttpResponse) -> Boolean)? = null,
)
`);
    expect(api).toContain("import io.ktor.client.request.HttpRequestBuilder\n");
    expect(api).toContain("import io.ktor.client.statement.HttpResponse\n");
  });

  it("resolves each operation's alternatives and applies them last in the request", async () => {
    const items = (await client().compile(authSpec)).outputs[`${DIR}/ItemsClient.kt`];
    expect(items).toContain(`class ItemsClient(
    private val http: HttpClient,
    private val baseUrl: String,
    private val auth: ShopAuth? = null,
) {
    private val authPlan1 = listOf(listOf(AuthScheme("BearerAuth", AuthPlacement.BEARER, "Authorization", auth?.bearerAuth)))
    private val authPlan2 = listOf(listOf(AuthScheme("BasicAuth", AuthPlacement.BASIC, "Authorization", auth?.basicAuth)), listOf(AuthScheme("Key", AuthPlacement.QUERY, "api-key", auth?.key)))
    private val authPlan3 = listOf(listOf(AuthScheme("Session", AuthPlacement.COOKIE, "sid", auth?.session), AuthScheme("Partner", AuthPlacement.HEADER, "X-Partner", auth?.partner)))
    suspend fun list(): List<String> {
        val credentials = AuthCall(this@ItemsClient.authPlan1, auth?.customAuth, auth?.onUnauthorized)
        return credentials.retrying { executeApiRequest(this@ItemsClient.http, this@ItemsClient.baseUrl, HttpMethod.Get, listOf("items"), {
            applyAuth(credentials)
        }, { response ->
            credentials.checkRetry(response)
`);
    expect(items).toMatch(/\n        \}\) \}\n    \}\n/);
    // NoAuth only: nothing resolved.
    expect(items).toContain(`    suspend fun create() {
        return executeApiRequest(this@ItemsClient.http, this@ItemsClient.baseUrl, HttpMethod.Post, listOf("items"), {`);
    // A | B | NoAuth: the NoAuth alternative is what remains when neither is satisfied.
    expect(items).toContain(
      `        val credentials = AuthCall(this@ItemsClient.authPlan2, auth?.customAuth, auth?.onUnauthorized)\n`,
    );
    // A & B.
    expect(items).toContain(
      `        val credentials = AuthCall(this@ItemsClient.authPlan3, auth?.customAuth, auth?.onUnauthorized)\n`,
    );
  });

  it("emits the auth runtime in ClientSupport.kt", async () => {
    const support = (await client().compile(authSpec)).outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain(`data class BasicCredentials(val username: String, val password: String)`);
    expect(support).toContain("internal enum class AuthPlacement { BEARER, BASIC, HEADER, QUERY, COOKIE }\n");
    expect(support).toContain(`internal suspend fun resolveAuth(
    alternatives: List<List<AuthScheme>>,
    customAuth: (suspend (String) -> (HttpRequestBuilder.() -> Unit)?)? = null,
): List<Pair<AuthScheme, Any>> {
    val values = HashMap<String, Any?>()
    for (alternative in alternatives) {
        val found = ArrayList<Pair<AuthScheme, Any>>()
        for (scheme in alternative) {
            val value = if (scheme.id in values) values[scheme.id] else scheme.provider?.invoke().also { values[scheme.id] = it }
            if (value == null || value == "") break
            found += scheme to value
        }
        if (found.size == alternative.size) return found
    }
    return emptyList()
}`);
    expect(support).toContain(`            AuthPlacement.BASIC -> {
                val basic = value as BasicCredentials
                headers[HttpHeaders.Authorization] = "Basic " + java.util.Base64.getEncoder().encodeToString("\${basic.username}:\${basic.password}".toByteArray())
            }`);
    expect(support).toContain("internal class AuthCall(");
    expect(support).toContain("        if (handler(credentials.map { it.first.id }, response)) throw AuthRetry()");
    expect(support).not.toContain("CustomCredential");
    for (const i of [
      "io.ktor.client.request.HttpRequestBuilder",
      "io.ktor.client.request.cookie",
      "io.ktor.http.HttpHeaders",
    ]) {
      expect(support).toContain(`import ${i}\n`);
    }
  });

  it("omits BasicCredentials and the BASIC placement without http Basic", async () => {
    const support = (await client().compile(authSpec.replace("BasicAuth | ", ""))).outputs[`${DIR}/ClientSupport.kt`];
    expect(support).not.toContain("BasicCredentials");
    expect(support).toContain("internal enum class AuthPlacement { BEARER, HEADER, QUERY, COOKIE }\n");
    expect(support).not.toContain("Base64");
  });

  it("changes nothing for APIs without @useAuth or with features.auth off", async () => {
    const plain = (await client().compile(`@service namespace S; @route("/p") op ping(): void;`)).outputs;
    expect(plain[`${DIR}/SApiClient.kt`]).toContain("class SApiClient(http: HttpClient, baseUrl: String) {");
    expect(plain[`${DIR}/ClientSupport.kt`]).not.toContain("resolveAuth");
    const off = (await client({ features: { auth: false } }).compile(authSpec)).outputs;
    expect(off[`${DIR}/ShopApiClient.kt`]).not.toContain("ShopAuth");
    expect(off[`${DIR}/ItemsClient.kt`]).not.toContain("AuthCall");
    expect(off[`${DIR}/ClientSupport.kt`]).not.toContain("AuthScheme");
  });

  it("warns about schemes it cannot send and sends their alternatives through customAuth", async () => {
    const [{ outputs }, diagnostics] = await client().compileAndDiagnose(`
      @service namespace S;
      model Digest { type: AuthType.http; scheme: "Digest" }
      @route("/a") interface A {
        @get @useAuth(Digest | BearerAuth) a(): void;
        @get @route("/d") @useAuth(Digest) d(): void;
      }
    `);
    expectDiagnostics(diagnostics, {
      code: "@abhigyakrishna/tspgen-core/unsupported-auth-scheme",
      severity: "warning",
      message:
        "Auth scheme 'Digest' (http Digest) has no built-in support in the Ktor client; alternatives needing it are only used through the `customAuth` hook of SAuth.",
    });
    const a = outputs[`${DIR}/AClient.kt`];
    expect(a).toContain(
      `private val authPlan1 = listOf(listOf(AuthScheme("Digest", AuthPlacement.CUSTOM, "Digest", null)), listOf(AuthScheme("BearerAuth", AuthPlacement.BEARER, "Authorization", auth?.bearerAuth)))`,
    );
    expect(a).toContain(
      `private val authPlan2 = listOf(listOf(AuthScheme("Digest", AuthPlacement.CUSTOM, "Digest", null)))`,
    );
    expect(a).toContain("AuthCall(this@AClient.authPlan2, auth?.customAuth, auth?.onUnauthorized)");
    // Custom schemes have no provider property.
    expect(outputs[`${DIR}/SApiClient.kt`]).not.toContain("val digest");
    const support = outputs[`${DIR}/ClientSupport.kt`];
    expect(support).toContain("HEADER, QUERY, COOKIE, CUSTOM }");
    expect(support).toContain("            AuthPlacement.CUSTOM -> (value as CustomCredential).configure(this)\n");
  });

  it("names the hooks after the providers when a scheme takes their name", async () => {
    const [{ outputs }] = await client().compileAndDiagnose(`
      @service @useAuth(CustomAuth) namespace S;
      model CustomAuth is ApiKeyAuth<ApiKeyLocation.header, "X-Custom">;
      @route("/a") op a(): void;
    `);
    const api = outputs[`${DIR}/SApiClient.kt`];
    expect(api).toContain("    val customAuth: (suspend () -> String?)? = null,");
    expect(api).toContain(
      "    val customAuth2: (suspend (scheme: String) -> (HttpRequestBuilder.() -> Unit)?)? = null,",
    );
    expect(outputs[`${DIR}/SClient.kt`]).toContain(
      "AuthCall(this@SClient.authPlan1, auth?.customAuth2, auth?.onUnauthorized)",
    );
  });

  it("warns when credentials collide on one header", async () => {
    const [, diagnostics] = await client().compileAndDiagnose(`
      @service namespace S;
      model Partner is ApiKeyAuth<ApiKeyLocation.header, "X-Partner">;
      model Key is ApiKeyAuth<ApiKeyLocation.query, "key">;
      @route("/a") interface A {
        @get @useAuth([BearerAuth, BasicAuth]) a(): void;
        @get @route("/b") @useAuth(Partner) b(@header("x-partner") partner: string): void;
        @get @route("/c") @useAuth(Key) c(@query key?: string): void;
      }
    `);
    expectDiagnostics(diagnostics, [
      {
        code: "@abhigyakrishna/tspgen-core/auth-header-conflict",
        message:
          "Operation 'S.A.a' sends several credentials (BearerAuth, BasicAuth) as the 'authorization' header in one auth alternative; the Ktor client sends only the last one.",
      },
      {
        code: "@abhigyakrishna/tspgen-core/auth-header-conflict",
        message:
          "Operation 'S.A.b' has a 'x-partner' header parameter, which auth scheme 'Partner' also sends; the Ktor client sends the credential instead.",
      },
      {
        code: "@abhigyakrishna/tspgen-core/auth-header-conflict",
        message:
          "Operation 'S.A.c' has a 'key' query parameter, which auth scheme 'Key' also sends; the Ktor client sends the credential instead.",
      },
    ]);
  });

  it("qualifies the auth property and renames the local when parameters use their names", async () => {
    const items = (
      await client().compile(`
        @service @useAuth(BearerAuth) namespace S;
        @route("/a") op a(@query auth: string, @query credentials: string): void;
      `)
    ).outputs[`${DIR}/SClient.kt`];
    expect(items).toContain(
      `AuthScheme("BearerAuth", AuthPlacement.BEARER, "Authorization", this@SClient.auth?.bearerAuth)`,
    );
    expect(items).toContain(
      "        val authCredentials = AuthCall(this@SClient.authPlan1, this@SClient.auth?.customAuth, this@SClient.auth?.onUnauthorized)\n",
    );
    expect(items).toContain("            authCredentials.checkRetry(response)\n");
    expect(items).toContain("            applyAuth(authCredentials)\n");
  });

  it("resolves credentials inside a stream's flow, per collection", async () => {
    const feed = (
      await sseClient().compile(`
        @service @useAuth(BearerAuth) namespace S;
        @events union Ticks { tick: int32 }
        @route("/feed") op feed(): SSEStream<Ticks>;
      `)
    ).outputs[`${DIR}/SClient.kt`];
    // Resolved per connection: inside sse.connect, so a reconnect (and a 401 retry) asks the providers again.
    expect(feed).toContain(`    fun feed(): Flow<Ticks> = flow {
        val json = http.apiJson
        val sse = TspgenSseState(this@SClient.sseReconnect, HttpMethod.Get)
        sse.connect {
            val credentials = AuthCall(this@SClient.authPlan1, auth?.customAuth, auth?.onUnauthorized)
            credentials.retrying { this@SClient.http.prepareRequest {
                expectSuccess = false
                method = HttpMethod.Get
                url {
                    takeFrom(this@SClient.baseUrl)
                    appendPathSegments("feed", encodeSlash = true)
                }
                header(HttpHeaders.Accept, "text/event-stream")
                // A reconnecting stream resumes after the last event it received.
                sse.lastEventId?.takeIf { it.isNotEmpty() && it.none { ch -> ch.code < 0x20 || ch.code == 0x7F } }?.let { headers["Last-Event-ID"] = it }
                applyAuth(credentials)
            }.execute { response ->
                credentials.checkRetry(response)`);
  });

  it("does not retry streamed request bodies or WebSockets", async () => {
    const [{ outputs }, diagnostics] = await sseClient().compileAndDiagnose(`
      @service @useAuth(BearerAuth) namespace S;
      model Pet { name: string }
      @route("/ingest") @post op ingest(...TypeSpec.Http.Streams.JsonlStream<Pet>): void;
    `);
    const ingest = Object.values(outputs).find((content) => content.includes("fun ingest("));
    expect(ingest, diagnostics.map((d) => d.message).join("; ")).toBeDefined();
    expect(ingest).toMatch(/AuthCall\(this@\w+Client\.authPlan1, auth\?\.customAuth, null\)/);
  });

  it("follows visibility: internal", async () => {
    const { outputs } = await Tester.emit("@abhigyakrishna/tspgen-kotlin", {
      package: "com.acme",
      visibility: "internal",
      targets: [{ [TARGET]: {} }],
    }).compile(authSpec);
    expect(outputs[`${DIR}/ShopApiClient.kt`]).toContain("\ninternal class ShopAuth(");
    expect(outputs[`${DIR}/ClientSupport.kt`]).toContain("\ninternal data class BasicCredentials(");
  });
});
