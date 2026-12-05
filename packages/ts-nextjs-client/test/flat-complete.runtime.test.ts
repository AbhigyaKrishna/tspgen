import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { nextjs } from "./tester.js";
import { typecheck } from "./typecheck.js";

const spec = `
  @service namespace Shop;
  model Pet { name: string; born: utcDateTime }
  @route("/pets") interface Pets {
    @get get(@path id: string, @header("x-trace") trace: string, @header @encode(DateTimeKnownEncoding.rfc7231) since?: utcDateTime, @cookie session?: string, @query limit?: int32): Pet;
    @post create(@body pet: Pet):
      | { @statusCode _: 201; @header location: string; @header("x-count") count?: int32; @body pet: Pet }
      | { @statusCode _: 200; @body pet: Pet };
    @get @route("/count") count(): { @header contentType: "text/plain"; @body body: int32 };
    @put @route("/note") note(@header contentType: "text/plain", @body note: string): void;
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

function stub(respond: (url: URL, init: RequestInit) => Response) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const fetch = (async (input: URL | string, init: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    return respond(url, init);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

describe("flat client: headers, cookies, result unions and text bodies", () => {
  it("type-checks with React Query, zod and dates", async () => {
    for (const options of [{}, { features: { zod: true } }, { features: { zod: true }, "date-type": "date" }]) {
      const { outputs } = await nextjs({ "client-style": "flat" }, options).compile(spec);
      expect(typecheck(outputs, { exactOptionalPropertyTypes: true, jsx: "react-jsx" })).toBe("");
      expect(outputs["queries.ts"]).toContain('headers: { "x-trace": string; since?:');
    }
  });

  it("sends header and cookie parameters, reads unions and text", async () => {
    const { outputs } = await nextjs(
      { "client-style": "flat", features: { "react-query": false } },
      { layout: "single-file", features: { zod: true }, "date-type": "date" },
    ).compile(spec);
    const module = await import(pathToFileURL(join(write("flat", outputs), "client.ts")).href);
    const born = "2025-01-01T00:00:00.000Z";
    const { calls, fetch } = stub((url, init) => {
      if (url.pathname === "/pets/count") return new Response("42", { headers: { "content-type": "text/plain" } });
      if (url.pathname === "/pets/note") return new Response(null, { status: 204 });
      if (init.method === "POST")
        return Response.json({ name: "rex", born }, { status: 201, headers: { location: "/pets/1", "x-count": "3" } });
      return Response.json({ name: "rex", born });
    });
    const api = new module.ShopClient({ baseUrl: "http://x", fetch, headers: { "x-trace": "client" } });
    const since = new Date(Date.UTC(1994, 10, 6, 8, 49, 37));
    const pet = await api.get("1", { limit: 2 }, { "x-trace": "t", since }, { session: "s 1" });
    expect(pet.born).toBeInstanceOf(Date);
    const sent = new Headers(calls[0].init.headers);
    expect(sent.get("x-trace")).toBe("t");
    expect(sent.get("since")).toBe("Sun, 06 Nov 1994 08:49:37 GMT");
    expect(sent.get("cookie")).toBe("session=s%201");
    expect(calls[0].url.search).toBe("?limit=2");
    const created = await api.create({ name: "rex", born: new Date(born) });
    expect(created.status).toBe(201);
    expect(created.headers).toEqual({ location: "/pets/1", count: 3 });
    expect(created.body.born).toBeInstanceOf(Date);
    expect(await api.count()).toBe(42);
    await api.note("hello", { "content-type": "text/plain" });
    expect(calls.at(-1)!.init.body).toBe("hello");
    expect(new Headers(calls.at(-1)!.init.headers).get("content-type")).toBe("text/plain");
  });
});
