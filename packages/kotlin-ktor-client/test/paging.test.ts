import { describe, expect, it } from "vitest";
import { client } from "./tester.js";

const DIR = "client/com/acme/client";

const spec = `
  @service namespace S;
  model Pet { id: int64; name: string }
  model Links { @nextLink next?: url }
  model LinkPage { @pageItems items: Pet[]; links?: Links }
  model TokenPage { @pageItems pets?: Pet[]; @continuationToken nextToken?: string }
  @route("/pets") interface Pets {
    @list @get @route("/links") listByLink(@header("x-tenant") tenant?: string, @query limit?: int32): LinkPage;
    @list @get @route("/tokens") listByToken(@query @continuationToken token?: string, @query @pageSize limit?: int32): TokenPage;
    @list @get @route("/offset") listByOffset(@query @offset offset?: int32, @query @pageSize limit?: int32): { @pageItems items: Pet[] };
    @list @get @route("/index") listByIndex(@query @pageIndex page?: int64): { @pageItems items: Pet[] };
    @list @post @route("/search") search(@continuationToken token?: string, query: string): TokenPage;
  }
`;

describe("ktor client paging", () => {
  it("follows next links with the same headers, resolving them against the base URL", async () => {
    const { outputs } = await client().compile(spec);
    const code = outputs[`${DIR}/PetsClient.kt`];
    expect(code).toContain("import kotlinx.coroutines.flow.flow\n");
    expect(code)
      .toContain(`    fun listByLinkPages(tenant: String? = null, limit: Int? = null): kotlinx.coroutines.flow.Flow<LinkPage> = flow {
        var currentPage = listByLink(tenant = tenant, limit = limit)
        emit(currentPage)
        val seenLinks = HashSet<String>()
        while (true) {
            val nextLink = currentPage.links.let { if (it is com.acme.models.OptionalValue.Present) it.value else null }?.next.let { if (it is com.acme.models.OptionalValue.Present) it.value else null }?.toString() ?: break
            if (nextLink.isEmpty()) break
            check(seenLinks.add(nextLink)) { "listByLink returned the next link $nextLink twice" }
            currentPage = listByLinkNextPage(nextLink, tenant)
            emit(currentPage)
        }
    }`);
    expect(code)
      .toContain(`    fun listByLinkItems(tenant: String? = null, limit: Int? = null): kotlinx.coroutines.flow.Flow<Pet> = flow {
        listByLinkPages(tenant = tenant, limit = limit).collect { itemsPage -> itemsPage.items.forEach { emit(it) } }
    }`);
    expect(code).toContain(`    private suspend fun listByLinkNextPage(link: String, tenant: String?): LinkPage {
        val targetUrl = resolvePageLink(this@PetsClient.baseUrl, link)
        val sameOrigin = isSameOrigin(this@PetsClient.baseUrl, targetUrl)
        return executeApiRequest(this@PetsClient.http, targetUrl, HttpMethod.Get, emptyList(), {
            if (sameOrigin) {
                tenant?.let { header("x-tenant", it) }
            }
        }, { response ->`);
    expect(outputs[`${DIR}/ClientSupport.kt`])
      .toContain(`internal fun resolvePageLink(baseUrl: String, link: String): String =
    URLBuilder(if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/").takeFrom(link).buildString()`);
  });

  it("sends continuation tokens back (query and body) and stops on a repeated token", async () => {
    const code = (await client().compile(spec)).outputs[`${DIR}/PetsClient.kt`];
    expect(code).toContain(`        var pageCursor = token
        val seenTokens = HashSet<String>()
        while (true) {
            val currentPage = listByToken(token = pageCursor, limit = limit)
            emit(currentPage)
            val nextToken = currentPage.nextToken.let { if (it is com.acme.models.OptionalValue.Present) it.value else null } ?: break
            if (nextToken.toString().isEmpty()) break
            check(seenTokens.add(nextToken.toString())) { "listByToken returned the continuation token $nextToken twice" }
            pageCursor = nextToken
        }`);
    expect(code).toContain(
      "itemsPage.pets.let { if (it is com.acme.models.OptionalValue.Present) it.value else null }.orEmpty().forEach { emit(it) }",
    );
    // strict-optionals (default): the optional body token is an OptionalValue, unwrapped to read and wrapped to send.
    expect(code).toContain(
      "var pageCursor = body.token.let { if (it is com.acme.models.OptionalValue.Present) it.value else null }\n",
    );
    expect(code).toContain(
      "val currentPage = search(body = body.copy(token = com.acme.models.OptionalValue.Present(pageCursor)))\n",
    );
  });

  it("steps offsets by the item count and page indexes by one", async () => {
    const code = (await client().compile(spec)).outputs[`${DIR}/PetsClient.kt`];
    expect(code).toContain(`        var pagePosition = offset ?: 0
        while (true) {
            val currentPage = listByOffset(offset = pagePosition, limit = limit)
            emit(currentPage)
            val pageCount = currentPage.items.size
            if (pageCount == 0) break
            if (limit != null && pageCount < limit) break
            pagePosition += pageCount
        }`);
    expect(code).toContain("var pagePosition = page ?: 0L\n");
    expect(code).toContain("pagePosition += 1\n");
  });

  it("can be turned off and reports shapes it cannot page", async () => {
    const off = (await client({ features: { paging: false } }).compile(spec)).outputs[`${DIR}/PetsClient.kt`];
    expect(off).not.toContain("Pages(");
    expect(off).not.toContain("resolvePageLink");
    const [{ outputs }, diagnostics] = await client().compileAndDiagnose(`
      @service namespace S;
      model Pet { id: int64 }
      @list op list(@query @continuationToken token?: string): {
        @header("x-next") @continuationToken next?: string;
        @body body: { @pageItems items: Pet[] };
      } | { @statusCode _: 202; @body body: string };
    `);
    expect(outputs["client/com/acme/client/SClient.kt"]).not.toContain("listPages");
    expect(diagnostics.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-core/unsupported-paging");
    expect(diagnostics.find((d) => d.code.endsWith("unsupported-paging"))?.message).toContain("(Kotlin Ktor client)");
  });

  it("avoids clashing with existing methods", async () => {
    const code = (
      await client().compile(`
      @service namespace S;
      model Pet { id: int64 }
      @list op list(@query @offset offset?: int32): { @pageItems items: Pet[] };
      @route("/x") op listPages(): void;
    `)
    ).outputs[`${DIR}/SClient.kt`];
    expect(code).toContain("fun listPages2(offset: Int? = null)");
    expect(code).toContain("fun listItems(offset: Int? = null)");
  });
});
