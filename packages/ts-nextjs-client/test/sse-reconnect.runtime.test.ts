import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sseNextjs } from "./tester.js";

const spec = `
  @service namespace Chat;
  @error model Oops { code: string }
  @events union ChannelEvents {
    @Events.contentType("text/plain") count: int32,
    @Events.contentType("text/plain") @terminalEvent "[done]",
  }
  @route("/feed") interface Feed {
    @get watch(@query room: string): SSEStream<ChannelEvents> | Oops;
    @post @route("/post") publish(): SSEStream<ChannelEvents>;
    @get @route("/raw") raw(): { @header contentType: "text/event-stream"; @body body: string };
  }
`;

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function write(sub: string, outputs: Record<string, string>): Promise<string> {
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, sub, path)), { recursive: true });
    writeFileSync(join(dir, sub, path), content);
  }
  return join(dir, sub);
}

let grouped: any;
let flat: any;

beforeAll(async () => {
  const g = await sseNextjs(
    { features: { "react-query": false, "server-actions": false, effect: true } },
    { features: { zod: true } },
  ).compile(spec);
  grouped = await import(pathToFileURL(join(await write("grouped", g.outputs), "client/index.ts")).href);
  const f = await sseNextjs({ "client-style": "flat" }, { layout: "single-file" }).compile(spec);
  flat = await import(pathToFileURL(join(await write("flat", f.outputs), "client.ts")).href);
}, 120_000);

const encoder = new TextEncoder();
const sse = (text: string, status = 200) =>
  new Response(text, { status, headers: { "content-type": "text/event-stream" } });

/** A body that sends `text` and then fails like a dropped connection. */
function dropping(text: string): Response {
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      // Erroring a stream discards queued chunks: fail only once the text was read.
      if (sent) return controller.error(new TypeError("terminated"));
      sent = true;
      controller.enqueue(encoder.encode(text));
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}

const lastEventIds = (fetch: ReturnType<typeof vi.fn>) =>
  (fetch.mock.calls as unknown as [unknown, RequestInit][]).map(([, init]) =>
    new Headers(init.headers).get("last-event-id"),
  );

// A server retry of 1 ms against a 60 s backoff: a test that ignored retry: would time out.
const FAST = { initialDelayMs: 60_000, maxDelayMs: 60_000 };

