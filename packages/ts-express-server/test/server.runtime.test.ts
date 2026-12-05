import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import expressApp from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { streamExpress } from "./tester.js";

const spec = `
  @service namespace Shop;
  #suppress "@abhigyakrishna/tspgen-core/unsupported-auth-scheme" "checked by a custom verifier under test"
  model Sig { type: AuthType.http; scheme: "Signature" }
  enum Kind { book, pen }
  model Item { id: int32; name: string; kind: Kind; added?: utcDateTime }
  @error model Missing { @statusCode _: 404; message: string }
  @route("/items") interface Items {
    @get list(@query limit?: int32, @query(#{ explode: true }) tags?: string[], @query ids?: int32[], @header("x-since") since?: utcDateTime): Item[];
    @get @route("/{id}") read(@path id: int32, @cookie session?: string): Item | Missing;
    @post create(@body item: Item): { @statusCode _: 201; @header location: string; @body item: Item } | { @statusCode _: 200; @body item: Item };
    @delete @route("/{id}") remove(@path id: int32): void;
    @useAuth(BearerAuth) @get @route("/secret") secret(): { value: string };
    @useAuth(Sig | BearerAuth) @get @route("/signed") signed(): { value: string };
    @useAuth(Sig | NoAuth) @get @route("/maybe") maybe(): { value: string };
    @get @route("/{id}/name") name(@path id: int32): { @header contentType: "text/plain"; @body name: string };
    @put @route("/{id}/blob") upload(@path id: int32, @header contentType: "application/octet-stream", @body data: bytes): { size: int32 };
    @get @route("/feed") feed(): TypeSpec.Http.Streams.JsonlStream<Item>;
    @get @route("/search") search(@query @encode(ArrayEncoding.pipeDelimited) tags: string[], @header @encode(DateTimeKnownEncoding.rfc7231) since: utcDateTime): {
      @header @encode(DateTimeKnownEncoding.rfc7231) lastModified: utcDateTime;
      @body items: Item[];
    };
  }
`;

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
let server: Server;
let base: string;
const seen: Record<string, unknown> = {};

