import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { nextjs } from "./tester.js";
import { typecheck } from "./typecheck.js";

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
let count = 0;

async function load(outputs: Record<string, string>, entry: string): Promise<Record<string, any>> {
  const root = join(dir, String(count++));
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return import(pathToFileURL(join(root, entry)).href);
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const quiet = { "react-query": false, "server-actions": false };
const styles = ["grouped", "flat"] as const;

function stub(respond: (url: URL, init: RequestInit, n: number) => Response | Promise<Response>) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const fetch = (async (input: URL | string, init: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    return respond(url, init, calls.length);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

/** The operations of a one-interface service, in either style. */
async function client(
  style: (typeof styles)[number],
  outputs: Record<string, string>,
  config: Record<string, unknown>,
): Promise<any> {
  const mod = await load(outputs, style === "flat" ? "client.ts" : "client/index.ts");
  const api = style === "flat" ? new mod["SClient"](config) : mod["createSClient"](config);
  return style === "flat" ? api : api.things;
}

describe.each(styles)("%s client: XML", (style) => {
  const spec = `
    @service namespace S;
    model Pet { @encodedName("application/xml", "pet-name") name: string; age: int32 }
    model Page { @pageItems pets: Pet[]; @continuationToken next?: string }
    @error model Bad { @statusCode _: 409; @header contentType: "application/xml"; @body body: Problem }
    model Problem { message: string }
    @route("/things") interface Things {
      @put put(@header contentType: "application/xml", @body pet: Pet): { @header contentType: "application/xml"; @body pet: Pet } | Bad;
      @list @get list(@query @continuationToken token?: string): { @header contentType: "application/xml"; @body page: Page };
    }
  `;

  it.each([{}, { zod: true }])("sends, reads and pages XML %j", async (features) => {
    const { outputs } = await nextjs({ "client-style": style, features: quiet }, { features }).compile(spec);
    expect(typecheck(outputs)).toBe("");
    const xml = { headers: { "content-type": "application/xml" } };
    const { calls, fetch } = stub((url, init) => {
      if (init.method === "PUT") {
        if (typeof init.body === "string" && init.body.includes("bad"))
          return new Response("<Problem><message>no</message></Problem>", { ...xml, status: 409 });
        return new Response("<Pet><pet-name>b</pet-name><age>2</age></Pet>", xml);
      }
      const last = url.searchParams.has("token");
      return new Response(
        `<Page><pets><Pet><pet-name>p</pet-name><age>${last ? 2 : 1}</age></Pet></pets>${last ? "" : "<next>t</next>"}</Page>`,
        xml,
      );
    });
    const api = await client(style, outputs, { baseUrl: "http://x", fetch });
    const put = (name: string) => {
      const pet = { name, age: 1 };
      return style === "flat"
        ? api.put(pet, { "Content-Type": "application/xml", "content-type": "application/xml" })
        : api.put({ contentType: "application/xml", pet });
    };
    expect(await put("a & b")).toEqual({ name: "b", age: 2 });
    expect(calls[0].init.body).toContain("<Pet><pet-name>a &amp; b</pet-name><age>1</age></Pet>");
    expect(new Headers(calls[0].init.headers).get("content-type")).toBe("application/xml");
    await expect(put("bad")).rejects.toMatchObject({ status: 409, body: { message: "no" } });
    const items: { age: number }[] = [];
    for await (const pet of api.listItems()) items.push(pet);
    expect(items.map((p) => p.age)).toEqual([1, 2]);
  });

  it("sends XML through the Effect client", async () => {
    const { outputs } = await nextjs(
      { "client-style": style, features: { ...quiet, effect: true } },
      { features: { effect: true } },
    ).compile(spec);
    expect(typecheck(outputs)).toBe("");
    const { calls, fetch } = stub(
      () =>
        new Response("<Pet><pet-name>b</pet-name><age>2</age></Pet>", {
          headers: { "content-type": "application/xml" },
        }),
    );
    const mod = await load(outputs, style === "flat" ? "effect.ts" : "client/index.ts");
    const api = mod["createSEffectClient"]({ baseUrl: "http://x", fetch });
    const pet = { name: "a", age: 1 };
    const task =
      style === "flat"
        ? api.put(pet, { "content-type": "application/xml" })
        : api.things.put({ contentType: "application/xml", pet });
    expect(await Effect.runPromise(task)).toEqual({ name: "b", age: 2 });
    expect(calls[0].init.body).toContain("<pet-name>a</pet-name>");
  });
});

describe.each(styles)("%s client: retry", (style) => {
  const spec = `
    @service namespace S;
    @route("/things") interface Things { @get get(): { ok: boolean }; @post post(): { ok: boolean }; }
  `;
  const fast = { maxRetries: 3, baseDelay: 1 };
  const compile = async () =>
    (await nextjs({ "client-style": style, features: { ...quiet, retry: true } }).compile(spec)).outputs;

  it("is off without the feature, and without the option", async () => {
    const { outputs } = await nextjs({ "client-style": style, features: quiet }).compile(spec);
    expect(Object.values(outputs).join("\n")).not.toContain("withRetry");
    const { calls, fetch } = stub(() => new Response(null, { status: 503 }));
    const api = await client(style, await compile(), { baseUrl: "http://x", fetch });
    await expect(api.get()).rejects.toMatchObject({ status: 503 });
    expect(calls).toHaveLength(1);
  });

  it("retries transient statuses and connection errors of idempotent verbs", async () => {
    const outputs = await compile();
    expect(typecheck(outputs)).toBe("");
    for (const status of [408, 429, 500, 502, 503, 504]) {
      const { calls, fetch } = stub((_u, _i, n) =>
        n === 1 ? new Response(null, { status }) : Response.json({ ok: true }),
      );
      const api = await client(style, outputs, { baseUrl: "http://x", fetch, retry: fast });
      expect(await api.get()).toEqual({ ok: true });
      expect(calls).toHaveLength(2);
    }
    const broken = stub((_u, _i, n) => {
      if (n === 1) throw new TypeError("fetch failed");
      return Response.json({ ok: true });
    });
    expect(
      await (await client(style, outputs, { baseUrl: "http://x", fetch: broken.fetch, retry: fast })).get(),
    ).toEqual({ ok: true });
    const always = stub(() => new Response(null, { status: 503 }));
    await expect(
      (await client(style, outputs, { baseUrl: "http://x", fetch: always.fetch, retry: fast })).get(),
    ).rejects.toMatchObject({ status: 503 });
    expect(always.calls).toHaveLength(4);
    const final = stub(() => new Response(null, { status: 404 }));
    await expect(
      (await client(style, outputs, { baseUrl: "http://x", fetch: final.fetch, retry: fast })).get(),
    ).rejects.toMatchObject({ status: 404 });
    expect(final.calls).toHaveLength(1);
  });

  it("honours Retry-After, unsafeMethods and cancellation", async () => {
    const outputs = await compile();
    const after = stub((_u, _i, n) =>
      n === 1 ? new Response(null, { status: 503, headers: { "retry-after": "1" } }) : Response.json({ ok: true }),
    );
    const started = Date.now();
    await (await client(style, outputs, { baseUrl: "http://x", fetch: after.fetch, retry: fast })).get();
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    const unsafe = stub((_u, _i, n) => (n === 1 ? new Response(null, { status: 503 }) : Response.json({ ok: true })));
    const api = await client(style, outputs, { baseUrl: "http://x", fetch: unsafe.fetch, retry: fast });
    await expect(api.post()).rejects.toMatchObject({ status: 503 });
    const eager = await client(style, outputs, {
      baseUrl: "http://x",
      fetch: unsafe.fetch,
      retry: { ...fast, unsafeMethods: true },
    });
    expect(await eager.post()).toEqual({ ok: true });
    const abort = new AbortController();
    const slow = stub(() => {
      setTimeout(() => abort.abort(), 20);
      return new Response(null, { status: 503 });
    });
    const waiting = await client(style, outputs, {
      baseUrl: "http://x",
      fetch: slow.fetch,
      retry: { maxRetries: 5, baseDelay: 10_000 },
    });
    const begun = Date.now();
    await expect(waiting.get({ signal: abort.signal })).rejects.toThrow();
    expect(Date.now() - begun).toBeLessThan(2000);
    expect(slow.calls).toHaveLength(1);
  });
});

it.each(styles)("%s client: never retries a one-shot body", async (style) => {
  const { outputs } = await nextjs(
    { "client-style": style, features: { ...quiet, retry: true } },
    { features: { "raw-streams": true } },
  ).compile(`
    @service namespace S;
    @route("/things") interface Things { @put put(@header contentType: "application/octet-stream", @body data: bytes): void; }
  `);
  const { calls, fetch } = stub(() => new Response(null, { status: 503 }));
  const api = await client(style, outputs, {
    baseUrl: "http://x",
    fetch,
    retry: { maxRetries: 2, baseDelay: 1, unsafeMethods: true },
  });
  const data = new ReadableStream({ start: (c) => c.close() });
  const put =
    style === "flat"
      ? api.put(data, { "content-type": "application/octet-stream" })
      : api.put({ contentType: "application/octet-stream", data });
  await expect(put).rejects.toMatchObject({ status: 503 });
  expect(calls).toHaveLength(1);
});

describe.each(styles)("%s client: server URL", (style) => {
  it("defaults to @server and lets an explicit base URL win", async () => {
    const { outputs } = await nextjs({ "client-style": style, features: quiet }).compile(`
      @service @server("https://{region}.example.com/{tenant}", "API", { region: "eu" | "us" = "eu", tenant: string }) namespace S;
      @route("/things") interface Things { @get get(): void; }
    `);
    expect(typecheck(outputs)).toBe("");
    const urls = await load(
      outputs,
      Object.keys(outputs).find((p) => p.includes("server-url"))!,
    );
    const url = urls["sServerUrl"];
    expect(url({ tenant: "t" })).toBe("https://eu.example.com/t");
    expect(url({ tenant: "t", region: "us" })).toBe("https://us.example.com/t");
    expect(() => url({})).toThrow(/tenant/);
    expect(() => url({ tenant: "t", region: "mars" })).toThrow(/region/);
    const explicit = stub(() => new Response(null, { status: 204 }));
    await (await client(style, outputs, { baseUrl: "http://x", fetch: explicit.fetch })).get();
    expect(explicit.calls[0].url.href).toBe("http://x/things");
  });
});

describe.each(styles)("%s client: paging", (style) => {
  const spec = `
    @service namespace S;
    model Page { @pageItems items: string[]; @nextLink next?: url; @prevLink prev?: url; @firstLink first?: url; @lastLink last?: url }
    @route("/things") interface Things {
      @list @get list(): Page;
      @list @get @route("/tokens") tokens(@query @continuationToken token?: string): { @pageItems items: string[]; @header("next-token") @continuationToken next?: string };
    }
  `;

  it("follows response-header tokens", async () => {
    const { outputs } = await nextjs({ "client-style": style, features: quiet }, { features: { zod: true } }).compile(
      spec,
    );
    expect(typecheck(outputs)).toBe("");
    expect(Object.values(outputs).join("\n")).not.toMatch(/listPrev|listFirst|listLast/);
    const { fetch } = stub((url) =>
      url.searchParams.has("token")
        ? Response.json({ items: ["b"] })
        : Response.json({ items: ["a"] }, { headers: { "next-token": "t" } }),
    );
    const api = await client(style, outputs, { baseUrl: "http://x", fetch });
    const items: string[] = [];
    for await (const item of api.tokensItems()) items.push(item);
    expect(items).toEqual(["a", "b"]);
  });

  it("page-links fetches the previous, first and last page", async () => {
    const { outputs } = await nextjs({ "client-style": style, features: { ...quiet, "page-links": true } }).compile(
      spec,
    );
    expect(typecheck(outputs)).toBe("");
    const { calls, fetch } = stub(() =>
      Response.json({
        items: [],
        prev: "http://x/things?p=1",
        first: "http://x/things?p=0",
        last: "http://x/things?p=9",
      }),
    );
    const api = await client(style, outputs, { baseUrl: "http://x", fetch });
    const page = await api.list();
    const names = Object.getOwnPropertyNames(Object.getPrototypeOf(api))
      .filter((n) => /^list(Prev|First|Last)/.test(n))
      .toSorted();
    expect(names).toHaveLength(3);
    for (const name of names) await api[name](page);
    expect(calls.slice(1).map((c) => c.url.search)).toEqual(["?p=0", "?p=9", "?p=1"]);
  });
});

it.each(styles)("%s client: head-as-boolean", async (style) => {
  const spec =
    '@service namespace S; @error model E { message: string } @route("/things") interface Things { @head has(): void | E; }';
  const off = await nextjs({ "client-style": style, features: quiet }).compile(spec);
  expect(Object.values(off.outputs).join("\n")).not.toContain("Promise<boolean>");
  const { outputs } = await nextjs({ "client-style": style, features: { ...quiet, "head-as-boolean": true } }).compile(
    spec,
  );
  expect(typecheck(outputs)).toBe("");
  let status = 200;
  const { fetch } = stub(() => new Response(null, { status }));
  const api = await client(style, outputs, { baseUrl: "http://x", fetch });
  expect(await api.has()).toBe(true);
  status = 404;
  expect(await api.has()).toBe(false);
  status = 500;
  await expect(api.has()).rejects.toMatchObject({ status: 500 });
});

it.each(styles)("%s client: reserved member names, shared routes and merge-patch", async (style) => {
  const { outputs } = await nextjs({ "client-style": style, features: quiet }).compile(`
    @service namespace S;
    model Pet { name: string }
    @route("/things") interface Things {
      @get @route("/c") constructor(): Pet;
      @patch patch(@header contentType: "application/merge-patch+json", @header("If-Match") etag: string, @body pet: Pet): void;
      @sharedRoute @get @route("/r") asText(@header accept: "text/plain"): { @header contentType: "text/plain"; @body text: string };
      @sharedRoute @get @route("/r") asJson(@header accept: "application/json"): Pet;
    }
  `);
  expect(typecheck(outputs)).toBe("");
  const { calls, fetch } = stub(() => Response.json({ name: "a" }));
  const api = await client(style, outputs, { baseUrl: "http://x", fetch });
  expect(await api["constructor_"]()).toEqual({ name: "a" });
  if (style === "flat")
    await api.patch(
      { name: "b" },
      {
        "content-type": "application/merge-patch+json",
        "Content-Type": "application/merge-patch+json",
        "If-Match": "e1",
      },
    );
  else await api.patch({ contentType: "application/merge-patch+json", etag: "e1", pet: { name: "b" } });
  const sent = new Headers(calls[1].init.headers);
  expect([sent.get("content-type"), sent.get("if-match"), calls[1].init.body]).toEqual([
    "application/merge-patch+json",
    "e1",
    '{"name":"b"}',
  ]);
  await (style === "flat" ? api.asJson({ accept: "application/json" }) : api.asJson({ accept: "application/json" }));
  expect(new Headers(calls[2].init.headers).get("accept")).toBe("application/json");
});

it.each(styles)("%s client: dates in JSON bodies go out in their declared form", async (style) => {
  const { outputs } = await nextjs(
    { "client-style": style, features: quiet },
    { features: { zod: true }, "date-type": "date" },
  ).compile(`
    @service namespace S;
    model When { @encode(DateTimeKnownEncoding.rfc7231) http: utcDateTime; @encode(DateTimeKnownEncoding.unixTimestamp, int32) unix: utcDateTime }
    @route("/things") interface Things { @put put(@body when: When): void; }
  `);
  expect(typecheck(outputs)).toBe("");
  const { calls, fetch } = stub(() => new Response(null, { status: 204 }));
  const api = await client(style, outputs, { baseUrl: "http://x", fetch });
  const when = { http: new Date(Date.UTC(1994, 10, 6, 8, 49, 37)), unix: new Date(1000) };
  await (style === "flat" ? api.put(when) : api.put({ when }));
  expect(JSON.parse(calls[0].init.body as string)).toEqual({ http: "Sun, 06 Nov 1994 08:49:37 GMT", unix: 1 });
});

it("flat client: qualified-names keeps same-named operations apart", async () => {
  const spec =
    '@service namespace S; @route("/a") interface A { @get get(): void; } @route("/b") interface B { @get get(): void; }';
  const { outputs } = await nextjs({ "client-style": "flat", features: { ...quiet, "qualified-names": true } }).compile(
    spec,
  );
  expect(typecheck(outputs)).toBe("");
  expect(await nextjs({ "client-style": "flat", features: quiet }).diagnose(spec)).not.toEqual([]);
});

it.each(styles)("%s client: package-files builds", async (style) => {
  const { outputs } = await nextjs(
    { "client-style": style },
    { features: { zod: true, "package-files": true } },
  ).compile('@service namespace S; model Pet { name: string } @route("/things") interface Things { @get get(): Pet; }');
  const pkg = JSON.parse(outputs["package.json"]) as Record<string, any>;
  expect(Object.keys(pkg["dependencies"])).toContain("zod");
  expect(Object.keys(pkg["peerDependencies"])).toEqual(["@tanstack/react-query", "react"]);
  const { compilerOptions } = JSON.parse(outputs["tsconfig.json"]) as { compilerOptions: Record<string, unknown> };
  const { rootDir: _, outDir: __, declaration: ___, ...options } = compilerOptions;
  expect(typecheck(outputs, options)).toBe("");
  expect(outputs[(pkg["main"] as string).replace("./dist/", "").replace(/js$/, "ts")]).toBeDefined();
});
