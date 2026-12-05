import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import expressApp from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { express } from "./tester.js";
import { typecheck } from "./typecheck.js";

const spec = `
  @service namespace Extra;
  model Pet { name: string; age?: int32 = 3; tags?: string[] = #["a"]; kind?: "dog" | "cat" = "dog" }
  model Filter { kind: string; min?: int32 }
  @route("/x") interface Extra {
    @post @route("/tuple") tuple(
      @header contentType: "multipart/form-data",
      @multipartBody body: [HttpPart<string, #{ name: "title" }>, HttpPart<File, #{ name: "photo" }>, HttpPart<int32, #{ name: "n" }>],
    ): { title: string; size: int32; n: int32 };
    @post @route("/mixed") mixed(@header contentType: "multipart/mixed", @multipartBody body: [HttpPart<Pet>, HttpPart<string>]): { pet: Pet; note: string };
    @get @route("/mixed") mixedOut(): { @header contentType: "multipart/mixed"; @multipartBody body: [HttpPart<Pet>, HttpPart<File>] };
    @get @route("/download") download(): File;
    @get @route("/find") find(@query filter: Filter, @header("x-meta") meta: Record<string>, @query pair?: [string, int32]): { filter: Filter; meta: Record<string>; pair?: [string, int32] };
    @post @route("/pets") createPet(@body pet: Pet): Pet;
    @post @route("/note") note(@header contentType: "text/plain", @body text: string): { text: string };
  }
`;

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
let server: Server;
let base: string;
let outputs: Record<string, string>;
const seen: Record<string, unknown> = {};

beforeAll(async () => {
  ({ outputs } = await express({}, { features: { zod: true, defaults: true } }).compile(spec));
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const mod = await import(pathToFileURL(join(dir, "server/index.ts")).href);
  const handlers = {
    extra: {
      tuple: async ({ body }: { body: { item1: string; item2: Blob; item3: number } }) => ({
        title: body.item1,
        size: body.item2.size,
        n: body.item3,
      }),
      mixed: ({ body }: { body: { item1: unknown; item2: string } }) => {
        seen.mixed = body;
        return { pet: body.item1, note: body.item2 };
      },
      mixedOut: () => ({
        item1: { name: "Rex" },
        item2: new File([new Uint8Array([4, 5])], "rex.bin", { type: "application/octet-stream" }),
      }),
      download: () => new File(["hello"], "hello.txt", { type: "text/plain" }),
      find: (params: Record<string, unknown>) => {
        seen.find = params;
        return params;
      },
      createPet: ({ pet }: { pet: unknown }) => {
        seen.pet = pet;
        return pet;
      },
      note: ({ text }: { text: string }) => ({ text }),
    },
  };
  const app = expressApp();
  app.use("/api", mod.createExtraRouter(handlers));
  server = createServer(app);
  server.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(() => {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("generated Express server: tuple multipart, mixed multipart, files, structured parameters, defaults", () => {
  it("typechecks", () => {
    expect(typecheck(outputs)).toBe("");
  });

  it("reads tuple-form multipart bodies by part name into item1, item2, …", async () => {
    const form = new FormData();
    form.append("title", "cat");
    form.append("photo", new File([new Uint8Array([1, 2, 3])], "c.png", { type: "image/png" }));
    form.append("n", "7");
    const res = await fetch(`${base}/x/tuple`, { method: "POST", body: form });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ title: "cat", size: 3, n: 7 });
  });

  it("reads multipart/mixed bodies with unnamed parts by position", async () => {
    const boundary = "b0undary";
    const body = `--${boundary}\r\ncontent-type: application/json\r\n\r\n${JSON.stringify({
      name: "Tom",
    })}\r\n--${boundary}\r\ncontent-type: text/plain\r\n\r\nhi there\r\n--${boundary}--\r\n`;
    const res = await fetch(`${base}/x/mixed`, {
      method: "POST",
      headers: { "content-type": `multipart/mixed; boundary=${boundary}` },
      body,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pet: { name: "Tom", age: 3, tags: ["a"], kind: "dog" }, note: "hi there" });
  });

  it("writes multipart/mixed responses", async () => {
    const res = await fetch(`${base}/x/mixed`);
    const type = res.headers.get("content-type") ?? "";
    expect(type).toMatch(/^multipart\/mixed; boundary=/);
    const boundary = type.split("boundary=")[1].replaceAll('"', "");
    const text = Buffer.from(await res.arrayBuffer()).toString("latin1");
    const parts = text.split(`--${boundary}`).slice(1, -1);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatch(/content-type: application\/json/i);
    expect(parts[0]).toContain(JSON.stringify({ name: "Rex" }));
    expect(parts[1]).toMatch(/content-type: application\/octet-stream/i);
    expect(parts[1].endsWith("\x04\x05\r\n")).toBe(true);
  });

  it("writes Http.File downloads with their type and file name", async () => {
    const res = await fetch(`${base}/x/download`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(res.headers.get("content-disposition")).toMatch(/filename="?hello\.txt"?/);
    expect(await res.text()).toBe("hello");
  });

  it("decodes structured (model, record, tuple) parameters sent as JSON text", async () => {
    const q = new URLSearchParams({ filter: JSON.stringify({ kind: "dog", min: 2 }), pair: JSON.stringify(["a", 1]) });
    const res = await fetch(`${base}/x/find?${q}`, { headers: { "x-meta": JSON.stringify({ a: "1" }) } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ filter: { kind: "dog", min: 2 }, meta: { a: "1" }, pair: ["a", 1] });
    const bad = await fetch(`${base}/x/find?filter=${encodeURIComponent(JSON.stringify({ min: 2 }))}`, {
      headers: { "x-meta": "{}" },
    });
    expect(bad.status).toBe(400);
    const malformed = await fetch(`${base}/x/find?filter=nope`, { headers: { "x-meta": "{}" } });
    expect(malformed.status).toBe(400);
  });

  it("fills property defaults when decoding request bodies (features.defaults)", async () => {
    const res = await fetch(`${base}/x/pets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Rex" }),
    });
    expect(res.status).toBe(200);
    expect(seen.pet).toEqual({ name: "Rex", age: 3, tags: ["a"], kind: "dog" });
    expect(await res.json()).toEqual({ name: "Rex", age: 3, tags: ["a"], kind: "dog" });
  });

  it("reads text request bodies", async () => {
    const res = await fetch(`${base}/x/note`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "héllo",
    });
    expect(await res.json()).toEqual({ text: "héllo" });
  });
});
