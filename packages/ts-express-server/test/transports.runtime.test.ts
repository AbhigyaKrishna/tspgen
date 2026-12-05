import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import expressApp from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RawData, WebSocket } from "ws";
import { streamExpress } from "./tester.js";
import { typecheck } from "./typecheck.js";

const rawText = (d: RawData): string =>
  Buffer.isBuffer(d)
    ? d.toString("utf8")
    : Array.isArray(d)
      ? Buffer.concat(d).toString("utf8")
      : Buffer.from(d).toString("utf8");

const spec = `
  using TypeSpec.Http.Streams;
  @service namespace Media;
  model Pet { name: string; born?: utcDateTime }
  enum Level { low: 1, high: 2 }
  union Sort { newest: "newest", limit: int32 }
  @error model Conflict { @statusCode _: 409; at: utcDateTime }
  @events union Feed {
    pet: Pet,
    @Events.contentType("text/plain") note: string,
    @Events.contentType("text/plain") @terminalEvent "[done]",
  }
  model Upload { photo: HttpPart<File>; pet: HttpPart<Pet>; count: HttpPart<int32>; tags?: HttpPart<string>[] }
  model Bundle { caption: HttpPart<string>; photo: HttpPart<File> }
  @route("/media") interface Media {
    @get @route("/file{.ext}") label(@path ext: string): { @header contentType: "text/plain"; @body value: string };
    @get @route("/color{;c}") matrix(@path c: string): { @header contentType: "text/plain"; @body value: string };
    @get @route("/pair/{a,b}") pair(@path a: string, @path b: int32): { a: string; b: int32 };
    @get @route("/opt{/id}/tail") optional(@path id?: string): { id?: string };
    @post @route("/upload") upload(@header contentType: "multipart/form-data", @multipartBody body: Upload): { size: int32; name: string; pet: Pet; count: int32; tags: string[] };
    @get @route("/bundle") bundle(): { @header contentType: "multipart/form-data"; @multipartBody body: Bundle };
    @get @route("/events") events(): SSEStream<Feed>;
    @post @route("/ingest") ingest(...JsonlStream<Pet>): { names: string[] };
    @post @route("/text") text(...HttpStream<string, "text/plain">): { text: string };
    @get @route("/either") either(@query raw: boolean): { @statusCode _: 200; @header contentType: "application/octet-stream"; @body data: bytes } | { @statusCode _: 200; @body pet: Pet };
    @post @route("/conflict") conflict(): void | Conflict;
    @get @route("/bad") bad(): Pet;
    @get @route("/kinds") kinds(@query level: Level, @query sort: Sort, @query sorts?: Sort[]): { level: Level; sort: Sort; sorts?: Sort[] };
    @useAuth(BasicAuth) @get @route("/basic") basic(): { user: string };
    @useAuth(ApiKeyAuth<ApiKeyLocation.query, "key"> | NoAuth) @get @route("/maybe") maybe(): { authed: boolean };
  }
  @TspGen.meta("typescript:ts-express-server", #{ webSocket: true })
  @route("/ws") interface Sockets {
    @useAuth(BearerAuth) @get @route("/rooms/{room}") connect(@path room: string, @query n?: int32): { @statusCode status: 101 };
  }
`;

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
let server: Server;
let base: string;
let outputs: Record<string, string>;
const seen: Record<string, unknown> = {};
const errors: unknown[] = [];

async function collect(iterable: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}

