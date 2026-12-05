import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import expressApp from "express";
import { afterAll, describe, expect, it } from "vitest";
import { express } from "./tester.js";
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

async function listen(router: expressApp.Router): Promise<string> {
  const server = createServer(expressApp().use(router));
  servers.push(server);
  server.listen(0);
  await new Promise((r) => server.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const xmlSpec = `
  @service namespace Shop;
  @encodedName("application/xml", "Pet") model Pet { @encodedName("application/xml", "pet-name") name: string; age: int32; tags: string[] }
  @error model Bad { @statusCode _: 409; @header contentType: "application/xml"; @body body: Problem }
  model Problem { message: string }
  @route("/pets") interface Pets {
    @post create(@header contentType: "application/xml", @body pet: Pet): { @header contentType: "application/xml"; @body pet: Pet } | Bad;
  }
`;
const petXml = "<Pet><pet-name>a &amp; b</pet-name><age>3</age><tags><string>x</string></tags></Pet>";

describe("XML bodies", () => {
  it.each([{}, { zod: true }, { effect: true }])("reads and writes XML %j", async (features) => {
    const { outputs } = await express({}, { features }).compile(xmlSpec);
    expect(typecheck(outputs)).toBe("");
    const { createShopRouter } = await load(outputs, "server/index.ts");
    const seen: unknown[] = [];
    let fails = false;
    const base = await listen(
      createShopRouter({
        pets: {
          create: ({ pet }: { pet: unknown }) => {
            seen.push(pet);
            if (fails) throw new Error("unexpected");
            return pet;
          },
        },
      }),
    );
    const post = (body: string, type = "application/xml") =>
      fetch(`${base}/pets`, { method: "POST", headers: { "content-type": type }, body });
    const res = await post(petXml, "application/xml; charset=utf-8");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    expect(await res.text()).toContain(petXml);
    expect(seen).toEqual([{ name: "a & b", age: 3, tags: ["x"] }]);
    expect(
      (
        await post(
          '<!DOCTYPE Pet [<!ENTITY e SYSTEM "file:///etc/passwd">]><Pet><pet-name>&e;</pet-name><age>3</age><tags/></Pet>',
        )
      ).status,
    ).toBe(400);
    expect((await post("<Pet><pet-name>a")).status).toBe(400);
    expect((await post("{}", "application/json")).status).toBeGreaterThanOrEqual(400);
    fails = true;
    expect((await post(petXml)).status).toBe(500);
    expect(seen).toHaveLength(2);
  });

  it("writes declared errors as XML", async () => {
    const { outputs } = await express({}, { features: { zod: true } }).compile(xmlSpec);
    outputs["all.ts"] = 'export * from "./server/index"; export * as errors from "./api/errors";';
    const all = await load(outputs, "all.ts");
    const ErrorClass = all["errors"].BadError ?? all["errors"].ProblemError;
    const base = await listen(
      all["createShopRouter"]({
        pets: {
          create: () => {
            throw new ErrorClass(409, { message: "no <more>" });
          },
        },
      }),
    );
    const res = await fetch(`${base}/pets`, {
      method: "POST",
      headers: { "content-type": "application/xml" },
      body: petXml,
    });
    expect(res.status).toBe(409);
    expect(res.headers.get("content-type")).toContain("application/xml");
    expect(await res.text()).toContain("<message>no &lt;more&gt;</message>");
  });
});

describe("operations sharing a verb and path", () => {
  it("dispatches by Accept and by Content-Type", async () => {
    const { outputs } = await express({}, { features: { zod: true } }).compile(`
      @service namespace Shop;
      model Pet { name: string }
      @sharedRoute @get @route("/pic/{id}") op asPng(@path id: string, @header accept: "image/png"): { @header contentType: "image/png"; @body bytes: bytes };
      @sharedRoute @get @route("/pic/{key}") op asJson(@path key: string, @header accept: "application/json"): Pet;
      @sharedRoute @post @route("/up") op upJson(@header contentType: "application/json", @body pet: Pet): { kind: string };
      @sharedRoute @post @route("/up") op upText(@header contentType: "text/plain", @body text: string): { kind: string };
    `);
    expect(typecheck(outputs)).toBe("");
    const { createShopRouter } = await load(outputs, "server/index.ts");
    const handlers = {
      asPng: ({ id }: { id: string }) => new TextEncoder().encode(`png${id}`),
      asJson: ({ key }: { key: string }) => ({ name: key }),
      upJson: ({ pet }: { pet: { name: string } }) => ({ kind: `json ${pet.name}` }),
      upText: ({ text }: { text: string }) => ({ kind: `text ${text}` }),
    };
    const property = /readonly (\w+): \w+Handlers|  (\w+): \w+Handlers;/.exec(outputs["server/shop.ts"]);
    const base = await listen(createShopRouter({ [(property?.[1] ?? property?.[2])!]: handlers }));
    const pic = async (accept: string) => {
      const res = await fetch(`${base}/pic/7`, { headers: { accept } });
      return res.ok ? res.text() : res.status;
    };
    const png = "png7";
    const json = '{"name":"7"}';
    expect(await pic("image/png")).toBe(png);
    expect(await pic("application/json")).toBe(json);
    expect(await pic("*/*")).toBe(png);
    expect(await pic("image/*")).toBe(png);
    expect(await pic("application/*;q=0.9, image/png;q=0.2")).toBe(json);
    expect(await pic("image/png;q=0, */*")).toBe(json);
    expect(await pic("text/html")).toBe(406);
    const up = async (type: string, body: string) => {
      const res = await fetch(`${base}/up`, { method: "POST", headers: { "content-type": type }, body });
      return res.ok ? ((await res.json()) as { kind: string }).kind : res.status;
    };
    expect(await up("application/json; charset=utf-8", '{"name":"rex"}')).toBe("json rex");
    expect(await up("text/plain", "hi")).toBe("text hi");
    expect(await up("application/pdf", "x")).toBe(415);
  });

  it("warns about an operation nothing tells apart", async () => {
    const [{ outputs }, diagnostics] = await express().compileAndDiagnose(`
      @service namespace Shop;
      @sharedRoute @get @route("/a") op one(@query x?: string): { one: string };
      @sharedRoute @get @route("/a") op two(@query y?: string): { two: string };
    `);
    expect(diagnostics.map((d) => d.code)).toContain(
      "@abhigyakrishna/tspgen-ts-express-server/express-server-unsupported",
    );
    expect(outputs["server/shop.ts"].match(/router\.get\(/g)).toHaveLength(1);
  });
});

const mockSpec = `
  @service namespace Shop;
  union Species { "dog", "cat" }
  model Pet {
    @minLength(8) @maxLength(9) name: string;
    @pattern("^[A-Z]{2}-\\\\d{3,}$") code: string;
    @minValue(5) @maxValue(6) rank: int32;
    species: Species;
    born: utcDateTime;
    @minItems(2) tags: string[];
    parent?: Pet;
  }
  @route("/pets") interface Pets {
    @get list(): Pet[];
    @get @route("/one") one(): { @statusCode _: 200; @header("x-count") count: int32; @body pet: Pet } | { @statusCode _: 204 };
    @get @route("/raw") raw(): { @header contentType: "application/octet-stream"; @body bytes: bytes };
    @delete remove(): void;
  }
`;

describe("mocks", () => {
  it("is off by default", async () => {
    const { outputs } = await express().compile(mockSpec);
    expect(outputs["server/mocks.ts"]).toBeUndefined();
    expect(outputs["server/main.ts"]).toBeUndefined();
  });

  it.each([
    [{}, {}],
    [{ zod: true }, {}],
    [{ zod: true }, { "date-type": "date" }],
    [{ effect: true }, {}],
  ])("serves values that fit the schema %j %j", async (features, extra) => {
    const { outputs } = await express({ features: { mocks: true } }, { features, ...extra }).compile(mockSpec);
    expect(typecheck(outputs)).toBe("");
    const { createShopRouter } = await load(outputs, "server/index.ts");
    const { mockShopApiHandlers } = await load(outputs, "server/mocks.ts");
    const base = await listen(createShopRouter(mockShopApiHandlers, { validateResponses: true }));
    const pet = { name: "samplesa", rank: 5, species: "dog", tags: ["sample", "sample"] };
    const list = await fetch(`${base}/pets`);
    expect(list.status).toBe(200);
    const [first] = (await list.json()) as Record<string, string>[];
    expect(first).toMatchObject(pet);
    expect(first["code"]).toMatch(/^[A-Z]{2}-\d{3,}$/);
    const one = await fetch(`${base}/pets/one`);
    expect([one.status, one.headers.get("x-count")]).toEqual([200, "1"]);
    expect(await (await fetch(`${base}/pets/raw`)).text()).toBe("sample");
    expect((await fetch(`${base}/pets`, { method: "DELETE" })).status).toBe(204);
  });

  it("main.ts starts a server", async () => {
    const { outputs } = await express({ features: { mocks: true } }).compile(mockSpec);
    process.env["PORT"] = "0";
    const { server } = await load(outputs, "server/main.ts");
    servers.push(server);
    if (!server.listening) await new Promise((r) => server.once("listening", r));
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/pets`);
    expect(res.status).toBe(200);
  });
});
