import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import expressApp from "express";
import { afterAll, describe, expect, it } from "vitest";
import { streamExpress, TARGET, StreamTester } from "./tester.js";
import { typecheck } from "./typecheck.js";

const spec = `
  using TypeSpec.Http.Streams;
  @service namespace Shop;
  enum Kind { book, pen }
  model Item { @minLength(2) name: string; kind: Kind; added?: utcDateTime }
  model Upload { photo: HttpPart<File>; item: HttpPart<Item> }
  @route("/items") interface Items {
    @get list(@query @minValue(1) limit?: int32, @query kind?: Kind): Item[];
    @post create(@body item: Item): Item;
    @post @route("/upload") upload(@header contentType: "multipart/form-data", @multipartBody body: Upload): { name: string };
    @post @route("/ingest") ingest(...JsonlStream<Item>): { count: int32 };
    @get @route("/bad") bad(): Item;
  }
`;

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
const servers: Server[] = [];
afterAll(() => {
  for (const s of servers) s.close();
  rmSync(dir, { recursive: true, force: true });
});

async function start(name: string, emitter: Record<string, unknown>, target: Record<string, unknown> = {}) {
  const { outputs } = await StreamTester.emit("@abhigyakrishna/tspgen-typescript", {
    targets: [{ [TARGET]: target }],
    ...emitter,
  }).compile(spec);
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, name, path)), { recursive: true });
    writeFileSync(join(dir, name, path), content);
  }
  const mod = await import(pathToFileURL(join(dir, name, "server/index.ts")).href);
  const seen: Record<string, unknown> = {};
  const errors: unknown[] = [];
  const app = expressApp();
  app.use(
    mod.createShopRouter(
      {
        items: {
          list: (params: unknown) => {
            seen.list = params;
            return [{ name: "Dune", kind: "book" }];
          },
          create: ({ item }: { item: unknown }) => {
            seen.create = item;
            return item;
          },
          upload: ({ body }: { body: { item: { name: string } } }) => ({ name: body.item.name }),
          ingest: async ({ body }: { body: AsyncIterable<unknown> }) => {
            let count = 0;
            for await (const _ of body) count++;
            return { count };
          },
          bad: () => ({ name: "x", kind: "car" }),
        },
      },
      {
        validateResponses: true,
        onError: (error: unknown, { res }: { res: { status(n: number): { end(): void } } }) => {
          errors.push(error);
          res.status(500).end();
        },
      },
    ),
  );
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  return { outputs, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, errors };
}

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("Express server validating with Effect schemas", () => {
  it("validates parameters, bodies, multipart parts, JSON Lines items and responses", async () => {
    const { outputs, base, seen, errors } = await start("effect", { features: { effect: true } });
    const service = outputs["server/shop.ts"];
    expect(service).not.toContain("zod");
    expect(service).toContain("const ItemsListParamsSchema = Schema.Struct({");
    expect(outputs["server/runtime.ts"]).toContain('import { Schema } from "effect";');
    expect(typecheck(outputs)).toBe("");

    expect(await (await fetch(`${base}/items?limit=2&kind=pen`)).json()).toEqual([{ name: "Dune", kind: "book" }]);
    expect(seen.list).toEqual({ limit: 2, kind: "pen" });
    const badQuery = await fetch(`${base}/items?limit=0`);
    expect(badQuery.status).toBe(400);
    const issues = (await badQuery.json()).issues as { path: unknown[] }[];
    expect(issues[0].path).toEqual(["limit"]);
    expect((await fetch(`${base}/items?kind=car`)).status).toBe(400);

    expect((await post(`${base}/items`, { name: "Pen", kind: "pen" })).status).toBe(200);
    const badBody = await post(`${base}/items`, { name: "P", kind: "pen" });
    expect(badBody.status).toBe(400);
    expect((await badBody.json()).message).toBe("request body is invalid");

    const form = new FormData();
    form.append("photo", new Blob(["x"]));
    form.append("item", new Blob([JSON.stringify({ name: "ok", kind: "book" })], { type: "application/json" }));
    expect(await (await fetch(`${base}/items/upload`, { method: "POST", body: form })).json()).toEqual({ name: "ok" });
    const badForm = new FormData();
    badForm.append("photo", new Blob(["x"]));
    badForm.append("item", new Blob([JSON.stringify({ name: "ok", kind: 1 })], { type: "application/json" }));
    expect((await fetch(`${base}/items/upload`, { method: "POST", body: badForm })).status).toBe(400);

    const lines = (items: unknown[]) =>
      fetch(`${base}/items/ingest`, {
        method: "POST",
        headers: { "content-type": "application/jsonl" },
        body: items.map((i) => JSON.stringify(i)).join("\n"),
      });
    expect(
      await (
        await lines([
          { name: "aa", kind: "pen" },
          { name: "bb", kind: "book" },
        ])
      ).json(),
    ).toEqual({ count: 2 });
    expect((await lines([{ name: "a", kind: "pen" }])).status).toBe(400);

    expect((await fetch(`${base}/items/bad`)).status).toBe(500);
    expect((errors.at(-1) as Error).name).toBe("ResponseValidationError");
  });

  it("can be chosen over zod, decoding dates with the Effect schemas", async () => {
    const { outputs, base, seen } = await start(
      "both",
      { features: { zod: true, effect: true }, "date-type": "date" },
      { "schema-library": "effect" },
    );
    expect(outputs["server/shop.ts"]).toContain("Schema.Struct({");
    expect(outputs["server/shop.ts"]).not.toContain("z.object");
    expect(typecheck(outputs)).toBe("");
    const res = await post(`${base}/items`, { name: "Pen", kind: "pen", added: "2024-01-02T03:04:05.000Z" });
    expect(await res.json()).toEqual({ name: "Pen", kind: "pen", added: "2024-01-02T03:04:05.000Z" });
    expect((seen.create as { added: unknown }).added).toBeInstanceOf(Date);
  });

  it("warns when the chosen library's schemas are not generated", async () => {
    const [, diagnostics] = await streamExpress(
      { "schema-library": "effect" },
      { features: { zod: true } },
    ).compileAndDiagnose(spec);
    expect(diagnostics.map((d) => d.code)).toEqual(["@abhigyakrishna/tspgen-core/unsupported-feature"]);
  });
});