beforeAll(async () => {
  ({ outputs } = await streamExpress({}, { features: { zod: true, "raw-streams": true }, "date-type": "date" }).compile(
    spec,
  ));
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const mod = await import(pathToFileURL(join(dir, "server/index.ts")).href);
  const { ConflictError } = await import(pathToFileURL(join(dir, "api/errors.ts")).href);
  const handlers = {
    media: {
      label: ({ ext }: { ext: string }) => `ext=${ext}`,
      matrix: ({ c }: { c: string }) => `c=${c}`,
      pair: (params: { a: string; b: number }) => params,
      optional: ({ id }: { id?: string }) => (id === undefined ? {} : { id }),
      upload: async ({
        body,
      }: {
        body: { photo: Blob & { name?: string }; pet: { name: string; born?: Date }; count: number; tags?: string[] };
      }) => {
        seen.upload = body;
        return {
          size: body.photo.size,
          name: body.photo.name ?? "",
          pet: body.pet,
          count: body.count,
          tags: body.tags ?? [],
        };
      },
      bundle: () => ({ caption: "hi", photo: new File([new Uint8Array([7, 8, 9])], "p.png", { type: "image/png" }) }),
      async *events(ctx: { lastEventId?: string }) {
        seen.lastEventId = ctx.lastEventId;
        yield { event: "pet", data: { name: "Rex", born: new Date("2024-01-01T00:00:00.000Z") }, id: "1", retry: 2000 };
        yield { event: "note", data: "two\nlines", id: "2\r\nevent: forged" };
        yield { event: "message", data: "[done]" };
        yield { event: "note", data: "never" };
      },
      ingest: async ({ body }: { body: AsyncIterable<{ name: string; born?: Date }> }) => {
        const items = (await collect(body)) as { name: string; born?: Date }[];
        seen.ingest = items;
        return { names: items.map((p) => p.name) };
      },
      text: async ({ body }: { body: AsyncIterable<string> }) => ({ text: (await collect(body)).join("") }),
      either: ({ raw }: { raw: boolean }) =>
        raw ? { status: 200, body: new Uint8Array([1, 2]) } : { status: 200, body: { name: "Rex" } },
      conflict: () => {
        throw new ConflictError(409, { at: new Date("2024-03-04T05:06:07.000Z") });
      },
      bad: () => ({ name: 42 }),
      kinds: (params: Record<string, unknown>) => params,
      basic: (ctx: { res: { locals: Record<string, unknown> } }) => ({ user: String(ctx.res.locals.user) }),
      maybe: (ctx: { res: { locals: Record<string, unknown> } }) => ({ authed: ctx.res.locals.key === true }),
    },
    sockets: {
      connect: (params: { room: string; n?: number }, socket: WebSocket) => {
        socket.send(JSON.stringify(params));
        socket.on("message", (data) => socket.send(`echo:${rawText(data)}`));
      },
    },
  };
  const auth = {
    BasicAuth: (
      { username, password }: { username: string; password: string },
      ctx: { res?: { locals: Record<string, unknown> } },
    ) => {
      if (ctx.res) ctx.res.locals.user = username;
      return password === "pw";
    },
    ApiKeyAuth: (key: string, ctx: { res?: { locals: Record<string, unknown> } }) => {
      if (ctx.res) ctx.res.locals.key = true;
      return key === "k";
    },
    BearerAuth: (token: string) => token === "t",
  };
  const app = expressApp();
  app.use(
    "/api",
    mod.createMediaRouter(handlers, {
      auth,
      validateResponses: true,
      onError: (error: unknown, { res }: { res: { status(n: number): { json(v: unknown): void } } }) => {
        errors.push(error);
        res.status(500).json({ message: (error as Error).message });
      },
    }),
  );
  server = createServer(app);
  mod.attachMediaWebSockets(server, handlers, { auth, basePath: "/api" });
  server.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(() => {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("generated Express server transports (runtime)", () => {
  it("typechecks", () => {
    expect(typecheck(outputs)).toBe("");
  });

  it("routes label, matrix, multi-variable and optional mid-path expressions", async () => {
    expect(await (await fetch(`${base}/media/file.tar.gz`)).text()).toBe("ext=tar.gz");
    expect(await (await fetch(`${base}/media/color;c=red`)).text()).toBe("c=red");
    expect(await (await fetch(`${base}/media/pair/x%2Cy,5`)).json()).toEqual({ a: "x,y", b: 5 });
    expect(await (await fetch(`${base}/media/opt/7/tail`)).json()).toEqual({ id: "7" });
    expect(await (await fetch(`${base}/media/opt/tail`)).json()).toEqual({});
  });

  it("reads multipart uploads part by part, with validation", async () => {
    const form = new FormData();
    form.append("photo", new File([new Uint8Array([1, 2, 3, 4])], "cat.jpg", { type: "image/jpeg" }));
    form.append(
      "pet",
      new Blob([JSON.stringify({ name: "Tom", born: "2020-02-02T00:00:00.000Z" })], { type: "application/json" }),
    );
    form.append("count", "3");
    form.append("tags", "a");
    form.append("tags", "b");
    const res = await fetch(`${base}/media/upload`, { method: "POST", body: form });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      size: 4,
      name: "cat.jpg",
      pet: { name: "Tom", born: "2020-02-02T00:00:00.000Z" },
      count: 3,
      tags: ["a", "b"],
    });
    expect((seen.upload as { pet: { born: unknown } }).pet.born).toBeInstanceOf(Date);

    const bad = new FormData();
    bad.append("photo", new Blob(["x"]));
    bad.append("pet", new Blob([JSON.stringify({ name: 1 })], { type: "application/json" }));
    bad.append("count", "3");
    const invalid = await fetch(`${base}/media/upload`, { method: "POST", body: bad });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).message).toBe("request body part 'pet' is invalid");

    const stray = new FormData();
    stray.append("other", new File([new Uint8Array([1])], "x.bin"));
    stray.append("pet", new Blob([JSON.stringify({ name: "Tom" })], { type: "application/json" }));
    stray.append("count", "1");
    const strayRes = await fetch(`${base}/media/upload`, { method: "POST", body: stray });
    expect(strayRes.status).toBe(400);
    expect((await strayRes.json()).message).toBe("request body part 'photo' is required");

    const missing = new FormData();
    missing.append("count", "3");
    expect((await fetch(`${base}/media/upload`, { method: "POST", body: missing })).status).toBe(400);
  });

  it("writes multipart responses", async () => {
    const res = await fetch(`${base}/media/bundle`);
    expect(res.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
    const form = await res.formData();
    expect(form.get("caption")).toBe("hi");
    const photo = form.get("photo") as File;
    expect(photo.name).toBe("p.png");
    expect(photo.type).toBe("image/png");
    expect([...new Uint8Array(await photo.arrayBuffer())]).toEqual([7, 8, 9]);
  });

  it("streams typed server-sent events until the terminal event", async () => {
    const res = await fetch(`${base}/media/events`);
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(await res.text()).toBe(
      'event: pet\nid: 1\nretry: 2000\ndata: {"name":"Rex","born":"2024-01-01T00:00:00.000Z"}\n\n' +
        "event: note\nid: 2event: forged\ndata: two\ndata: lines\n\n" +
        "data: [done]\n\n",
    );
    expect(seen.lastEventId).toBeUndefined();
  });

  it("hands an event stream's handler the Last-Event-ID a reconnecting client sends", async () => {
    const res = await fetch(`${base}/media/events`, { headers: { "last-event-id": "41" } });
    await res.text();
    expect(seen.lastEventId).toBe("41");
  });

  it("reads JSON Lines and raw text request streams", async () => {
    const lines = '{"name":"a","born":"2021-01-01T00:00:00.000Z"}\n\n{"name":"b"}';
    const res = await fetch(`${base}/media/ingest`, {
      method: "POST",
      headers: { "content-type": "application/jsonl" },
      body: lines,
    });
    expect(await res.json()).toEqual({ names: ["a", "b"] });
    expect((seen.ingest as { born?: unknown }[])[0].born).toBeInstanceOf(Date);
    const invalid = await fetch(`${base}/media/ingest`, {
      method: "POST",
      headers: { "content-type": "application/jsonl" },
      body: '{"name":1}',
    });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).message).toBe("request body line 1 is invalid");

    const text = await fetch(`${base}/media/text`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "héllo wörld",
    });
    expect(await text.json()).toEqual({ text: "héllo wörld" });
  });

  it("decodes numeric enums and scalar unions", async () => {
    const res = await fetch(`${base}/media/kinds?level=2&sort=5&sorts=newest,3`);
    expect(await res.json()).toEqual({ level: 2, sort: 5, sorts: ["newest", 3] });
    expect((await fetch(`${base}/media/kinds?level=3&sort=newest`)).status).toBe(400);
  });

  it("tells variants sharing a status apart by their body", async () => {
    const raw = await fetch(`${base}/media/either?raw=true`);
    expect(raw.headers.get("content-type")).toBe("application/octet-stream");
    expect([...new Uint8Array(await raw.arrayBuffer())]).toEqual([1, 2]);
    const json = await fetch(`${base}/media/either?raw=false`);
    expect(await json.json()).toEqual({ name: "Rex" });
  });

  it("encodes typed error bodies with their codecs", async () => {
    const res = await fetch(`${base}/media/conflict`, { method: "POST" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ at: "2024-03-04T05:06:07.000Z" });
  });

  it("checks responses with validateResponses", async () => {
    const res = await fetch(`${base}/media/bad`);
    expect(res.status).toBe(500);
    expect((errors.at(-1) as Error).name).toBe("ResponseValidationError");
  });

  it("checks basic and API key credentials, with NoAuth alternatives", async () => {
    const basic = (pw: string) => ({ authorization: `Basic ${Buffer.from(`ann:${pw}`).toString("base64")}` });
    expect(await (await fetch(`${base}/media/basic`, { headers: basic("pw") })).json()).toEqual({ user: "ann" });
    const refused = await fetch(`${base}/media/basic`, { headers: basic("no") });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toBe("Basic");
    expect(await (await fetch(`${base}/media/maybe?key=k`)).json()).toEqual({ authed: true });
    expect(await (await fetch(`${base}/media/maybe`)).json()).toEqual({ authed: false });
    expect((await fetch(`${base}/media/maybe?key=wrong`)).status).toBe(401);
  });

  it("serves WebSocket operations with auth and parameters", async () => {
    const url = `${base.replace("http", "ws")}/ws/rooms/lobby?n=2`;
    const socket = new WebSocket(url, { headers: { authorization: "Bearer t" } });
    const messages: string[] = [];
    await new Promise<void>((done, reject) => {
      socket.on("message", (data) => {
        messages.push(rawText(data));
        if (messages.length === 1) socket.send("ping");
        else done();
      });
      socket.on("error", reject);
    });
    socket.close();
    expect(messages).toEqual([JSON.stringify({ room: "lobby", n: 2 }), "echo:ping"]);

    const status = await new Promise<number>((done) => {
      const refused = new WebSocket(url);
      refused.on("unexpected-response", (_req, res) => done(res.statusCode ?? 0));
      refused.on("error", () => undefined);
    });
    expect(status).toBe(401);
    const invalid = await new Promise<number>((done) => {
      const bad = new WebSocket(`${base.replace("http", "ws")}/ws/rooms/x?n=abc`, {
        headers: { authorization: "Bearer t" },
      });
      bad.on("unexpected-response", (_req, res) => done(res.statusCode ?? 0));
      bad.on("error", () => undefined);
    });
    expect(invalid).toBe(400);
  });
});