describe.each([
  ["grouped", () => (options: object) => grouped.createChatClient({ baseUrl: "http://x", ...options }).feed],
  ["flat", () => (options: object) => new flat.ChatClient({ baseUrl: "http://x", ...options })],
] as const)("%s client reconnection (runtime)", (_name, factory) => {
  const client = (options: object) => factory()(options);

  it("does not reconnect without sseReconnect: the stream ends with its connection", async () => {
    const fetch = vi.fn(async () => sse("id: 1\nevent: count\ndata: 1\n\n"));
    expect(await collect(client({ fetch }).watch({ room: "a" }))).toEqual([{ event: "count", data: 1 }]);
    expect(fetch).toHaveBeenCalledTimes(1);
    const dropped = vi.fn(async () => dropping("event: count\ndata: 1\n\n"));
    await expect(collect(client({ fetch: dropped }).watch({ room: "a" }))).rejects.toThrow("terminated");
    expect(dropped).toHaveBeenCalledTimes(1);
  });

  it("reconnects a stream that ends before its terminal event with Last-Event-ID, after the server's retry", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        sse("retry: 1\nid: 5\nevent: count\ndata: 1\n\n: an id-only event moves the last id\nid: 6\n\n"),
      )
      .mockResolvedValueOnce(dropping("id: 7\nevent: count\ndata: 2\n\nid: 8\nevent: count\ndata: 99"))
      .mockResolvedValueOnce(sse("event: count\ndata: 3\n\ndata: [done]\n\nevent: count\ndata: 4\n\n"));
    const events = await collect(client({ fetch, sseReconnect: FAST }).watch({ room: "a" }));
    expect(events).toEqual([
      { event: "count", data: 1 },
      { event: "count", data: 2 },
      { event: "count", data: 3 },
      { event: "message", data: "[done]" },
    ]);
    expect(lastEventIds(fetch)).toEqual([null, "6", "7"]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("keeps a caller's Last-Event-ID on the first request and replaces it on reconnects", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(sse("retry: 1\nid: 2\nevent: count\ndata: 2\n\n"))
      .mockResolvedValueOnce(sse("data: [done]\n\n"));
    await collect(client({ fetch, sseReconnect: FAST }).watch({ room: "a" }, { headers: { "last-event-id": "1" } }));
    expect(lastEventIds(fetch)).toEqual(["1", "2"]);
  });

  it("does not reconnect after a terminal event or a 204", async () => {
    const terminal = vi.fn(async () => sse("retry: 1\nevent: count\ndata: 1\n\ndata: [done]\n\n"));
    expect(await collect(client({ fetch: terminal, sseReconnect: FAST }).watch({ room: "a" }))).toHaveLength(2);
    expect(terminal).toHaveBeenCalledTimes(1);
    const noContent = vi.fn(async () => new Response(null, { status: 204 }));
    expect(await collect(client({ fetch: noContent, sseReconnect: FAST }).watch({ room: "a" }))).toEqual([]);
    expect(noContent).toHaveBeenCalledTimes(1);
  });

  it("retries 5xx responses and network failures, but throws a 4xx at once", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(sse("retry: 1\nid: 1\nevent: count\ndata: 1\n\n"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "busy" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "gone" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      );
    const error = await collect(client({ fetch, sseReconnect: FAST }).watch({ room: "a" })).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 404 });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(lastEventIds(fetch)).toEqual([null, "1", "1", "1"]);
  });

  it("gives up after maxAttempts consecutive failures, rethrowing the last one", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(sse("retry: 1\nevent: count\ndata: 1\n\n"))
      .mockRejectedValue(new TypeError("fetch failed"));
    const seen: unknown[] = [];
    const run = (async () => {
      for await (const event of client({ fetch, sseReconnect: { ...FAST, maxAttempts: 2 } }).watch({ room: "a" }))
        seen.push(event);
    })();
    await expect(run).rejects.toThrow("fetch failed");
    expect(seen).toEqual([{ event: "count", data: 1 }]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("backs off from initialDelayMs without a server retry", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(sse("event: count\ndata: 1\n\n"))
      .mockResolvedValueOnce(sse("data: [done]\n\n"));
    const started = Date.now();
    await collect(client({ fetch, sseReconnect: { initialDelayMs: 50 } }).watch({ room: "a" }));
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("reconnects POST streams only with allowUnsafeMethods", async () => {
    const once = () =>
      vi
        .fn()
        .mockResolvedValueOnce(sse("retry: 1\nid: 1\nevent: count\ndata: 1\n\n"))
        .mockResolvedValueOnce(sse("data: [done]\n\n"));
    const safe = once();
    expect(await collect(client({ fetch: safe, sseReconnect: FAST }).publish())).toHaveLength(1);
    expect(safe).toHaveBeenCalledTimes(1);
    const unsafe = once();
    expect(
      await collect(client({ fetch: unsafe, sseReconnect: { ...FAST, allowUnsafeMethods: true } }).publish()),
    ).toHaveLength(2);
    expect(unsafe).toHaveBeenCalledTimes(2);
    expect(lastEventIds(unsafe)).toEqual([null, "1"]);
  });

  it("stops waiting to reconnect when the signal aborts", async () => {
    const fetch = vi.fn(async () => sse("event: count\ndata: 1\n\n"));
    const controller = new AbortController();
    const run = (async () => {
      for await (const _ of client({ fetch, sseReconnect: { initialDelayMs: 60_000 } }).watch(
        { room: "a" },
        { signal: controller.signal },
      )) {
        setTimeout(() => controller.abort(new Error("stop")), 10);
      }
    })();
    await expect(run).rejects.toThrow("stop");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reports untyped messages' retry and id", async () => {
    const fetch = vi.fn(async () => sse("retry: 250\nid: 9\ndata: a\n\ndata: b\n\nretry: x\ndata: c\n\n"));
    expect(await collect(client({ fetch }).raw())).toEqual([
      { data: "a", id: "9", retry: 250 },
      { data: "b", id: "9" },
      { data: "c", id: "9" },
    ]);
  });
});

describe("Effect Streams reconnect through the fetch client (runtime)", () => {
  it("re-opens the stream with Last-Event-ID", async () => {
    const { Effect, Stream } = await import("effect");
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(dropping("retry: 1\nid: 3\nevent: count\ndata: 1\n\n"))
      .mockResolvedValueOnce(sse("data: [done]\n\n"));
    const client = grouped.createChatEffectClient({ baseUrl: "http://x", fetch, sseReconnect: FAST });
    const events = await Effect.runPromise(Effect.scoped(Stream.runCollect(client.feed.watch({ room: "a" }))));
    expect([...events]).toEqual([
      { event: "count", data: 1 },
      { event: "message", data: "[done]" },
    ]);
    expect(lastEventIds(fetch)).toEqual([null, "3"]);
  });
});

describe("reconnecting to a real server that drops the connection (runtime)", () => {
  it("resumes after the last event id over HTTP", async () => {
    const seen: (string | undefined)[] = [];
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const last = req.headers["last-event-id"];
      seen.push(typeof last === "string" ? last : undefined);
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (last === undefined) {
        res.write("retry: 5\nid: 1\nevent: count\ndata: 1\n\n");
        // Drop the connection mid-stream.
        setTimeout(() => res.socket?.destroy(), 20);
        return;
      }
      res.end(`event: count\ndata: ${Number(last) + 1}\n\ndata: [done]\n\n`);
    });
    server.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    try {
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const api = grouped.createChatClient({ baseUrl, sseReconnect: FAST });
      expect(await collect(api.feed.watch({ room: "a" }))).toEqual([
        { event: "count", data: 1 },
        { event: "count", data: 2 },
        { event: "message", data: "[done]" },
      ]);
      expect(seen).toEqual([undefined, "1"]);
      const flatApi = new flat.ChatClient({ baseUrl, sseReconnect: FAST });
      expect(await collect(flatApi.watch({ room: "a" }))).toHaveLength(3);
    } finally {
      server.close();
    }
  });
});
