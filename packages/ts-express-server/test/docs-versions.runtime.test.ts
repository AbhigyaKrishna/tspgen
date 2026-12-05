import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import expressApp from "express";
import { afterAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { express, streamExpress, versionedExpress } from "./tester.js";
import { typecheck } from "./typecheck.js";

const servers: Server[] = [];
afterAll(() => {
  for (const s of servers) s.close();
  rmSync(dir, { recursive: true, force: true });
});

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

async function listen(...routers: expressApp.Router[]): Promise<{ base: string; server: Server }> {
  const app = expressApp();
  for (const r of routers) app.use(r);
  const server = createServer(app);
  servers.push(server);
  server.listen(0);
  await new Promise((r) => server.once("listening", r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

describe("swagger-ui", () => {
  const spec =
    '@service(#{ title: "Pets & <Co>" }) namespace S; @route("/things") interface Things { @get get(): string; }';

  it("is off by default", async () => {
    const { outputs } = await express().compile(spec);
    expect(outputs["server/docs.ts"]).toBeUndefined();
    expect(Object.values(outputs).join("")).not.toContain("swagger");
  });

  it("serves the document and an escaped page, and no other file", async () => {
    const { outputs } = await express({
      features: { "swagger-ui": true, mocks: true },
      "openapi-path": "nowhere.json",
    }).compile(spec);
    expect(typecheck(outputs)).toBe("");
    const { createDocsRouter } = await load(outputs, "server/index.ts");
    const document = join(dir, "openapi.json");
    writeFileSync(document, '{"openapi":"3.1.0"}');
    const { base } = await listen(createDocsRouter({ document }));
    const doc = await fetch(`${base}/openapi`);
    expect(await doc.text()).toBe('{"openapi":"3.1.0"}');
    expect(doc.headers.get("content-type")).toContain("application/json");
    const html = await (await fetch(`${base}/docs`)).text();
    expect(html).toContain("<title>Pets &amp; &lt;Co&gt;</title>");
    expect(html).toContain('data-url="/openapi"');
    expect(html.match(/swagger-ui-dist@\d+\.\d+\.\d+\//g)).toHaveLength(2);
    expect(html.match(/integrity="sha384-/g)).toHaveLength(2);
    for (const path of [
      "/openapi/../package.json",
      "/openapi/%2e%2e/package.json",
      "/docs/package.json",
      "/openapi?path=/etc/passwd",
    ]) {
      const res = await fetch(base + path);
      expect(res.ok ? await res.text() : res.status).toBe(res.ok ? '{"openapi":"3.1.0"}' : 404);
    }
    const missing = await fetch(`${(await listen(createDocsRouter())).base}/openapi`);
    expect(missing.status).toBe(404);
    expect(await missing.text()).not.toContain("nowhere");
  });

  it("reads a URL, never serving HTML, under other paths and mount points", async () => {
    const { outputs } = await express({
      features: { "swagger-ui": true },
      "docs-path": "/ui",
      "openapi-route": "/spec",
    }).compile(spec);
    expect(typecheck(outputs)).toBe("");
    const { createDocsRouter } = await load(outputs, "server/index.ts");
    const upstream = expressApp.Router();
    upstream.get("/doc", (_req, res) => void res.type("html").send("openapi: 3.1.0"));
    const source = await listen(upstream);
    const mount = expressApp.Router();
    mount.use("/:tenant", createDocsRouter({ document: `${source.base}/doc`, title: '"><script>' }));
    const { base } = await listen(mount);
    const doc = await fetch(`${base}/a/spec`);
    expect([await doc.text(), doc.headers.get("content-type")]).toEqual([
      "openapi: 3.1.0",
      expect.stringContaining("application/yaml"),
    ]);
    const html = await (await fetch(`${base}/a'%22%3E/ui`)).text();
    expect(html).not.toContain('"><script>');
    expect(html).toContain("&quot;&gt;&lt;script&gt;");
    expect(html).toContain("a&#39;%22%3E/spec");
  });
});

describe("version: all", () => {
  const spec = `
  @service @versioned(Versions) namespace S;
  enum Versions { v1: "1.0", v2: "2.0" }
  model Pet { name: string; @added(Versions.v2) age: int32 }
  @route("/things") interface Things { @get get(): Pet; }

    @TspGen.meta("typescript:ts-express-server", #{ webSocket: true })
    @route("/ws") @get op chat(): { @statusCode status: 101 };
  `;
  const options = { "api-version": { in: "header", name: "x-version" }, features: { "swagger-ui": true } };

  it("serves two versions in one process", async () => {
    const { outputs } = await versionedExpress(options, { version: "all", features: { zod: true } }).compile(spec);
    expect(Object.keys(outputs)).toEqual(expect.arrayContaining(["v1/server/index.ts", "v2/server/index.ts"]));
    outputs["all.ts"] = 'export * as v1 from "./v1/server/index"; export * as v2 from "./v2/server/index";';
    expect(typecheck(outputs)).toBe("");
    const { v1, v2 } = (await load(outputs, "all.ts")) as any;
    const handlers = (pet: object, name: string) => {
      const property = /  (\w+): \w*Handlers;/.exec(outputs["v1/server/s.ts"].split("ApiHandlers {")[1])![1];
      const chat = (socket: WebSocket) => socket.send(name);
      return new Proxy({}, { get: (_t, g) => ({ get: () => pet, chat, group: [g, property] }) });
    };
    const h1 = handlers({ name: "a" }, "one");
    const h2 = handlers({ name: "a", age: 2 }, "two");
    const { base, server } = await listen(
      v1.createSRouter(h1),
      v2.createSRouter(h2),
      v1.createDocsRouter({ document: "x" }),
      v2.createDocsRouter({ document: "x" }),
    );
    const get = async (version?: string) => {
      const res = await fetch(`${base}/things`, version ? { headers: { "x-version": version } } : {});
      return res.ok ? res.json() : res.status;
    };
    expect(await get("1.0")).toEqual({ name: "a" });
    expect(await get("2.0")).toEqual({ name: "a", age: 2 });
    expect(await get("3.0")).toBe(404);
    expect(await get()).toBe(400);
    expect(await (await fetch(`${base}/docs/v2`)).text()).toContain('data-url="/openapi/v2"');
    v1.attachSWebSockets(server, h1);
    v2.attachSWebSockets(server, h2);
    for (const [version, name] of [
      ["1.0", "one"],
      ["2.0", "two"],
    ] as const) {
      const socket = new WebSocket(`${base.replace("http", "ws")}/ws`, { headers: { "x-version": version } });
      expect(String(await new Promise((r, j) => socket.once("message", r).once("error", j)))).toBe(name);
      socket.close();
    }
  });

  it("changes nothing for one version", async () => {
    const { outputs } = await versionedExpress(options, { version: "v2" }).compile(spec);
    expect(Object.values(outputs).join("")).not.toContain("otherVersion");
    expect(outputs["server/docs.ts"]).toContain('"/docs"');
  });
});

describe("declared Content-Type literals", () => {
  it.each([{}, { zod: true }, { effect: true }])("take parameters on every route %j", async (features) => {
    const { outputs } = await express({}, { features }).compile(`
      @service namespace S;
      model Pet { name: string }
      @route("/json") @post op json(@header contentType: "application/json", @body b: Pet): { type: string };
      @route("/patch") @post op patchIt(@header contentType: "application/merge-patch+json", @body b: Pet): { type: string };
      @route("/text") @post op text(@header contentType: "text/plain", @body b: string): { type: string };
      @route("/custom") @post op custom(@header contentType: "application/x-note", @body b: string): { type: string };
      @route("/bytes") @post op raw(@header contentType: "application/octet-stream", @body b: bytes): { type: string };
      @route("/image") @post op image(@header contentType: "image/png" | "image/jpeg", @body b: bytes): { type: string };
      @route("/xml") @post op xml(@header contentType: "application/xml", @body b: Pet): { type: string };
    `);
    expect(typecheck(outputs)).toBe("");
    const { createSRouter } = await load(outputs, "server/index.ts");
    const handler = ({ contentType }: { contentType: string }) => ({ type: contentType });
    const { base } = await listen(createSRouter(new Proxy({}, { get: () => new Proxy({}, { get: () => handler }) })));
    const post = async (path: string, type: string, body: string) => {
      const res = await fetch(base + path, { method: "POST", headers: { "content-type": type }, body });
      return res.ok ? ((await res.json()) as { type: string }).type : res.status;
    };
    const json = '{"name":"a"}';
    for (const [path, type, body] of [
      ["/json", "application/json", json],
      ["/patch", "application/merge-patch+json", json],
      ["/text", "text/plain", "hi"],
      ["/custom", "application/x-note", "hi"],
      ["/bytes", "application/octet-stream", "hi"],
      ["/image", "image/jpeg", "hi"],
      ["/xml", "application/xml", "<Pet><name>a</name></Pet>"],
    ] as const) {
      expect([path, await post(path, type, body)]).toEqual([path, type]);
      expect([path, await post(path, `${type};charset=utf-8`, body)]).toEqual([path, type]);
      expect([path, await post(path, `${type.toUpperCase()}; Charset=UTF-8`, body)]).toEqual([path, type]);
    }
    expect(Object.keys(features).length > 0 ? await post("/image", "image/gif", "hi") : 400).toBe(400);
  });
});

it("reads and writes dates of multipart parts and JSON lines in their declared form", async () => {
  const { outputs } = await streamExpress({}, { features: { zod: true }, "date-type": "date" }).compile(`
    using TypeSpec.Http.Streams;
    @service namespace S;
    @encode(DateTimeKnownEncoding.rfc7231) scalar HttpDate extends utcDateTime;
    @encode(DateTimeKnownEncoding.unixTimestamp, int32) scalar Unix extends utcDateTime;
    model When { http: HttpDate; unix: Unix }
    model Form { when: HttpPart<When>; http: HttpPart<HttpDate>; unix: HttpPart<Unix>; iso: HttpPart<utcDateTime> }
    @route("/form") @post op form(@header contentType: "multipart/form-data", @multipartBody body: Form): { @header contentType: "multipart/form-data"; @multipartBody body: Form };
    @route("/lines") @post op lines(...JsonlStream<When>): JsonlStream<When>;
  `);
  expect(typecheck(outputs)).toBe("");
  const { createSRouter } = await load(outputs, "server/index.ts");
  const seen: any[] = [];
  const handlers = {
    form: ({ body }: any) => (seen.push(body), body),
    lines: async ({ body, stream }: any) => {
      const items = [];
      for await (const item of body ?? stream) items.push(item);
      seen.push(...items);
      return items;
    },
  };
  const { base } = await listen(createSRouter(new Proxy({}, { get: () => handlers })));
  const http = "Sun, 06 Nov 1994 08:49:37 GMT";
  const form = new FormData();
  form.append("when", new Blob([JSON.stringify({ http, unix: 1 })], { type: "application/json" }));
  form.append("http", http);
  form.append("unix", "1");
  form.append("iso", "2024-01-01T00:00:00.000Z");
  const res = await fetch(`${base}/form`, { method: "POST", body: form });
  const text = await res.text();
  expect([res.status, text]).toEqual([200, expect.any(String)]);
  expect(seen[0]).toEqual({
    when: { http: new Date(http), unix: new Date(1000) },
    http: new Date(http),
    unix: new Date(1000),
    iso: new Date("2024-01-01T00:00:00Z"),
  });
  expect(text).toContain(JSON.stringify({ http, unix: 1 }));
  expect(text).toMatch(new RegExp(`name="http"[^]*?${http}`));
  expect(text).toMatch(/name="unix"[^]*?\r\n\r\n1\r\n/);
  expect(text).toContain("2024-01-01T00:00:00.000Z");
  const lines = await fetch(`${base}/lines`, {
    method: "POST",
    headers: { "content-type": "application/jsonl" },
    body: `${JSON.stringify({ http, unix: 1 })}\n`,
  });
  expect(await lines.text()).toBe(`${JSON.stringify({ http, unix: 1 })}\n`);
  expect(seen[1]).toEqual({ http: new Date(http), unix: new Date(1000) });
});
