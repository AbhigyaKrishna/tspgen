import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { versionedNextjs } from "./tester.js";

const spec = `
  @service @versioned(Versions) namespace Library;
  enum Versions { v1: "2024-01-01", v2: "2024-06-01" }
  model Book { id: int64; title: string }
  @route("/books") interface Books {
    @get list(@query limit?: int32): Book[];
    @get @route("{id}") get(@path id: int64, @header("x-api-version") version?: string): Book;
    @get @route("by-version") byVersion(@query("api-version") version?: string): Book[];
  }
`;

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const modules = new Map<string, Promise<any>>();

/** Generates, writes and imports one client style and api-version location once per run. */
function load(style: "grouped" | "flat", where: "header" | "query"): Promise<any> {
  const key = `${style}-${where}`;
  let found = modules.get(key);
  if (!found) {
    found = (async () => {
      const apiVersion = { in: where, name: where === "header" ? "X-Api-Version" : "api-version" };
      const options =
        style === "grouped"
          ? { "api-version": apiVersion, features: { "react-query": false, "server-actions": false, effect: true } }
          : { "api-version": apiVersion, "client-style": "flat", features: { "react-query": false, effect: true } };
      const { outputs } = await versionedNextjs(options).compile(spec);
      for (const [path, content] of Object.entries(outputs)) {
        mkdirSync(dirname(join(dir, key, path)), { recursive: true });
        writeFileSync(join(dir, key, path), content);
      }
      const url = (file: string) => pathToFileURL(join(dir, key, file)).href;
      return {
        client: await import(url(style === "grouped" ? "client/index.ts" : "client.ts")),
        effect: await import(url(style === "grouped" ? "client/effect.ts" : "effect.ts")),
      };
    })();
    modules.set(key, found);
  }
  return found;
}

beforeAll(async () => {
  await Promise.all([
    load("grouped", "header"),
    load("grouped", "query"),
    load("flat", "header"),
    load("flat", "query"),
  ]);
}, 600000);

const ok = () =>
  vi.fn(
    async (_url: URL | string, _init?: RequestInit) =>
      new Response("[]", { status: 200, headers: { "content-type": "application/json" } }),
  );
const call = (fetch: { mock: { calls: unknown[][] } }, i = 0) => {
  const [url, init] = fetch.mock.calls[i] as [URL | string, RequestInit];
  return { url: new URL(String(url)), headers: new Headers(init.headers) };
};

interface Api {
  list(): Promise<unknown>;
  get(id: number, version?: string): Promise<unknown>;
  byVersion(version?: string): Promise<unknown>;
}
type Create = (config: object) => Promise<Api>;

function creators(where: "header" | "query"): [string, Create][] {
  return [
    [
      "grouped",
      async (config) => {
        const books = (await load("grouped", where)).client.createLibraryClient({
          baseUrl: "http://x",
          ...config,
        }).books;
        return {
          list: () => books.list({}),
          get: (id, version) => books.get({ id, version }),
          byVersion: (version) => books.byVersion({ version }),
        };
      },
    ],
    [
      "flat",
      async (config) => {
        const client = new (await load("flat", where)).client.LibraryClient({ baseUrl: "http://x", ...config });
        return {
          list: () => client.list(),
          get: (id, version) => client.get(id, version === undefined ? {} : { "x-api-version": version }),
          byVersion: (version) => client.byVersion(version === undefined ? {} : { "api-version": version }),
        };
      },
    ],
  ];
}

describe.each(creators("header"))("%s client api-version header (runtime)", (_style, create) => {
  it("sends the generated version by default", async () => {
    const fetch = ok();
    await (await create({ fetch })).list();
    expect(call(fetch).headers.get("x-api-version")).toBe("2024-06-01");
    expect(call(fetch).url.search).toBe("");
  });

  it("can be replaced or switched off through the client config", async () => {
    const replaced = ok();
    await (await create({ fetch: replaced, apiVersion: "2024-01-01" })).list();
    expect(call(replaced).headers.get("x-api-version")).toBe("2024-01-01");
    const off = ok();
    await (await create({ fetch: off, apiVersion: false })).list();
    expect(call(off).headers.has("x-api-version")).toBe(false);
  });

  it("lets the operation's own header parameter win, without sending it twice", async () => {
    const fetch = ok();
    await (await create({ fetch })).get(1, "custom");
    expect(call(fetch).headers.get("x-api-version")).toBe("custom");
  });

  it("sends the version when the operation's header parameter is not set", async () => {
    const fetch = ok();
    await (await create({ fetch })).get(1);
    expect(call(fetch).headers.get("x-api-version")).toBe("2024-06-01");
  });

  it("sends the version over the client's static headers", async () => {
    const fetch = ok();
    const api = await create({ fetch, headers: { "x-api-version": "from-config" } });
    await api.list();
    expect(call(fetch).headers.get("x-api-version")).toBe("2024-06-01");
  });
});

describe.each(creators("query"))("%s client api-version query (runtime)", (_style, create) => {
  it("sends the generated version by default", async () => {
    const fetch = ok();
    await (await create({ fetch })).list();
    expect(call(fetch).url.searchParams.getAll("api-version")).toEqual(["2024-06-01"]);
    expect(call(fetch).headers.has("api-version")).toBe(false);
  });

  it("keeps the other query parameters and can be replaced or switched off", async () => {
    const replaced = ok();
    await (await create({ fetch: replaced, apiVersion: "2024-01-01" })).list();
    expect(call(replaced).url.searchParams.getAll("api-version")).toEqual(["2024-01-01"]);
    const off = ok();
    await (await create({ fetch: off, apiVersion: false })).list();
    expect(call(off).url.searchParams.has("api-version")).toBe(false);
  });

  it("does not add the parameter twice when the operation declares it", async () => {
    const fetch = ok();
    await (await create({ fetch })).byVersion("mine");
    expect(call(fetch).url.searchParams.getAll("api-version")).toEqual(["mine"]);
  });

  it("sends the version when the operation's parameter is not set", async () => {
    const fetch = ok();
    await (await create({ fetch })).byVersion();
    expect(call(fetch).url.searchParams.getAll("api-version")).toEqual(["2024-06-01"]);
  });
});

describe.each([["grouped"], ["flat"]] as const)("%s Effect client api-version (runtime)", (style) => {
  it("sends the version through the wrapped fetch client", async () => {
    const { client, effect } = await load(style, "header");
    const { Effect } = await import("effect");
    const fetch = ok();
    const config = { baseUrl: "http://x", fetch };
    const api = effect.createLibraryEffectClient(config);
    const list = style === "grouped" ? api.books.list({}) : api.list();
    await Effect.runPromise(list);
    expect(call(fetch).headers.get("x-api-version")).toBe("2024-06-01");
    expect(client).toBeDefined();
  });
});
