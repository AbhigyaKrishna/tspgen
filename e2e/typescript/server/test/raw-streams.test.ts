import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRawStreamsClient } from "../generated/raw-streams/client";
import type { RawStreamsApiClient } from "../generated/raw-streams/client";
import { createRawStreamsRouter } from "../generated/raw-streams/server";
import { serve } from "./harness";
import type { Running } from "./harness";

let running: Running;
let api: RawStreamsApiClient;
const seen: Record<string, any> = {};

async function collect<T>(iterable: AsyncIterable<T>, limit = Infinity): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) {
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

const TEXT = `héllo € wörld ${String.fromCodePoint(0x1f600)}`;

beforeAll(async () => {
  running = await serve(
    createRawStreamsRouter({
      streams: {
        async *binary() {
          yield new Uint8Array([1, 2, 3]);
          yield new Uint8Array([4, 5]);
          yield new Uint8Array([255]);
        },
        endless: ({ res }) => {
          res.on("close", () => {
            seen.endlessClosed = true;
          });
          return (async function* () {
            for (let i = 0; ; i = (i + 1) % 256) {
              yield new Uint8Array(1024).fill(i);
              await new Promise((r) => setTimeout(r, 2));
            }
          })();
        },
        text: () => ["plain ", "text ", TEXT],
        utf16: () => ["utf ", TEXT],
        upload: async ({ body }) => {
          let n = 0;
          for await (const chunk of body as AsyncIterable<Uint8Array>) n += chunk.byteLength;
          return n;
        },
        uploadText: async ({ body }) => {
          let all = "";
          for await (const chunk of body as AsyncIterable<string>) all += chunk;
          seen.text = all;
          return all.length;
        },
        uploadUtf16: async ({ body }) => {
          let all = "";
          for await (const chunk of body as AsyncIterable<string>) all += chunk;
          seen.utf16 = all;
          return all.length;
        },
        withHeaders: ({ empty }) =>
          empty
            ? { status: 204 }
            : {
                status: 206,
                body: (async function* () {
                  yield new Uint8Array([9, 8]);
                  yield new Uint8Array([7]);
                })(),
                headers: { trace: "tr-1" },
              },
        events: ({ message }) => [{ event: "echo", data: message.prefix, id: "1" }, { data: "second\nline" }],
      },
    }),
  );
  api = createRawStreamsClient({ baseUrl: running.base });
});

afterAll(() => running.close());

describe("raw-streams.tsp: raw byte and text streams", () => {
  it("streams binary responses", async () => {
    const bytes = concat(await collect(api.streams.binary()));
    expect([...bytes]).toEqual([1, 2, 3, 4, 5, 255]);
    const res = await fetch(`${running.base}/raw/bytes`);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
  });

  it("streams text responses (utf-8)", async () => {
    expect((await collect(api.streams.text())).join("")).toBe(`plain text ${TEXT}`);
    const res = await fetch(`${running.base}/raw/text`);
    expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
  });

  // Plain UTF-16 is written big-endian after a byte order mark, as the client and the request reader expect.
  it("encodes text responses with the declared utf-16 charset", async () => {
    expect((await collect(api.streams.utf16())).join("")).toBe(`utf ${TEXT}`);
    const res = await fetch(`${running.base}/raw/utf16`);
    expect(res.headers.get("content-type")?.toLowerCase()).toContain("utf-16");
    const decoded = new TextDecoder("utf-16be").decode(await res.arrayBuffer());
    expect(decoded.replace(String.fromCharCode(0xfeff), "")).toBe(`utf ${TEXT}`);
  });

  it("stops an endless stream when the client cancels", async () => {
    const chunks = await collect(api.streams.endless(), 5);
    expect(chunks.length).toBe(5);
    for (let i = 0; i < 100 && !seen.endlessClosed; i++) await new Promise((r) => setTimeout(r, 20));
    expect(seen.endlessClosed).toBe(true);
  });

  it("uploads a byte stream from an async iterable", async () => {
    async function* body() {
      yield new Uint8Array(1000);
      yield new Uint8Array(24);
    }
    expect(await api.streams.upload({ body: body() })).toBe(1024);
    expect(await api.streams.upload({ body: [new Uint8Array([1, 2, 3])] })).toBe(3);
  });

  it("uploads text streams (utf-8 and utf-16)", async () => {
    expect(await api.streams.uploadText({ body: ["héllo ", "€ wörld"] })).toBe("héllo € wörld".length);
    expect(seen.text).toBe("héllo € wörld");
    expect(await api.streams.uploadUtf16({ body: ["héllo ", "€ wörld"] })).toBe("héllo € wörld".length);
    expect(seen.utf16).toBe("héllo € wörld");
  });

  it("answers variants with streamed bodies, headers and empty responses", async () => {
    const full = await api.streams.withHeaders();
    expect(full.status).toBe(206);
    if (full.status !== 206) throw new Error("unreachable");
    expect(full.headers).toEqual({ trace: "tr-1" });
    expect([...concat(await collect(full.body))]).toEqual([9, 8, 7]);
    const empty = await api.streams.withHeaders({ empty: true });
    expect(empty).toEqual({ status: 204 });
  });

  it("answers an untyped SSE stream to a JSON request", async () => {
    expect(await collect(api.streams.events({ message: { prefix: "p" } }))).toEqual([
      { event: "echo", data: "p", id: "1" },
      { data: "second\nline", id: "1" }, // the SSE last-event-id sticks
    ]);
  });
});
