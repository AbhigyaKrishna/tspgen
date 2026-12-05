import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import expressApp from "express";
import { afterAll, describe, expect, it } from "vitest";
import { express } from "./tester.js";
import { typecheck } from "./typecheck.js";

const spec = `
  @service namespace Ledger;
  model Entry { id: int64; amount: decimal; ids: int64[]; @maxValue(18446744073709551615) count: uint64; ratio?: float64 }
  @route("/entries") interface Entries {
    @get @route("/{id}") read(@path id: int64, @query after?: int64, @header("x-total") total?: int64, @query(#{ explode: true }) tags?: int64[]): Entry;
    @post create(@body entry: Entry): { @statusCode _: 201; @header("x-id") id: int64; @body entry: Entry };
    @get @route("/count") count(): int64;
  }
`;

const dirs: string[] = [];
const servers: Server[] = [];
afterAll(() => {
  for (const s of servers) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function start(emitterOptions: Record<string, unknown>, seen: Record<string, unknown>): Promise<string> {
  const { outputs } = await express({}, emitterOptions).compile(spec);
  const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
  dirs.push(dir);
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const mod = await import(pathToFileURL(join(dir, "server/index.ts")).href);
  const big = emitterOptions["big-numbers"] === "bigint";
  const app = expressApp();
  app.use(
    mod.createLedgerRouter({
      entries: {
        read: (params: Record<string, unknown>) => {
          seen.read = params;
          return {
            id: params.id,
            amount: "0.1000000000000000000001",
            ids: [params.id],
            count: big ? 18446744073709551615n : "18446744073709551615",
            ratio: 1.5,
          };
        },
        create: (params: { entry: { id: unknown } }) => {
          seen.create = params;
          return { status: 201, body: params.entry, headers: { id: params.entry.id } };
        },
        count: () => (big ? 9007199254740993n : "9007199254740993"),
      },
    }),
  );
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const BODY =
  '{"id":9007199254740993,"amount":12.50,"ids":[1,9007199254740995],"count":18446744073709551615,"ratio":0.5}';

for (const [label, options] of [
  ["zod bigint", { features: { zod: true }, "big-numbers": "bigint" }],
  ["Effect bigint", { features: { effect: true }, "big-numbers": "bigint" }],
  ["zod string", { features: { zod: true }, "big-numbers": "string" }],
] as const) {
  describe(`big-numbers Express server (${label})`, () => {
    const seen: Record<string, unknown> = {};
    const big = options["big-numbers"] === "bigint";
    const n = (text: string) => (big ? BigInt(text) : text);
    let base = "";

    it("decodes JSON bodies exactly and writes exact JSON numbers", async () => {
      base = await start(options, seen);
      const res = await fetch(`${base}/entries`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: BODY,
      });
      expect(res.status).toBe(201);
      expect(res.headers.get("x-id")).toBe("9007199254740993");
      expect(await res.text()).toBe(BODY);
      const entry = (seen.create as { entry: Record<string, unknown> }).entry;
      expect(entry.id).toBe(n("9007199254740993"));
      expect(entry.ids).toEqual([n("1"), n("9007199254740995")]);
      expect(entry.amount).toBe("12.50");
      expect(entry.count).toBe(n("18446744073709551615"));
      expect(entry.ratio).toBe(0.5);
    });

    it("decodes path, query and header parameters exactly", async () => {
      const res = await fetch(`${base}/entries/9007199254740993?after=9007199254740995&tags=1&tags=9007199254740997`, {
        headers: { "x-total": "18446744073709551615" },
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(
        '{"id":9007199254740993,"amount":0.1000000000000000000001,"ids":[9007199254740993],"count":18446744073709551615,"ratio":1.5}',
      );
      expect(seen.read).toMatchObject({
        id: n("9007199254740993"),
        after: n("9007199254740995"),
        total: n("18446744073709551615"),
        tags: [n("1"), n("9007199254740997")],
      });
    });

    it("writes a root number exactly", async () => {
      const res = await fetch(`${base}/entries/count`);
      expect(await res.text()).toBe("9007199254740993");
    });

    it("rejects values outside the declared range or kind with 400", async () => {
      const post = (body: string) =>
        fetch(`${base}/entries`, { method: "POST", headers: { "content-type": "application/json" }, body });
      expect((await post(BODY.replace('"count":18446744073709551615', '"count":18446744073709551616'))).status).toBe(
        400,
      );
      expect((await post(BODY.replace('"count":18446744073709551615', '"count":-1'))).status).toBe(400);
      expect((await post(BODY.replace('"id":9007199254740993', '"id":1.5'))).status).toBe(400);
      expect((await fetch(`${base}/entries/abc`)).status).toBe(400);
    });
  });
}

describe("big-numbers Express server (emitted source)", () => {
  it("type-checks with zod and Effect, both modes", async () => {
    for (const features of [{ zod: true }, { effect: true }]) {
      for (const mode of ["bigint", "string"]) {
        const { outputs } = await express({}, { features, "big-numbers": mode }).compile(spec);
        expect(outputs["server/runtime.ts"]).toContain("exactJson(limit)");
        expect(typecheck(outputs, { types: ["node"] })).toBe("");
      }
    }
  }, 600_000);
});
