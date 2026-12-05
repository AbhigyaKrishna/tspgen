import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { nextjs } from "./tester.js";
import { typecheck } from "./typecheck.js";

export const pagingSpec = `
  @service namespace S;
  model Pet { id: int64; name: string }
  model Links { @nextLink next?: url }
  model LinkPage { @pageItems items: Pet[]; links?: Links }
  model TokenPage { @pageItems pets?: Pet[]; @continuationToken nextToken?: string }
  @route("/pets") interface Pets {
    @list @get @route("/links") listByLink(@header("x-tenant") tenant?: string, @query limit?: int32): LinkPage;
    @list @get @route("/tokens") listByToken(@query @continuationToken token?: string, @query @pageSize limit?: int32): TokenPage;
    @list @get @route("/offset") listByOffset(@query @offset offset?: int32, @query @pageSize limit?: int32): { @pageItems items: Pet[] };
    @list @get @route("/index") listByIndex(@query @pageIndex page?: int32): { @pageItems items: Pet[] };
    @list @post @route("/search") search(@continuationToken token?: string, query: string): TokenPage;
  }
`;

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function write(sub: string, outputs: Record<string, string>): string {
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, sub, path)), { recursive: true });
    writeFileSync(join(dir, sub, path), content);
  }
  return join(dir, sub);
}

const pets = (...ids: number[]) => ids.map((id) => ({ id, name: `pet${id}` }));
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

/** A stub server for the paging operations; records each request as "METHOD path?query [tenant] body". */
function stub() {
  const calls: string[] = [];
  const fetch = (async (input: URL | string | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const q = url.searchParams;
    const tenant = new Headers(init?.headers).get("x-tenant");
    const sorted = [...q].toSorted(([a], [b]) => a.localeCompare(b));
    const search = sorted.length > 0 ? `?${new URLSearchParams(sorted).toString()}` : "";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { token?: string }) : undefined;
    calls.push(
      `${init?.method ?? "GET"} ${url.pathname}${search}${tenant ? ` [${tenant}]` : ""}${body ? ` ${JSON.stringify(body)}` : ""}`,
    );
    switch (url.pathname) {
      case "/api/pets/links":
        return json({ items: pets(1, 2), links: { next: "pets/links2?page=2" } });
      case "/api/pets/links2":
        return json({ items: pets(3), links: { next: "http://x/api/pets/links3" } });
      case "/api/pets/links3":
        return json({ items: pets(4), links: {} });
      case "/api/pets/tokens": {
        const token = q.get("token");
        if (token === "loop") return json({ pets: pets(9), nextToken: "loop" });
        if (token === "t2") return json({ pets: pets(3) });
        return json(token === "t1" ? { pets: pets(2), nextToken: "t2" } : { pets: pets(1), nextToken: "t1" });
      }
      case "/api/pets/offset": {
        const all = pets(1, 2, 3, 4, 5);
        const offset = Number(q.get("offset") ?? 0);
        return json({ items: all.slice(offset, offset + Number(q.get("limit") ?? 2)) });
      }
      case "/api/pets/index": {
        const page = Number(q.get("page") ?? 0);
        return json({ items: page < 2 ? pets(page * 10, page * 10 + 1) : [] });
      }
      case "/api/pets/search":
        return json(body?.token === "s1" ? { pets: pets(2) } : { pets: pets(1), nextToken: "s1" });
    }
    return new Response(null, { status: 404 });
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const value of iterable) out.push(value);
  return out;
}

const ids = (items: { id: number }[]) => items.map((p) => p.id);

