import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { nextjs, sseNextjs, versionedNextjs } from "./tester.js";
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
type Style = (typeof styles)[number];

function stub(respond: (n: number) => Response) {
  const calls: { headers: Headers; init: RequestInit; url: string }[] = [];
  const fetch = (async (input: URL | string, init: RequestInit) => {
    calls.push({ headers: new Headers(init.headers), init, url: String(input) });
    return respond(calls.length);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

async function client(style: Style, outputs: Record<string, string>, config: Record<string, unknown>): Promise<any> {
  const mod = await load(outputs, style === "flat" ? "client.ts" : "client/index.ts");
  return style === "flat" ? new mod["SClient"](config) : mod["createSClient"](config).things;
}

const spec = `
  @service namespace S;
  model Inner { text?: string }
  model Pet { name: string; nick?: string; inner?: Inner; born?: utcDateTime; tags?: string[] }
  model Patch { name?: string; nick?: string; inner?: Inner; @encode(DateTimeKnownEncoding.rfc7231) born?: utcDateTime; tags?: string[] }
  @route("/things") interface Things {
    @get get(@header("If-None-Match") ifNoneMatch?: string, @header("If-Modified-Since") since?: utcDateTime): Pet;
    @post create(@header("Repeatability-Request-ID") id: string, @header("Repeatability-First-Sent") sent: utcDateTime): void;
    @patch patch(@header contentType: "application/merge-patch+json", @body pet: Patch): void;
    @delete remove(): void;
  }
`;

describe.each(styles)("%s client: request-helpers", (style) => {
  const compile = async (emitter: Record<string, unknown> = {}, target: Record<string, unknown> = {}) =>
    (
      await nextjs(
        { "client-style": style, features: { ...quiet, "request-helpers": true, retry: true, ...target } },
        emitter,
      ).compile(spec)
    ).outputs;

  it("is off by default", async () => {
    const { outputs } = await nextjs({ "client-style": style }, { features: { zod: true } }).compile(spec);
    expect(Object.values(outputs).join("")).not.toMatch(/MergePatch<|withConditions|repeatabilityRequestId/);
  });

  it("type-checks with every library", async () => {
    for (const emitter of [
      {},
      { features: { zod: true } },
      { features: { zod: true }, "date-type": "date" },
      { features: { effect: true } },
    ]) {
      const on = { "react-query": true, "server-actions": style === "grouped", effect: true };
      const { outputs } = await nextjs(
        { "client-style": style, features: { ...on, "request-helpers": true } },
        emitter,
      ).compile(spec);
      expect(typecheck(outputs, { jsx: "react-jsx", types: ["node"], exactOptionalPropertyTypes: true })).toBe("");
    }
  });

  it("sets conditional headers of operations declaring them", async () => {
    const { calls, fetch } = stub(() => Response.json({ name: "a" }));
    const api = await client(style, await compile(), { baseUrl: "http://x", fetch });
    const at = new Date(Date.UTC(1994, 10, 6, 8, 49, 37));
    const get = (init: object, own?: string) =>
      style === "flat"
        ? api.get(own ? { "If-None-Match": own } : {}, init)
        : api.get(own ? { ifNoneMatch: own } : {}, init);
    await get({ conditions: { ifNoneMatch: ["a", 'W/"b"'], ifModifiedSince: at } });
    expect([calls[0].headers.get("if-none-match"), calls[0].headers.get("if-modified-since")]).toEqual([
      '"a", W/"b"',
      "Sun, 06 Nov 1994 08:49:37 GMT",
    ]);
    expect(calls[0].init).not.toHaveProperty("conditions");
    await get({ conditions: { ifNoneMatch: "*" } }, '"own"');
    expect(calls[1].headers.get("if-none-match")).toBe('"own"');
    await expect((async () => get({ conditions: { ifMatch: "a" } }))()).rejects.toThrow(/if-match/);
    await expect((async () => api.remove({ conditions: { ifMatch: "a" } }))()).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(2);
  });

  it.each([{}, { features: { zod: true }, "date-type": "date" }])(
    "fills Repeatability headers once per call %j",
    async (emitter) => {
      const { calls, fetch } = stub((n) => new Response(null, { status: n === 1 ? 503 : 204 }));
      const api = await client(style, await compile(emitter), {
        baseUrl: "http://x",
        fetch,
        retry: { baseDelay: 1, unsafeMethods: true },
      });
      await api.create();
      const sent = calls.map((c) => [
        c.headers.get("repeatability-request-id"),
        c.headers.get("repeatability-first-sent"),
      ]);
      expect(sent[0][0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(sent[0][1]).toMatch(/^\w{3}, \d{2} \w{3} \d{4} [\d:]{8} GMT$/);
      expect(sent[1]).toEqual(sent[0]);
      await api.create();
      expect(calls[2].headers.get("repeatability-request-id")).not.toBe(sent[0][0]);
      const at = new Date(Date.UTC(1994, 10, 6, 8, 49, 37));
      const time = "date-type" in emitter ? at : at.toUTCString();
      await (style === "flat"
        ? api.create({ "Repeatability-Request-ID": "mine", "Repeatability-First-Sent": time })
        : api.create({ id: "mine", sent: time }));
      expect([
        calls[3].headers.get("repeatability-request-id"),
        calls[3].headers.get("repeatability-first-sent"),
      ]).toEqual(["mine", at.toUTCString()]);
    },
  );

  it.each([{}, { features: { zod: true } }, { features: { zod: true }, "date-type": "date" }])(
    "sends null in merge patches %j",
    async (emitter) => {
      const { calls, fetch } = stub(() => new Response(null, { status: 204 }));
      const outputs = await compile(emitter);
      const api = await client(style, outputs, { baseUrl: "http://x", fetch });
      const patch = (pet: object) =>
        style === "flat"
          ? api.patch(pet, { "Content-Type": "application/merge-patch+json" })
          : api.patch({ contentType: "application/merge-patch+json", pet });
      await patch({ name: "n", nick: null, inner: { text: null }, tags: ["x"] });
      expect(JSON.parse(calls[0].init.body as string)).toEqual({
        name: "n",
        nick: null,
        inner: { text: null },
        tags: ["x"],
      });
      expect(calls[0].headers.get("content-type")).toBe("application/merge-patch+json");
      let dateBody: unknown = { born: "Sun, 06 Nov 1994 08:49:37 GMT", nick: null };
      if ("date-type" in emitter) {
        await patch({ born: new Date(Date.UTC(1994, 10, 6, 8, 49, 37)), nick: null });
        dateBody = JSON.parse(calls[1].init.body as string);
      }
      expect(dateBody).toEqual({ born: "Sun, 06 Nov 1994 08:49:37 GMT", nick: null });
      let rejected = false;
      if (style === "flat" && "features" in emitter) {
        try {
          await patch({ name: 5 });
        } catch {
          rejected = true;
        }
      }
      expect(rejected).toBe(style === "flat" && "features" in emitter);
    },
  );
});

it("Server Actions accept null in merge patches", async () => {
  const { outputs } = await nextjs(
    { features: { "request-helpers": true, "react-query": false } },
    { features: { zod: true } },
  ).compile(spec);
  const { ThingsPatchParamsSchema: schema } = await load(outputs, "client/things.ts");
  const params = (pet: object) => schema.safeParse({ contentType: "application/merge-patch+json", pet }).success;
  expect(params({ nick: null, inner: { text: null } })).toBe(true);
  expect(params({ nick: 5 })).toBe(false);
});

describe.each(styles)("%s client: dates of multipart parts and JSON lines", (style) => {
  it("are sent and read in their declared form", async () => {
    const { outputs } = await sseNextjs(
      { "client-style": style, features: quiet },
      { features: { zod: true }, "date-type": "date" },
    ).compile(`
      using TypeSpec.Http.Streams;
      @service namespace S;
      @encode(DateTimeKnownEncoding.rfc7231) scalar HttpDate extends utcDateTime;
      @encode(DateTimeKnownEncoding.unixTimestamp, int32) scalar Unix extends utcDateTime;
      model When { http: HttpDate; unix: Unix }
      model Form { when: HttpPart<When>; http: HttpPart<HttpDate>; unix: HttpPart<Unix>; iso: HttpPart<utcDateTime> }
      @route("/things") interface Things {
        @route("/form") @post form(@header contentType: "multipart/form-data", @multipartBody body: Form): { @header contentType: "multipart/form-data"; @multipartBody body: Form };
        @route("/lines") @post lines(...JsonlStream<When>): void;
      }
    `);
    expect(typecheck(outputs)).toBe("");
    const http = "Sun, 06 Nov 1994 08:49:37 GMT";
    const wire = { http, unix: 1 };
    const value = { http: new Date(http), unix: new Date(1000) };
    const answer = new FormData();
    answer.append("when", new Blob([JSON.stringify(wire)], { type: "application/json" }));
    answer.append("http", http);
    answer.append("unix", "1");
    answer.append("iso", "2024-01-01T00:00:00.000Z");
    const { calls, fetch } = stub((n) => (n === 1 ? new Response(answer) : new Response(null, { status: 204 })));
    const api = await client(style, outputs, { baseUrl: "http://x", fetch });
    const form = { when: value, http: value.http, unix: value.unix, iso: new Date("2024-01-01T00:00:00Z") };
    expect(await (style === "flat" ? api.form(form) : api.form({ body: form }))).toEqual(form);
    const sent = calls[0].init.body as FormData;
    expect(JSON.parse(await (sent.get("when") as Blob).text())).toEqual(wire);
    expect([sent.get("http"), sent.get("unix"), sent.get("iso")]).toEqual([http, "1", "2024-01-01T00:00:00.000Z"]);
    await (style === "flat" ? api.lines([value]) : api.lines({ body: [value], stream: [value] }));
    expect(await new Response(calls[1].init.body as ReadableStream).text()).toBe(`${JSON.stringify(wire)}\n`);
  });
});

describe.each(styles)("%s client: version: all", (style) => {
  const versions = `
  @service @versioned(Versions) namespace S;
  enum Versions { v1: "1.0", v2: "2.0" }
  model Pet { name: string; @added(Versions.v2) age: int32 }
  @route("/things") interface Things { @get get(): Pet; }
`;

  it("keeps two versions apart in one build", async () => {
    const { outputs } = await versionedNextjs(
      { "client-style": style },
      { version: "all", features: { zod: true, "package-files": true } },
    ).compile(versions);
    const file = style === "flat" ? "index" : "client/index";
    outputs["all.ts"] =
      `export * as v1 from "./v1/${file}"; export * as v2 from "./v2/${file}"; export * as m1 from "./v1/models/index"; export * as m2 from "./v2/models/index";`;
    expect(typecheck(outputs, { jsx: "react-jsx", types: ["node"] })).toBe("");
    const { m1, m2, v1, v2 } = (await load(outputs, "all.ts")) as any;
    expect(m1.PetSchema.safeParse({ name: "a" }).success).toBe(true);
    expect(m2.PetSchema.safeParse({ name: "a" }).success).toBe(false);
    for (const [v, body] of [
      [v1, { name: "a" }],
      [v2, { name: "a", age: 1 }],
    ] as const) {
      const { fetch } = stub(() => Response.json(body));
      const api =
        style === "flat"
          ? new v.SClient({ baseUrl: "http://x", fetch })
          : v.createSClient({ baseUrl: "http://x", fetch }).things;
      expect(await api.get()).toEqual(body);
    }
    const queries = style === "flat" ? "queries.ts" : "client/react-query/queries.ts";
    expect(outputs[`v1/${queries}`]).toContain('["v1", "S"');
    expect(outputs[`v2/${queries}`]).toContain('["v2", "S"');
    const names = ["v1", "v2"].map((v) => (JSON.parse(outputs[`${v}/package.json`]) as { name: string }).name);
    expect(names).toEqual(["s-v1", "s-v2"]);
  });

  it("changes nothing for one version", async () => {
    const { outputs } = await versionedNextjs({ "client-style": style }, { version: "v2" }).compile(versions);
    expect(outputs[style === "flat" ? "queries.ts" : "client/react-query/queries.ts"]).toContain('["S"');
  });
});
