import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Effect } from "effect";
import { afterAll, describe, expect, it, vi } from "vitest";
import { nextjsHelpers } from "../src/helpers.js";
import { nextjs, sseNextjs } from "./tester.js";
import { typecheck } from "./typecheck.js";

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-audit-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function write(sub: string, outputs: Record<string, string>): string {
  const root = join(dir, sub);
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe("Next.js client audit regression tests", () => {
  it("Sec 4.7: strips auth credentials and authorization/cookie headers on cross-origin nextLink, and fixes flat resolveAuth URL", async () => {
    const spec = `
      @service @useAuth(BearerAuth | ApiKeyAuth<ApiKeyLocation.header, "x-key">) namespace S;
      model Page { @pageItems items: string[]; @nextLink next?: url }
      @route("/items") interface Items {
        @list @get list(@cookie session?: string): Page;
      }
    `;
    const groupedOut = (await nextjs({}, { features: { zod: true } }).compile(spec)).outputs;
    const flatOut = (await nextjs({ "client-style": "flat" }, { features: { zod: true } }).compile(spec)).outputs;
    expect(typecheck(groupedOut, { types: ["node"] })).toBe("");
    expect(typecheck(flatOut, { types: ["node"] })).toBe("");

    const groupedRoot = write("sec47-grouped", groupedOut);
    const flatRoot = write("sec47-flat", flatOut);
    const groupedMod = await import(pathToFileURL(join(groupedRoot, "client/index.ts")).href);
    const flatMod = await import(pathToFileURL(join(flatRoot, "client.ts")).href);

    for (const [name, run] of [
      [
        "grouped",
        async (fetch: typeof globalThis.fetch) => {
          const api = groupedMod.createSClient({
            baseUrl: "https://api.example.com/v1",
            fetch,
            headers: { authorization: "Bearer default", cookie: "c=1" },
            auth: { BearerAuth: "secret-token" },
          });
          const pages = [];
          for await (const p of api.items.listPages({ session: "s1" })) pages.push(p);
          return pages;
        },
      ],
      [
        "flat",
        async (fetch: typeof globalThis.fetch) => {
          const api = new flatMod.SClient({
            baseUrl: "https://api.example.com/v1",
            fetch,
            headers: { authorization: "Bearer default", cookie: "c=1" },
            auth: { BearerAuth: "secret-token" },
          });
          const pages = [];
          for await (const p of api.listPages({ session: "s1" })) pages.push(p);
          return pages;
        },
      ],
    ] as const) {
      const seen: { url: string; auth: string | null; cookie: string | null }[] = [];
      const fetch = vi.fn(async (input: URL | string | Request, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const headers = new Headers(init?.headers);
        seen.push({ url, auth: headers.get("authorization"), cookie: headers.get("cookie") });
        if (url === "https://api.example.com/v1/items") {
          return new Response(JSON.stringify({ items: ["a"], next: "https://api.example.com/v1/items?p=2" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url === "https://api.example.com/v1/items?p=2") {
          return new Response(JSON.stringify({ items: ["b"], next: "https://evil.attacker.test/steal" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ items: ["c"] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof globalThis.fetch;

      const pages = await run(fetch);
      expect(pages, name).toHaveLength(3);
      // Same-origin initial + same-origin nextLink carry auth & cookie
      expect(seen[0], name).toEqual({
        url: "https://api.example.com/v1/items",
        auth: "Bearer secret-token",
        cookie: "c=1; session=s1",
      });
      expect(seen[1], name).toEqual({
        url: "https://api.example.com/v1/items?p=2",
        auth: "Bearer secret-token",
        cookie: "c=1; session=s1",
      });
      // Cross-origin nextLink MUST NOT carry auth or cookie headers
      expect(seen[2], name).toEqual({
        url: "https://evil.attacker.test/steal",
        auth: null,
        cookie: null,
      });
    }
  });

  it("Sec 4.9: escapes pathExpr literals, server-client env, and rejects invalid error-class", async () => {
    const escaped = nextjsHelpers.pathExpr({
      id: "S.G.op",
      name: "op",
      verb: "get",
      path: "/a`b${evil}/{id}",
      meta: {},
      params: [
        {
          name: "id",
          wireName: "id",
          location: "path",
          type: { text: "string", imports: [], schema: "z.string()", schemaImports: [] },
          optional: false,
          explode: false,
          constrained: false,
        },
      ],
      result: {
        kind: "single",
        type: { text: "void", imports: [], schema: "z.void()", schemaImports: [] },
        status: 204,
      },
      errors: [],
    });
    expect(escaped).toBe("`/a\\`b\\${evil}/${encodeURIComponent(String(params.id))}`");

    const { outputs } = await nextjs({
      "base-url-env": 'API_URL"); evil(); // */',
      features: { "server-actions": true },
    }).compile(`
      @service namespace S;
      @route("/x") interface X { @post go(): void; }
    `);
    const sc = outputs["client/actions/server-client.ts"];
    expect(sc).toContain('throw new Error("API_URL\\"); evil(); // */ is not set");');
    expect(sc).not.toContain("*/ unless");

    const [, diags] = await nextjs({ "client-style": "flat", "error-class": "123Bad; evil()" }).compileAndDiagnose(`
      @service namespace S;
      @route("/x") interface X { @get go(): void; }
    `);
    expect(diags.some((d) => d.code === "@abhigyakrishna/tspgen-ts-nextjs-client/invalid-error-class")).toBe(true);
  });

  it("Bug 4.1: flat Effect client optionsIndex accounts for header and cookie params so AbortSignal cancels fetch", async () => {
    const { outputs } = await nextjs({ "client-style": "flat", features: { effect: true } }).compile(`
      @service namespace S;
      @route("/items") interface Items {
        @get @route("/{id}") get(@path id: string, @header("x-t") t?: string, @cookie c?: string): { id: string };
      }
    `);
    // path(1) + body(0) + query(0) + header(1) + cookie(1) = 3
    expect(outputs["effect.ts"]).toContain("effectMethod(client.get.bind(client), 3)");
    expect(typecheck(outputs, { types: ["node"] })).toBe("");

    const root = write("bug41", outputs);
    const mod = await import(pathToFileURL(join(root, "effect.ts")).href);
    let capturedSignal: AbortSignal | null | undefined;
    const fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      capturedSignal = init?.signal;
      return new Response(JSON.stringify({ id: "1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof globalThis.fetch;
    const api = mod.createSEffectClient({ baseUrl: "https://api.example.com", fetch });
    const res = await Effect.runPromise(api.get("1", { "x-t": "hdr" }, { c: "ck" }));
    expect(res).toEqual({ id: "1" });
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
  });

  it("Bug 4.5: keyPart preserves Date values and useInfiniteQuery uses keyPart for bigint keys", async () => {
    const spec = `
      @service namespace S;
      model Page { @pageItems items: string[]; @continuationToken next?: string }
      @route("/events") interface Events {
        @list @get list(@query @continuationToken token?: string, @query after?: utcDateTime, @query minId?: int64): Page;
      }
    `;
    const grouped = (
      await nextjs(
        { features: { "react-query": true, hooks: true } },
        { features: { zod: true }, "date-type": "date", "big-numbers": "bigint" },
      ).compile(spec)
    ).outputs;
    const flat = (
      await nextjs(
        { "client-style": "flat", features: { "react-query": true, hooks: true } },
        { features: { zod: true }, "date-type": "date", "big-numbers": "bigint" },
      ).compile(spec)
    ).outputs;
    expect(typecheck(grouped, { types: ["node"] })).toBe("");
    expect(typecheck(flat, { types: ["node"] })).toBe("");
    expect(grouped["client/react-query/hooks.ts"]).toContain("keyPart(params)");
    expect(flat["hooks.ts"]).toContain("keyPart(vars)");

    const root = write("bug45", grouped);
    const queries = await import(pathToFileURL(join(root, "client/react-query/queries.ts")).href);
    const d1 = new Date("2024-01-01T00:00:00.000Z");
    const d2 = new Date("2025-01-01T00:00:00.000Z");
    const k1 = queries.sKeys.events.list({ after: d1, minId: 9007199254740993n });
    const k2 = queries.sKeys.events.list({ after: d2, minId: 9007199254740993n });
    expect(JSON.stringify(k1)).not.toBe(JSON.stringify(k2));
    expect(JSON.stringify(k1)).toContain("2024-01-01T00:00:00.000Z");
    expect(JSON.stringify(k1)).toContain("9007199254740993");
  });

  it("Bug 4.6: flat client imports union variant codec schemas, encodes constrained codec path params & SSE bodies, and Effect client works with big-numbers without zod", async () => {
    const spec = `
      using TypeSpec.Http.Streams;
      @service namespace S;
      model Item { id: int64; at: utcDateTime }
      model Alt { code: string; at: utcDateTime }
      @events union Ev { item: Item }
      @route("/items") interface Items {
        @get @route("/{id}") get(@path @encode(string) @minValue(1) id: int64): { @statusCode _: 200; @body item: Item } | { @statusCode _: 202; @body alt: Alt };
        @post @route("/stream") stream(@body item: Item): SSEStream<Ev>;
      }
    `;
    const flat = (
      await sseNextjs(
        { "client-style": "flat" },
        { features: { zod: true }, "date-type": "date", "big-numbers": "bigint" },
      ).compile(spec)
    ).outputs;
    expect(typecheck(flat, { types: ["node"] })).toBe("");
    // Constrained codec path param uses z.encode
    expect(flat["client.ts"]).toContain("z.encode(bigIntString.refine(");
    // SSE body passes exact -> z.encode
    expect(flat["client.ts"]).toContain("z.encode(z.lazy(() => ItemSchema), item)");

    const root = write("bug46-flat", flat);
    const mod = await import(pathToFileURL(join(root, "client.ts")).href);
    const fetch = vi.fn(
      async () =>
        new Response('{"id":9007199254740993,"at":"2024-01-01T00:00:00.000Z"}', {
          status: 200,
          headers: { "content-type": "application/JSON" },
        }),
    ) as unknown as typeof globalThis.fetch;
    const client = new mod.SClient({ baseUrl: "https://api.example.com", fetch });
    // Valid bigint path param works; out-of-bounds fails validation without calling fetch
    const ok = await client.get(5n);
    expect(ok.status).toBe(200);
    expect(ok.body.id).toBe(9007199254740993n);
    expect(ok.body.at).toBeInstanceOf(Date);
    await expect(client.get(0n)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);

    // Effect client with big-numbers: bigint and NO features.zod
    const effectOnlySpec = `
      @service namespace S;
      model Account { id: int64; balance: decimal }
      @route("/accounts") interface Accounts { @get get(): Account; }
    `;
    const effOut = (
      await nextjs({ features: { effect: true } }, { features: { effect: true }, "big-numbers": "bigint" }).compile(
        effectOnlySpec,
      )
    ).outputs;
    expect(typecheck(effOut, { types: ["node"] })).toBe("");
    const effRoot = write("bug46-effect", effOut);
    const effMod = await import(pathToFileURL(join(effRoot, "client/effect.ts")).href);
    const effFetch = vi.fn(
      async () =>
        new Response('{"id":9007199254740993,"balance":12.50}', {
          status: 200,
          headers: { "content-type": "application/JSON" },
        }),
    ) as unknown as typeof globalThis.fetch;
    const effClient = effMod.createSEffectClient({ baseUrl: "https://api.example.com", fetch: effFetch });
    const account = await Effect.runPromise(effClient.accounts.get());
    expect(account).toEqual({ id: 9007199254740993n, balance: "12.50" });
  });

  it("Sec 4.13(b) & Perf 4.2: clamps SSE retry delay and cleans up WebSocket abort listener on close", async () => {
    const spec = `
      using TypeSpec.Http.Streams;
      @service namespace S;
      @route("/s") interface Streams {
        @get @route("/sse") sse(): { @header contentType: "text/event-stream"; @body body: string };
        @TspGen.meta("typescript:ts-nextjs-client", #{ webSocket: true })
        @get @route("/ws") ws(): { @statusCode status: 101 };
      }
    `;
    const { outputs } = await sseNextjs({}, {}).compile(spec);
    expect(outputs["client/core.ts"]).toContain("Math.min(parsed, 2_147_483_647)");
    expect(outputs["client/core.ts"]).toContain("Math.max(1, Math.min(state.retry, maxDelay))");
    expect(outputs["client/core.ts"]).toContain('signal.removeEventListener("abort", onAbort)');

    const root = write("ws-abort", outputs);
    const core = await import(pathToFileURL(join(root, "client/core.ts")).href);
    const controller = new AbortController();
    const removeSpy = vi.spyOn(controller.signal, "removeEventListener");
    const listeners = new Map<string, () => void>();
    const fakeSocket = {
      close: vi.fn(),
      addEventListener: (ev: string, fn: () => void) => listeners.set(ev, fn),
    };
    core.closeOnAbort(fakeSocket, controller.signal);
    listeners.get("close")?.();
    expect(removeSpy).toHaveBeenCalledWith("abort", expect.any(Function));
  });
});