beforeAll(async () => {
  const { outputs } = await streamExpress({}, { features: { zod: true }, "date-type": "date" }).compile(spec);
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const mod = await import(pathToFileURL(join(dir, "server/index.ts")).href);
  const { MissingError } = await import(pathToFileURL(join(dir, "api/errors.ts")).href);
  const book = { id: 1, name: "Dune", kind: "book", added: new Date("2024-01-02T03:04:05.000Z") };
  const app = expressApp();
  app.use(
    mod.createShopRouter(
      {
        items: {
          list: (params: Record<string, unknown>) => {
            seen.list = params;
            return [book];
          },
          read: (params: { id: number; session?: string }) => {
            seen.read = params;
            if (params.id !== 1) throw new MissingError(404, { message: `no item ${params.id}` });
            return book;
          },
          create: (params: { item: { id: number; added?: Date } }) => {
            seen.create = params;
            return params.item.id === 0
              ? { status: 200, body: params.item }
              : { status: 201, body: params.item, headers: { location: `/items/${params.item.id}` } };
          },
          remove: () => undefined,
          secret: () => ({ value: "s3cret" }),
          signed: () => ({ value: "signed" }),
          maybe: () => ({ value: "maybe" }),
          name: () => "Dune",
          upload: (params: { data: Uint8Array }) => ({ size: params.data.byteLength }),
          search: (params: { tags: string[]; since: Date }) => {
            seen.search = params;
            return { status: 200, body: [], headers: { lastModified: params.since } };
          },
          async *feed() {
            yield book;
            yield { ...book, id: 2 };
          },
        },
      },
      {
        auth: {
          BearerAuth: (token: string) => {
            seen.auth = token;
            return token === "good";
          },
          // Custom scheme: undefined without the header (not sent), else whether it is valid.
          Sig: ({ req }: { req: { headers: Record<string, string | string[] | undefined> } }) => {
            const signature = req.headers["x-signature"];
            return signature === undefined ? undefined : signature === "ok";
          },
        },
      },
    ),
  );
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("generated Express server (runtime)", () => {
  it("decodes query and header parameters and encodes dates", async () => {
    const res = await fetch(`${base}/items?limit=5&tags=a&tags=b&ids=1,2`, {
      headers: { "x-since": "2024-05-06T00:00:00Z" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: 1, name: "Dune", kind: "book", added: "2024-01-02T03:04:05.000Z" }]);
    expect(seen.list).toEqual({ limit: 5, tags: ["a", "b"], ids: [1, 2], since: new Date("2024-05-06T00:00:00Z") });
  });

  it("rejects invalid parameters with 400", async () => {
    const bad = await fetch(`${base}/items?limit=abc`);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ message: "query parameter 'limit' must be a number" });
    const fraction = await fetch(`${base}/items?limit=1.5`);
    expect(fraction.status).toBe(400);
    expect((await fraction.json()).issues[0].path).toEqual(["limit"]);
  });

  it("reads path parameters and cookies, and maps thrown typed errors", async () => {
    const ok = await fetch(`${base}/items/1`, { headers: { cookie: "a=b; session=xyz" } });
    expect(ok.status).toBe(200);
    expect(seen.read).toEqual({ id: 1, session: "xyz" });
    const missing = await fetch(`${base}/items/7`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ message: "no item 7" });
  });

  it("validates and decodes JSON bodies and writes result variants with headers", async () => {
    const item = { id: 3, name: "Pen", kind: "pen", added: "2024-02-03T00:00:00.000Z" };
    const created = await fetch(`${base}/items`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(item),
    });
    expect(created.status).toBe(201);
    expect(created.headers.get("location")).toBe("/items/3");
    expect(await created.json()).toEqual(item);
    expect((seen.create as { item: { added: Date } }).item.added).toBeInstanceOf(Date);

    const ok = await fetch(`${base}/items`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...item, id: 0 }),
    });
    expect(ok.status).toBe(200);

    const invalid = await fetch(`${base}/items`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...item, kind: "car" }),
    });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).message).toBe("request body is invalid");

    const malformed = await fetch(`${base}/items`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(malformed.status).toBe(400);

    const absent = await fetch(`${base}/items`, { method: "POST" });
    expect(absent.status).toBe(400);
    expect(await absent.json()).toEqual({ message: "request body is required" });
  });

  it("answers void operations with their status", async () => {
    const res = await fetch(`${base}/items/1`, { method: "DELETE" });
    expect(res.status).toBe(204);
  });

  it("routes literal segments before parameters", async () => {
    const res = await fetch(`${base}/items/secret`, { headers: { authorization: "Bearer good" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ value: "s3cret" });
    expect(seen.auth).toBe("good");
  });

  it("rejects missing or refused credentials with 401", async () => {
    const missing = await fetch(`${base}/items/secret`);
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toBe("Bearer");
    expect(await missing.json()).toEqual({ message: "Unauthorized" });
    const refused = await fetch(`${base}/items/secret`, { headers: { authorization: "Bearer bad" } });
    expect(refused.status).toBe(401);
  });

  it("checks custom schemes with their verifier, keeping OR semantics and challenges", async () => {
    expect((await fetch(`${base}/items/signed`, { headers: { "x-signature": "ok" } })).status).toBe(200);
    expect((await fetch(`${base}/items/signed`, { headers: { authorization: "Bearer good" } })).status).toBe(200);
    const bad = await fetch(`${base}/items/signed`, { headers: { "x-signature": "bad" } });
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toBe("Signature, Bearer");
    expect((await fetch(`${base}/items/signed`)).status).toBe(401);
    // Sig | NoAuth: anonymous passes, a signature that is sent must be valid.
    expect((await fetch(`${base}/items/maybe`)).status).toBe(200);
    expect((await fetch(`${base}/items/maybe`, { headers: { "x-signature": "ok" } })).status).toBe(200);
    expect((await fetch(`${base}/items/maybe`, { headers: { "x-signature": "bad" } })).status).toBe(401);
  });

  it("splits delimited parameters and writes RFC 7231 date headers", async () => {
    const res = await fetch(`${base}/items/search?tags=a|b`, { headers: { since: "Mon, 06 May 2024 00:00:00 GMT" } });
    expect(res.status).toBe(200);
    expect(seen.search).toEqual({ tags: ["a", "b"], since: new Date("2024-05-06T00:00:00Z") });
    expect(res.headers.get("last-modified")).toBe("Mon, 06 May 2024 00:00:00 GMT");
  });

  it("writes text responses, reads binary bodies and streams JSON Lines", async () => {
    const name = await fetch(`${base}/items/1/name`);
    expect(name.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(await name.text()).toBe("Dune");

    const upload = await fetch(`${base}/items/1/blob`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(await upload.json()).toEqual({ size: 3 });

    const feed = await fetch(`${base}/items/feed`);
    expect(feed.headers.get("content-type")).toMatch(/^application\/jsonl/);
    const lines = (await feed.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.id)).toEqual([1, 2]);
    expect(lines[0].added).toBe("2024-01-02T03:04:05.000Z");
  });
});
