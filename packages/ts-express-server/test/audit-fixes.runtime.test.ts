import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import expressApp from "express";
import { afterAll, describe, expect, it } from "vitest";
import { type RawData, WebSocket } from "ws";
import { compareRoutes } from "../src/paths.js";
import { express, streamExpress, versionedExpress } from "./tester.js";
import { typecheck } from "./typecheck.js";

const rawText = (d: RawData): string =>
  Buffer.isBuffer(d)
    ? d.toString("utf8")
    : Array.isArray(d)
      ? Buffer.concat(d).toString("utf8")
      : Buffer.from(d).toString("utf8");

const dirs: string[] = [];
const servers: Server[] = [];

afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function writeOutputs(outputs: Record<string, string>): string {
  const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-audit-"));
  dirs.push(dir);
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

async function listen(app: expressApp.Express): Promise<{ server: Server; base: string; wsBase: string }> {
  const server = createServer(app);
  servers.push(server);
  server.listen(0);
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as AddressInfo).port;
  return { server, base: `http://127.0.0.1:${port}`, wsBase: `ws://127.0.0.1:${port}` };
}

describe("Express server audit regression tests", () => {
  it("Sec 4.2, 4.3, 4.4, 4.10, 4.11, 4.12 & Bug 4.7, 4.8, 4.9, 4.10 & Perf 4.1 (Zod runtime)", async () => {
    const spec = `
      using TypeSpec.Http.Streams;
      @service namespace Audit;
      model Filter { @minLength(2) tag: string; since: utcDateTime }
      @encode(DateTimeKnownEncoding.unixTimestamp, int64) scalar UnixTime extends utcDateTime;
      model Multi { items: HttpPart<string>[] }
      model OutBundle { file: HttpPart<File> }
      @route("/a") interface Api {
        @get @route("/filter") filter(@query f: Filter): { tag: string; isDate: boolean };
        @get @route("/dates") dates(@query @minItems(1) @maxItems(2) ds: utcDateTime[]): { count: int32 };
        @get @route("/unix") unix(@query ts: UnixTime[]): { times: int64[] };
        @get @route("/strid/{id}") strId(@path @encode(string) @minValue(1) id: int64): { id: int64 };
        @get @route("/num") num(@query n: float64): { n: float64 };
        @post @route("/jsonl") ingest(...JsonlStream<Filter>): { count: int32 };
        @post @route("/multi") multi(@header contentType: "multipart/form-data", @multipartBody body: Multi): { count: int32 };
        @get @route("/bundle") bundle(): { @header contentType: "multipart/form-data", @multipartBody body: OutBundle };
        @get @route("/sse") sse(): { @header contentType: "text/event-stream"; @body body: string };
        @post @route("/rawtext") rawText(...HttpStream<string, "text/plain">): { text: string };
        @useAuth([ApiKeyAuth<ApiKeyLocation.header, "x-key">, BasicAuth] | NoAuth)
        @get @route("/compound") compound(): { ok: boolean };
      }
      @TspGen.meta("typescript:ts-express-server", #{ webSocket: true })
      @route("/ws") interface Ws {
        @get @route("/{id}") byId(@path id: string): { @statusCode status: 101 };
        @get @route("/special") special(): { @statusCode status: 101 };
      }
    `;
    const { outputs } = await streamExpress(
      {},
      { features: { zod: true, "raw-streams": true }, "date-type": "date", "big-numbers": "bigint" },
    ).compile(spec);
    expect(typecheck(outputs, { types: ["node"] })).toBe("");

    const root = writeOutputs(outputs);
    const mod = await import(pathToFileURL(join(root, "server/index.ts")).href);
    const { HttpError } = await import(pathToFileURL(join(root, "api/errors.ts")).href);

    const handlers = {
      api: {
        filter: ({ f }: { f: { tag: string; since: Date } }) => ({ tag: f.tag, isDate: f.since instanceof Date }),
        dates: ({ ds }: { ds: Date[] }) => ({ count: ds.length }),
        unix: ({ ts }: { ts: Date[] }) => ({ times: ts.map((d) => BigInt(Math.floor(d.getTime() / 1000))) }),
        strId: ({ id }: { id: bigint }) => ({ id }),
        num: ({ n }: { n: number }) => ({ n }),
        ingest: async ({ body }: { body: AsyncIterable<unknown> }) => {
          let count = 0;
          for await (const _ of body) count++;
          return { count };
        },
        multi: ({ body }: { body: { items: string[] } }) => ({ count: body.items.length }),
        bundle: () => ({
          file: new File([new Uint8Array([1, 2])], "bad\r\nInjected: yes\0.txt", { type: "text/plain" }),
        }),
        async *sse() {
          yield { event: "ok\r\nevent: forged\ndata: evil", data: "hello" };
        },
        rawText: async ({ body }: { body: AsyncIterable<string> }) => {
          let text = "";
          for await (const chunk of body) text += chunk;
          return { text };
        },
        compound: () => ({ ok: true }),
      },
      ws: {
        byId: ({ id }: { id: string }, socket: WebSocket) => {
          socket.send(`id:${id}`);
          socket.close();
        },
        special: (socket: WebSocket) => {
          socket.send("special");
          socket.close();
        },
      },
    };

    const app = expressApp();
    app.use(
      mod.createAuditRouter(handlers, {
        auth: {
          ApiKeyAuth: (key: string) => key === "good-key",
          BasicAuth: ({ username, password }: { username: string; password: string }) =>
            username === "u" && password === "p",
        },
      }),
    );
    const { server, base, wsBase } = await listen(app);
    mod.attachAuditWebSockets(server, handlers);

    // Sec 4.11: Structured JSON param containing Date codec validates constraints AND decodes Date
    const badFilter = await fetch(
      `${base}/a/filter?f=${encodeURIComponent(JSON.stringify({ tag: "x", since: "2024-01-01T00:00:00.000Z" }))}`,
    );
    expect(badFilter.status).toBe(400);
    const badDateFilter = await fetch(
      `${base}/a/filter?f=${encodeURIComponent(JSON.stringify({ tag: "ok", since: "not-a-date" }))}`,
    );
    expect(badDateFilter.status).toBe(400);
    const okFilter = await fetch(
      `${base}/a/filter?f=${encodeURIComponent(JSON.stringify({ tag: "ok", since: "2024-01-01T00:00:00.000Z" }))}`,
    );
    expect(okFilter.status).toBe(200);
    expect(await okFilter.json()).toEqual({ tag: "ok", isDate: true });

    // Sec 4.11: Date[] preserves @minItems/@maxItems constraints
    expect(
      (await fetch(`${base}/a/dates?ds=2024-01-01T00:00:00.000Z,2024-01-02T00:00:00.000Z,2024-01-03T00:00:00.000Z`))
        .status,
    ).toBe(400);
    expect((await fetch(`${base}/a/dates?ds=2024-01-01T00:00:00.000Z`)).status).toBe(200);

    // Bug 4.10: Date[] with unixTimestamp decodes unix timestamps
    const unixRes = await fetch(`${base}/a/unix?ts=1704067200,1704153600`);
    expect(unixRes.status).toBe(200);
    expect(await unixRes.text()).toBe('{"times":[1704067200,1704153600]}');

    // Bug 4.8: @path @encode(string) @minValue(1) int64 works with big-numbers: bigint
    const okStrId = await fetch(`${base}/a/strid/9007199254740993`);
    expect(okStrId.status).toBe(200);
    expect(await okStrId.text()).toBe('{"id":9007199254740993}');
    expect((await fetch(`${base}/a/strid/0`)).status).toBe(400);
    expect((await fetch(`${base}/a/strid/abc`)).status).toBe(400);

    // Bug 4.10: Infinity / -Infinity rejected
    expect((await fetch(`${base}/a/num?n=Infinity`)).status).toBe(400);
    expect((await fetch(`${base}/a/num?n=-Infinity`)).status).toBe(400);

    // Sec 4.2: SSE event strips CR/LF
    const sseText = await (await fetch(`${base}/a/sse`)).text();
    expect(sseText).toBe("event: okevent: forgeddata: evil\ndata: hello\n\n");

    // Sec 4.10: multipart response strips CR/LF/NUL from filename
    const bundleText = await (await fetch(`${base}/a/bundle`)).text();
    expect(bundleText).not.toContain("\r\nInjected:");
    expect(bundleText).not.toContain("\0");

    // Sec 4.4: empty boundary rejected & >10000 parts rejected with 413
    const emptyBoundary = await fetch(`${base}/a/multi`, {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary= ;" },
      body: "----",
    });
    expect(emptyBoundary.status).toBe(400);

    const manyParts = `${"--b\r\n\r\n".repeat(10_005)}--b--\r\n`;
    const tooMany = await fetch(`${base}/a/multi`, {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=b" },
      body: manyParts,
    });
    expect(tooMany.status).toBe(413);

    // Sec 4.12: compound [ApiKey, Basic] | NoAuth rejects invalid Basic even when ApiKey is absent
    expect((await fetch(`${base}/a/compound`)).status).toBe(200);
    const badCompound = await fetch(`${base}/a/compound`, {
      headers: { authorization: `Basic ${Buffer.from("u:wrong").toString("base64")}` },
    });
    expect(badCompound.status).toBe(401);
    const goodCompound = await fetch(`${base}/a/compound`, {
      headers: {
        "x-key": "good-key",
        authorization: `Basic ${Buffer.from("u:p").toString("base64")}`,
      },
    });
    expect(goodCompound.status).toBe(200);

    // Sec 4.12: authorize ignores Object.prototype properties (toString)
    await expect(
      mod.authorize({ req: { headers: { authorization: "Bearer tok" } } }, [[{ id: "toString", kind: "bearer" }]], {}),
    ).rejects.toBeInstanceOf(HttpError);

    // Bug 4.10: rawStreamBody returns 400 on invalid charset and invalid UTF-8 bytes
    const badCharset = await fetch(`${base}/a/rawtext`, {
      method: "POST",
      headers: { "content-type": "text/plain; charset=not-a-real-charset" },
      body: "hi",
    });
    expect(badCharset.status).toBe(400);
    const badUtf8 = await fetch(`${base}/a/rawtext`, {
      method: "POST",
      headers: { "content-type": "text/plain; charset=utf-8" },
      body: new Uint8Array([0xff, 0xfe]),
    });
    expect(badUtf8.status).toBe(400);

    // Sec 4.3: jsonLinesBody enforces maxLineLength -> 413
    async function* hugeChunk() {
      yield Buffer.from("a".repeat(200));
    }
    await expect(async () => {
      for await (const _ of mod.jsonLinesBody(hugeChunk(), undefined, 100)) {
        // should throw
      }
    }).rejects.toMatchObject({ status: 413 });

    // Bug 4.9 & Bug 4.10: WebSocket routes sorted (/ws/special wins over /ws/{id}) and single-var allows commas
    const wsSpecial = new WebSocket(`${wsBase}/ws/special`);
    const specialMsg = await new Promise<string>((r) => wsSpecial.once("message", (d) => r(rawText(d))));
    expect(specialMsg).toBe("special");

    const wsComma = new WebSocket(`${wsBase}/ws/a,b`);
    const commaMsg = await new Promise<string>((r) => wsComma.once("message", (d) => r(rawText(d))));
    expect(commaMsg).toBe("id:a,b");

    // Perf 4.1: stream() does not leak "close" listeners across backpressure drains
    const fakeRes = new EventEmitter() as EventEmitter & {
      statusCode: number;
      writableEnded: boolean;
      status: (n: number) => unknown;
      setHeader: () => void;
      flushHeaders: () => void;
      write: () => boolean;
      end: () => void;
    };
    fakeRes.statusCode = 200;
    fakeRes.writableEnded = false;
    fakeRes.status = () => fakeRes;
    fakeRes.setHeader = () => undefined;
    fakeRes.flushHeaders = () => undefined;
    fakeRes.end = () => {
      fakeRes.writableEnded = true;
    };
    let maxCloseListeners = 0;
    fakeRes.write = () => {
      maxCloseListeners = Math.max(maxCloseListeners, fakeRes.listenerCount("close"));
      queueMicrotask(() => fakeRes.emit("drain"));
      return false;
    };
    async function* manyEvents() {
      for (let i = 0; i < 25; i++) yield { data: String(i) };
    }
    await mod.send(fakeRes, 200, "sse", manyEvents());
    expect(maxCloseListeners).toBeLessThanOrEqual(2);
    expect(fakeRes.listenerCount("close")).toBe(0);
  });

  it("Bug 4.8 & Perf 4.3: Effect mode handles @encode(string) int64 params and hoists body/response schemas", async () => {
    const spec = `
      @service namespace Ledger;
      model Item { id: int64; name: string }
      @route("/items") interface Items {
        @get @route("/{id}") get(@path @encode(string) @minValue(1) id: int64): Item;
        @post create(@body item: Item): Item;
      }
    `;
    const { outputs } = await express(
      { "schema-library": "effect" },
      { features: { effect: true }, "big-numbers": "bigint" },
    ).compile(spec);
    expect(typecheck(outputs, { types: ["node"] })).toBe("");
    // Perf 4.3: schemas hoisted to module scope instead of recreated per request
    expect(outputs["server/ledger.ts"]).toContain("const _schema1 = Schema.suspend(() => ItemEffectSchema);");
    expect(outputs["server/ledger.ts"]).not.toContain("check(Schema.suspend(");
    expect(outputs["server/ledger.ts"]).not.toContain("encodeWith(Schema.suspend(");

    const root = writeOutputs(outputs);
    const mod = await import(pathToFileURL(join(root, "server/index.ts")).href);
    const app = expressApp();
    app.use(
      mod.createLedgerRouter({
        items: {
          get: ({ id }: { id: bigint }) => ({ id, name: "ok" }),
          create: ({ item }: { item: { id: bigint; name: string } }) => item,
        },
      }),
    );
    const { base } = await listen(app);
    const ok = await fetch(`${base}/items/9007199254740993`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('{"id":9007199254740993,"name":"ok"}');
    expect((await fetch(`${base}/items/0`)).status).toBe(400);
  });

  it("Sec 4.12 & Bug 4.9: WebSocket enforces apiVersion and compareRoutes ranks root optional wildcards after params", async () => {
    // Bug 4.9: compareRoutes ranks root optional groups properly
    expect(compareRoutes({ path: "/:id", groups: new Map() }, { path: "{/*path}", groups: new Map() })).toBeLessThan(0);
    expect(compareRoutes({ path: "/special", groups: new Map() }, { path: "{/:id}", groups: new Map() })).toBeLessThan(
      0,
    );

    const spec = `
      @service @versioned(Versions) namespace V;
      enum Versions { v1: "2024-01-01" }
      @TspGen.meta("typescript:ts-express-server", #{ webSocket: true })
      @route("/ws") interface Ws {
        @get @route("/echo") echo(): { @statusCode status: 101 };
      }
    `;
    const { outputs } = await versionedExpress({ "api-version": { in: "header", name: "x-api-version" } }).compile(
      spec,
    );
    expect(typecheck(outputs, { types: ["node"] })).toBe("");
    const root = writeOutputs(outputs);
    const mod = await import(pathToFileURL(join(root, "server/index.ts")).href);
    const app = expressApp();
    const { server, wsBase } = await listen(app);
    mod.attachVWebSockets(server, {
      ws: {
        echo: (socket: WebSocket) => {
          socket.send("ok");
          socket.close();
        },
      },
    });

    // Missing api-version header -> upgrade rejected with 400
    const rejected = await new Promise<number>((resolveStatus) => {
      const ws = new WebSocket(`${wsBase}/ws/echo`);
      ws.once("unexpected-response", (_req, res) => resolveStatus(res.statusCode ?? 0));
    });
    expect(rejected).toBe(400);

    // Valid api-version header -> upgrade succeeds
    const msg = await new Promise<string>((resolveMsg, rejectMsg) => {
      const ws = new WebSocket(`${wsBase}/ws/echo`, { headers: { "x-api-version": "2024-01-01" } });
      ws.once("message", (d) => resolveMsg(rawText(d)));
      ws.once("error", rejectMsg);
    });
    expect(msg).toBe("ok");
  });
});
