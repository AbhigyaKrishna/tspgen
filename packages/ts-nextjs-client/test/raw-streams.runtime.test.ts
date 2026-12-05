import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { sseNextjs } from "./tester.js";
import { typecheck } from "./typecheck.js";

const spec = `
  @service namespace Raw;
  @route("/raw") interface Streams {
    @get @route("/bytes") binary(): TypeSpec.Http.Streams.HttpStream<bytes, "application/octet-stream", bytes>;
    @get @route("/utf16") utf16(): TypeSpec.Http.Streams.HttpStream<string, "text/plain; charset=UTF-16">;
    @post @route("/bytes") upload(...TypeSpec.Http.Streams.HttpStream<bytes, "application/octet-stream", bytes>): { count: int32 };
    @post @route("/text") uploadText(...TypeSpec.Http.Streams.HttpStream<string, "text/plain; charset=UTF-16LE">): { count: int32 };
    @get @route("/metadata") withHeaders():
      | { @statusCode status: 206; @header trace: string; ...TypeSpec.Http.Streams.HttpStream<bytes, "application/octet-stream", bytes> }
      | { @statusCode status: 204 };
  }
`;
const flatSpec = spec.replace(/    @get @route\("\/metadata"\)[\s\S]*?204 };\n/, "");

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function write(sub: string, outputs: Record<string, string>): string {
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, sub, path)), { recursive: true });
    writeFileSync(join(dir, sub, path), content);
  }
  return join(dir, sub);
}

function stub(respond: (url: URL, init: RequestInit & { duplex?: string }) => Response | Promise<Response>) {
  const calls: { url: URL; init: RequestInit & { duplex?: string } }[] = [];
  const fetch = (async (input: URL | string, init: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    return respond(url, init);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

function chunked(parts: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      for (const p of parts) c.enqueue(p);
      c.close();
    },
  });
}

const responder = async (url: URL, init: RequestInit) => {
  if (url.pathname === "/raw/bytes" && init.method === "GET")
    return new Response(chunked([new Uint8Array([1, 2]), new Uint8Array([3])]));
  // "hé" as UTF-16BE with a BOM, split inside a code unit
  if (url.pathname === "/raw/utf16")
    return new Response(chunked([new Uint8Array([0xfe, 0xff, 0x00]), new Uint8Array([0x68, 0x00, 0xe9])]), {
      headers: { "content-type": "text/plain; charset=UTF-16" },
    });
  if (url.pathname === "/raw/metadata")
    return new Response(chunked([new Uint8Array([9])]), { status: 206, headers: { trace: "t" } });
  const bytes = new Uint8Array(await new Response(init.body as ReadableStream).arrayBuffer());
  return Response.json({
    count: url.pathname.endsWith("/text") ? new TextDecoder("utf-16le").decode(bytes).length : bytes.length,
  });
};

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

describe("raw streams (features.raw-streams)", () => {
  it("are opt-in", async () => {
    const [{ outputs }] = await sseNextjs({
      features: { "react-query": false, "server-actions": false },
    }).compileAndDiagnose(spec);
    expect(outputs["client/streams.ts"]).not.toContain("streamBytes");
  });

  it("type-check in both styles", async () => {
    for (const [target, source] of [
      [{}, spec],
      [{ "client-style": "flat" }, flatSpec],
    ] as const) {
      const { outputs } = await sseNextjs(
        { ...target, features: { effect: true } },
        { features: { "raw-streams": true, zod: true } },
      ).compile(source);
      expect(typecheck(outputs, { exactOptionalPropertyTypes: true, types: ["node"] })).toBe("");
    }
  });

  it("streams chunks both ways in the grouped client", async () => {
    const { outputs } = await sseNextjs(
      { features: { "react-query": false, "server-actions": false } },
      { features: { "raw-streams": true } },
    ).compile(spec);
    const module = await import(pathToFileURL(join(write("grouped", outputs), "client/index.ts")).href);
    const { calls, fetch } = stub(responder);
    const api = module.createRawClient({ baseUrl: "http://x", fetch });
    expect(await collect(api.streams.binary())).toEqual([new Uint8Array([1, 2]), new Uint8Array([3])]);
    expect((await collect(api.streams.utf16())).join("")).toBe("hé");
    expect(await api.streams.upload({ body: [new Uint8Array([1]), new Uint8Array([2, 3])] })).toEqual({ count: 3 });
    expect(calls.at(-1)!.init.duplex).toBe("half");
    async function* text() {
      yield "ab";
      yield "c";
    }
    expect(await api.streams.uploadText({ body: text() })).toEqual({ count: 3 });
    expect(new Headers(calls.at(-1)!.init.headers).get("content-type")).toBe("text/plain; charset=UTF-16LE");
    const meta = await api.streams.withHeaders();
    expect(meta.status).toBe(206);
    expect(meta.headers.trace).toBe("t");
    expect(await collect(meta.body)).toEqual([new Uint8Array([9])]);
  });

  it("streams chunks in the flat client", async () => {
    const { outputs } = await sseNextjs(
      { "client-style": "flat", features: { "react-query": false } },
      { features: { "raw-streams": true }, layout: "single-file" },
    ).compile(flatSpec);
    const module = await import(pathToFileURL(join(write("flat", outputs), "client.ts")).href);
    const { fetch } = stub(responder);
    const api = new module.RawClient({ baseUrl: "http://x", fetch });
    expect(await collect(api.binary())).toEqual([new Uint8Array([1, 2]), new Uint8Array([3])]);
    expect((await collect(api.utf16())).join("")).toBe("hé");
    expect(
      await api.upload(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array([5]));
            c.close();
          },
        }),
      ),
    ).toEqual({ count: 1 });
  });
});