describe("paging helpers (emitted source)", () => {
  it("type-check in both styles with Effect and React Query", async () => {
    for (const target of [{}, { "client-style": "flat" }]) {
      const { outputs } = await nextjs({ ...target, features: { effect: true } }, { features: { zod: true } }).compile(
        pagingSpec,
      );
      expect(typecheck(outputs, { exactOptionalPropertyTypes: true, types: ["node"] })).toBe("");
    }
  }, 300_000);

  it("adds Pages/Items Effect streams and useInfinite hooks", async () => {
    const grouped = (await nextjs({ features: { effect: true } }).compile(pagingSpec)).outputs;
    expect(grouped["client/effect.ts"]).toContain(
      "listByTokenPages: streamMethod(client.pets.listByTokenPages.bind(client.pets), 1),",
    );
    expect(grouped["client/effect.ts"]).toContain(
      "listByTokenItems: streamMethod(client.pets.listByTokenItems.bind(client.pets), 1),",
    );
    expect(grouped["client/react-query/hooks.ts"]).toContain("export function useInfinitePetsListByToken(");
    expect(grouped["client/react-query/hooks.ts"]).toContain("initialPageParam: params.token,");
    expect(grouped["client/core.ts"]).toContain(
      "spec.link ? resolveLink(config.baseUrl, spec.path) : resolveUrl(config.baseUrl, spec.path)",
    );
    const flat = (await nextjs({ "client-style": "flat" }).compile(pagingSpec)).outputs;
    expect(flat["hooks.ts"]).toContain("export function useInfiniteListByOffset(");
    expect(flat["hooks.ts"]).toContain("initialPageParam: vars.query?.offset ?? 0,");
    expect(flat["client.ts"]).toContain(
      "async *listByIndexPages(query: { page?: number } = {}, init?: RequestOptions): AsyncGenerator<ListByIndexResponse, void, undefined> {",
    );
    expect(flat["client.ts"]).toContain("function resolvePageLink(baseUrl: string, link: string): string {");
  });

  it("can be turned off", async () => {
    const { outputs } = await nextjs({ features: { paging: false } }).compile(pagingSpec);
    expect(outputs["client/pets.ts"]).not.toContain("Pages(");
    expect(outputs["client/core.ts"]).not.toContain("resolveLink");
    expect(outputs["client/react-query/hooks.ts"]).not.toContain("useInfinite");
  });
});

describe("paging helpers (runtime)", () => {
  for (const style of ["grouped", "flat"] as const) {
    it(`follows links, tokens, offsets and page indexes (${style})`, async () => {
      const target =
        style === "flat"
          ? { "client-style": "flat", features: { "react-query": false } }
          : { features: { "react-query": false, "server-actions": false } };
      const { outputs } = await nextjs(target).compile(pagingSpec);
      const root = write(style, outputs);
      const module = await import(pathToFileURL(join(root, style === "flat" ? "client.ts" : "client/index.ts")).href);
      const { calls, fetch } = stub();
      const client =
        style === "flat"
          ? new module.SClient({ baseUrl: "http://x/api", fetch })
          : module.createSClient({ baseUrl: "http://x/api", fetch }).pets;
      const flat = style === "flat";

      expect(
        ids(
          await collect(
            flat ? client.listByLinkItems({}, { "x-tenant": "t" }) : client.listByLinkItems({ tenant: "t" }),
          ),
        ),
      ).toEqual([1, 2, 3, 4]);
      expect(calls.splice(0)).toEqual([
        "GET /api/pets/links [t]",
        "GET /api/pets/links2?page=2 [t]",
        "GET /api/pets/links3 [t]",
      ]);

      const pages: { pets: { id: number }[] }[] = await collect(client.listByTokenPages({ limit: 1 }));
      expect(pages.map((p) => ids(p.pets))).toEqual([[1], [2], [3]]);
      expect(calls.splice(0)).toEqual([
        "GET /api/pets/tokens?limit=1",
        "GET /api/pets/tokens?limit=1&token=t1",
        "GET /api/pets/tokens?limit=1&token=t2",
      ]);

      await expect(collect(client.listByTokenItems({ token: "loop" }))).rejects.toThrow(
        "listByToken returned the continuation token loop twice",
      );
      calls.splice(0);

      expect(ids(await collect(client.listByOffsetItems({ limit: 2 })))).toEqual([1, 2, 3, 4, 5]);
      expect(calls.splice(0)).toEqual([
        "GET /api/pets/offset?limit=2&offset=0",
        "GET /api/pets/offset?limit=2&offset=2",
        "GET /api/pets/offset?limit=2&offset=4",
      ]);

      expect(ids(await collect(client.listByIndexItems()))).toEqual([0, 1, 10, 11]);
      expect(calls.splice(0)).toEqual([
        "GET /api/pets/index?page=0",
        "GET /api/pets/index?page=1",
        "GET /api/pets/index?page=2",
      ]);

      expect(
        ids(await collect(flat ? client.searchItems({ query: "q" }) : client.searchItems({ body: { query: "q" } }))),
      ).toEqual([1, 2]);
      expect(calls.splice(0)).toEqual([
        'POST /api/pets/search {"query":"q"}',
        'POST /api/pets/search {"query":"q","token":"s1"}',
      ]);
    }, 300_000);
  }
});
