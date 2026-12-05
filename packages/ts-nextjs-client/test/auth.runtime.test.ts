import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { nextjs } from "./tester.js";

const spec = `
  @service @useAuth(BearerAuth) namespace Shop;
  model Key is ApiKeyAuth<ApiKeyLocation.query, "api-key">;
  model Session is ApiKeyAuth<ApiKeyLocation.cookie, "sid">;
  model Partner is ApiKeyAuth<ApiKeyLocation.header, "X-Partner">;
  @route("/items") interface Items {
    @get list(@query q?: string): string[];
    @post @useAuth(NoAuth) open(): void;
    @get @route("/basic") @useAuth(BasicAuth | Key | NoAuth) either(@query q?: string): void;
    @get @route("/both") @useAuth([Session, Partner]) both(): void;
    @get @route("/cookie") @useAuth(Session) cookie(@cookie theme?: string): void;
    #suppress "@abhigyakrishna/tspgen-core/auth-header-conflict" "the credential replacing the parameter is under test"
    @get @route("/dup") @useAuth(Key) dup(@query("api-key") apiKey?: string, @query q?: string): void;
    @get @route("/signed") @useAuth(Sig | BearerAuth) signed(): void;
  }
  #suppress "@abhigyakrishna/tspgen-core/unsupported-auth-scheme" "sent through customAuth under test"
  model Sig { type: AuthType.http; scheme: "Signature" }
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

type Call = [URL | string, RequestInit];
const ok = () =>
  vi.fn(async () => new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } }));
/** Answers with the given statuses in turn (the last one repeats). */
const statuses = (...codes: number[]) =>
  vi.fn(async () => {
    const status = codes.length > 1 ? codes.shift()! : codes[0];
    return new Response(JSON.stringify(status === 401 ? { message: "no" } : []), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
const sent = (fetch: ReturnType<typeof vi.fn>, i = 0) => {
  const [url, init] = fetch.mock.calls[i] as unknown as Call;
  return { url: String(url), headers: new Headers(init.headers) };
};

async function grouped() {
  const { outputs } = await nextjs({ features: { "react-query": false, "server-actions": false } }).compile(spec);
  const mod = await import(pathToFileURL(join(write("grouped", outputs), "client/index.ts")).href);
  return (fetch: typeof globalThis.fetch, auth?: object, headers?: Record<string, string>, extra: object = {}) =>
    mod.createShopClient({ baseUrl: "http://x", fetch, auth, headers, ...extra }).items;
}

async function flat() {
  const { outputs } = await nextjs({ "client-style": "flat" }).compile(spec.replace("@cookie theme?: string", ""));
  const mod = await import(pathToFileURL(join(write("flat", outputs), "client.ts")).href);
  return (fetch: typeof globalThis.fetch, auth?: object, headers?: Record<string, string>, extra: object = {}) =>
    new mod.ShopClient({ baseUrl: "http://x", fetch, auth, headers, ...extra });
}

// Both styles take query parameters as one object.
const query = (q: string) => [{ q }];

describe.each([
  ["grouped", grouped],
  ["flat", flat],
])("%s client auth (runtime)", (style, load) => {
  it("sends a bearer token from an async provider, over config headers", async () => {
    const client = await load();
    const fetch = ok();
    await client(fetch, { BearerAuth: async () => "tok" }, { authorization: "old", "x-other": "1" }).list(
      ...query("a b"),
    );
    const { url, headers } = sent(fetch);
    expect(url).toBe("http://x/items?q=a+b");
    expect(headers.get("authorization")).toBe("Bearer tok");
    expect(headers.get("x-other")).toBe("1");
  });

  it("sends nothing without providers, for NoAuth operations, or when a provider returns undefined", async () => {
    const client = await load();
    const fetch = ok();
    await client(fetch).list();
    await client(fetch, { BearerAuth: () => "tok" }).open();
    await client(fetch, { BearerAuth: () => undefined }).list();
    for (let i = 0; i < 3; i++) expect(sent(fetch, i).headers.has("authorization")).toBe(false);
  });

  it("picks the first satisfied alternative: basic (UTF-8), else an API key merged into the query", async () => {
    const client = await load();
    const fetch = ok();
    await client(fetch, { BasicAuth: () => ({ username: "ü", password: "p:w" }), Key: () => "k" }).either(
      ...query("x"),
    );
    await client(fetch, { BasicAuth: () => undefined, Key: async () => "k&1" }).either(...query("x"));
    await client(fetch, {}).either();
    expect(sent(fetch, 0).headers.get("authorization")).toBe(`Basic ${Buffer.from("ü:p:w").toString("base64")}`);
    expect(sent(fetch, 0).url).toBe("http://x/items/basic?q=x");
    expect(sent(fetch, 1).headers.has("authorization")).toBe(false);
    expect(sent(fetch, 1).url).toBe("http://x/items/basic?q=x&api-key=k%261");
    expect(sent(fetch, 2).url).toBe("http://x/items/basic");
  });

  it("sends every scheme of an alternative, only when all are provided, asking each provider once", async () => {
    const client = await load();
    const fetch = ok();
    const session = vi.fn(() => "s 1");
    await client(fetch, { Session: session, Partner: () => "p" }, { cookie: "a=b" }).both();
    await client(fetch, { Session: () => "s" }).both();
    expect(session).toHaveBeenCalledTimes(1);
    expect(sent(fetch, 0).headers.get("x-partner")).toBe("p");
    expect(sent(fetch, 0).headers.get("cookie")).toBe("a=b; sid=s%201");
    expect(sent(fetch, 1).headers.has("cookie")).toBe(false);
    expect(sent(fetch, 1).headers.has("x-partner")).toBe(false);
  });

  it("replaces a query parameter named like the API key, keeping the others", async () => {
    const client = await load();
    const fetch = ok();
    // Grouped params use the parameter name, the flat query object the wire name.
    await client(fetch, { Key: () => "k" }).dup(
      style === "grouped" ? { apiKey: "old", q: "x" } : { "api-key": "old", q: "x" },
    );
    expect(sent(fetch).url).toBe("http://x/items/dup?api-key=k&q=x");
  });

  it("treats empty-string credentials as absent, trying the next alternative", async () => {
    const client = await load();
    const fetch = ok();
    await client(fetch, { BearerAuth: () => "" }).list();
    await client(fetch, { BasicAuth: () => undefined, Key: async () => "" }).either();
    await client(fetch, { Session: () => "", Partner: () => "p" }).both();
    await client(fetch, { BasicAuth: () => undefined, Key: () => "k" }).either();
    expect(sent(fetch, 0).headers.has("authorization")).toBe(false);
    expect(sent(fetch, 1).url).toBe("http://x/items/basic");
    expect(sent(fetch, 2).headers.has("x-partner")).toBe(false);
    expect(sent(fetch, 2).headers.has("cookie")).toBe(false);
    expect(sent(fetch, 3).url).toBe("http://x/items/basic?api-key=k");
  });

  it("ignores inherited object keys as providers", async () => {
    const client = await load();
    const fetch = ok();
    await client(fetch, Object.create({ BearerAuth: () => "inherited" })).list();
    expect(sent(fetch).headers.has("authorization")).toBe(false);
  });

  it("takes static credentials as well as providers", async () => {
    const client = await load();
    const fetch = ok();
    await client(fetch, { BearerAuth: "static" }).list();
    await client(fetch, { BasicAuth: { username: "u", password: "p" } }).either();
    await client(fetch, { BasicAuth: undefined, Key: "k" }).either();
    expect(sent(fetch, 0).headers.get("authorization")).toBe("Bearer static");
    expect(sent(fetch, 1).headers.get("authorization")).toBe(`Basic ${Buffer.from("u:p").toString("base64")}`);
    expect(sent(fetch, 2).url).toBe("http://x/items/basic?api-key=k");
  });

  it("calls a provider for every request", async () => {
    const client = await load();
    const fetch = ok();
    let n = 0;
    const token = vi.fn(async () => `t${++n}`);
    const api = client(fetch, { BearerAuth: token });
    await api.list();
    await api.list();
    expect(token).toHaveBeenCalledTimes(2);
    expect(sent(fetch, 0).headers.get("authorization")).toBe("Bearer t1");
    expect(sent(fetch, 1).headers.get("authorization")).toBe("Bearer t2");
  });

  it("on a 401 calls onUnauthorized once, then retries once with fresh credentials", async () => {
    const client = await load();
    const fetch = statuses(401, 200);
    let token = "old";
    const onUnauthorized = vi.fn(
      async (context: { response: Response; method: string; url: string; schemes: string[] }) => {
        expect(context.response.status).toBe(401);
        expect(context).toMatchObject({ method: "GET", url: "http://x/items", schemes: ["BearerAuth"] });
        token = "new";
      },
    );
    await client(fetch, { BearerAuth: () => token }, {}, { onUnauthorized }).list();
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sent(fetch, 0).headers.get("authorization")).toBe("Bearer old");
    expect(sent(fetch, 1).headers.get("authorization")).toBe("Bearer new");
  });

  it("retries at most once, and not when onUnauthorized resolves false or the operation needs no auth", async () => {
    const client = await load();
    const always = statuses(401);
    const onUnauthorized = vi.fn(() => true);
    await expect(client(always, { BearerAuth: () => "t" }, {}, { onUnauthorized }).list()).rejects.toMatchObject({
      status: 401,
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(always).toHaveBeenCalledTimes(2);

    const refused = statuses(401);
    await expect(
      client(refused, { BearerAuth: () => "t" }, {}, { onUnauthorized: () => false }).list(),
    ).rejects.toMatchObject({ status: 401 });
    expect(refused).toHaveBeenCalledTimes(1);

    const open = statuses(401);
    const unused = vi.fn();
    await expect(client(open, { BearerAuth: () => "t" }, {}, { onUnauthorized: unused }).open()).rejects.toMatchObject({
      status: 401,
    });
    expect(unused).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("sends a custom scheme through customAuth, falling back to the next alternative when it has none", async () => {
    const client = await load();
    const fetch = ok();
    const customAuth = vi.fn(
      (scheme: string, request: { method: string; url: string; headers: Headers; query: URLSearchParams }) => {
        request.headers.set("authorization", `Signature ${scheme} ${request.method} ${request.url}`);
        request.query.set("sig", "1");
      },
    );
    await client(fetch, { BearerAuth: () => "tok" }, {}, { customAuth }).signed();
    expect(customAuth).toHaveBeenCalledTimes(1);
    expect(sent(fetch, 0).headers.get("authorization")).toBe("Signature Sig GET http://x/items/signed");
    expect(sent(fetch, 0).url).toBe("http://x/items/signed?sig=1");
    await client(fetch, { BearerAuth: () => "tok" }, {}, { customAuth: async () => false }).signed();
    await client(fetch, { BearerAuth: () => "tok" }).signed();
    expect(sent(fetch, 1).headers.get("authorization")).toBe("Bearer tok");
    expect(sent(fetch, 1).url).toBe("http://x/items/signed");
    expect(sent(fetch, 2).headers.get("authorization")).toBe("Bearer tok");
  });

  it("lets per-call headers override credentials, which override config headers", async () => {
    const client = await load();
    const fetch = ok();
    await client(fetch, { BearerAuth: () => "tok" }, { authorization: "config" }).list(
      {},
      { headers: { Authorization: "Bearer mine" } },
    );
    await client(fetch, { BearerAuth: () => "tok" }, { authorization: "config" }).list();
    expect(sent(fetch, 0).headers.get("authorization")).toBe("Bearer mine");
    expect(sent(fetch, 1).headers.get("authorization")).toBe("Bearer tok");
  });
});

describe("grouped client auth (runtime)", () => {
  it("lets per-call headers override generated credentials", async () => {
    const client = await grouped();
    const fetch = ok();
    await client(fetch, { BearerAuth: () => "tok" }, { authorization: "config" }).list(
      {},
      { headers: { Authorization: "Bearer mine" } },
    );
    await client(fetch, { Session: () => "s", Partner: () => "p" }).both({ headers: { "x-partner": "call" } });
    expect(sent(fetch, 0).headers.get("authorization")).toBe("Bearer mine");
    expect(sent(fetch, 1).headers.get("x-partner")).toBe("call");
  });

  it("merges an API key cookie with cookie parameters into one header", async () => {
    const client = await grouped();
    const fetch = ok();
    await client(fetch, { Session: () => "s" }).cookie({ theme: "dark" });
    expect(sent(fetch).headers.get("cookie")).toBe("theme=dark; sid=s");
  });
});
