import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { nextjs } from "./tester.js";
import { typecheck } from "./typecheck.js";

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
function write(outputs: Record<string, string>): string {
  const root = join(dir, String(count++));
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}
const importFrom = (root: string, file: string) => import(pathToFileURL(join(root, file)).href);

const spec = `
  @service namespace Bank;
  model Account { id: int64; balance: decimal; ids: int64[]; count: uint64; ratio?: float64 }
  @route("/accounts") interface Accounts {
    @get @route("/{id}") read(@path id: int64, @query after?: int64, @header("x-total") total?: int64): Account;
    @post create(@body account: Account): { @statusCode _: 201; @header("x-id") id: int64; @body account: Account };
    @get @route("/count") count(): int64;
  }
`;

const WIRE =
  '{"id":9007199254740993,"balance":12.50,"ids":[1,9007199254740995],"count":18446744073709551615,"ratio":0.5}';
const respond = (text: string, init: ResponseInit = {}) => {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return new Response(text, { ...init, headers });
};

describe("big-numbers Next.js client", () => {
  it("type-checks grouped (React Query, Server Actions) and flat (React Query, Effect) clients", async () => {
    for (const mode of ["bigint", "string"]) {
      const grouped = await nextjs(
        { features: { "react-query": true, "server-actions": true, effect: true } },
        { features: { zod: true, effect: true }, "big-numbers": mode },
      ).compile(spec);
      expect(typecheck(grouped.outputs, { types: ["node"] })).toBe("");
      const flat = await nextjs(
        { "client-style": "flat", features: { "react-query": true, effect: true } },
        { features: { zod: true, effect: true }, "big-numbers": mode },
      ).compile(spec);
      expect(typecheck(flat.outputs)).toBe("");
    }
  }, 600_000);

  it("warns without zod", async () => {
    const [, diagnostics] = await nextjs(
      {},
      { features: { effect: true }, "big-numbers": "bigint" },
    ).compileAndDiagnose(spec);
    expect(
      diagnostics.some(
        (d) => d.code === "@abhigyakrishna/tspgen-core/unsupported-feature" && d.message.includes("Next.js client"),
      ),
    ).toBe(true);
  });

  describe("grouped (bigint)", async () => {
    const { outputs } = await nextjs(
      { features: { "react-query": true, "server-actions": true } },
      { features: { zod: true }, "big-numbers": "bigint" },
    ).compile(spec);
    const root = write(outputs);
    const mod = {
      ...(await importFrom(root, "client/index.ts")),
      ...(await importFrom(root, "client/react-query/queries.ts")),
      ...(await importFrom(root, "client/actions/accounts.ts")),
      ...(await importFrom(root, "client/actions/server-client.ts")),
    };

    it("Server Actions validate bigint input (bounds, sign) and forward exact values", async () => {
      const fetch = vi.fn(async (_url: URL, init: RequestInit) =>
        respond(init.body as string, { status: 201, headers: { "x-id": "9007199254740993" } }),
      );
      mod.configureBankActions({ baseUrl: "http://x", fetch });
      const account = { id: 9007199254740993n, balance: "1.5", ids: [], count: 1n };
      expect(await mod.accountsCreateAction({ account })).toEqual({
        ok: true,
        data: { status: 201, headers: { id: 9007199254740993n }, body: account },
      });
      expect(fetch.mock.calls[0][1].body).toBe('{"id":9007199254740993,"balance":1.5,"ids":[],"count":1}');
      expect(await mod.accountsCreateAction({ account: { ...account, count: -1n } })).toMatchObject({
        ok: false,
        status: 400,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("decodes responses exactly (even with validate: false) and sends exact parameters", async () => {
      const fetch = vi.fn(async () => respond(WIRE));
      const api = mod.createBankClient({ baseUrl: "http://x", fetch, validate: false });
      const account = await api.accounts.read({
        id: 9007199254740993n,
        after: 9007199254740995n,
        total: 18446744073709551615n,
      });
      expect(account).toEqual({
        id: 9007199254740993n,
        balance: "12.50",
        ids: [1n, 9007199254740995n],
        count: 18446744073709551615n,
        ratio: 0.5,
      });
      const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
      expect(url.pathname).toBe("/accounts/9007199254740993");
      expect(url.searchParams.get("after")).toBe("9007199254740995");
      expect(new Headers(init.headers).get("x-total")).toBe("18446744073709551615");
    });

    it("encodes bodies as exact JSON numbers and reads exact headers and root numbers", async () => {
      const fetch = vi.fn(async (_url: URL, init: RequestInit) =>
        init.method === "POST"
          ? respond(init.body as string, { status: 201, headers: { "x-id": "9007199254740993" } })
          : respond("9007199254740993"),
      );
      const api = mod.createBankClient({ baseUrl: "http://x", fetch });
      const account = {
        id: 9007199254740993n,
        balance: "0.1000000000000000000001",
        ids: [9007199254740995n],
        count: 0n,
      };
      const created = await api.accounts.create({ account });
      const [, init] = fetch.mock.calls[0];
      expect(init.body).toBe(
        '{"id":9007199254740993,"balance":0.1000000000000000000001,"ids":[9007199254740995],"count":0}',
      );
      expect(created).toEqual({ status: 201, headers: { id: 9007199254740993n }, body: account });
      expect(await api.accounts.count()).toBe(9007199254740993n);
    });

    it("query keys hold no bigint (TanStack hashes keys with JSON.stringify)", async () => {
      const key = mod.bankKeys.accounts.read({ id: 9007199254740993n });
      expect(JSON.stringify(key)).toContain('{"id":{"bigint":"9007199254740993"}}');
    });
  });

  for (const mode of ["bigint", "string"] as const) {
    describe(`flat (${mode})`, async () => {
      const { outputs } = await nextjs(
        { "client-style": "flat", features: { "react-query": true } },
        { features: { zod: true }, "big-numbers": mode },
      ).compile(spec);
      const root = write(outputs);
      const mod = await importFrom(root, "index.ts");
      const n = (text: string) => (mode === "bigint" ? BigInt(text) : text);

      it("decodes responses exactly and sends exact parameters", async () => {
        const fetch = vi.fn(async () => respond(WIRE));
        const api = new mod.BankClient({ baseUrl: "http://x", fetch });
        const account = await api.read(
          n("9007199254740993"),
          { after: n("9007199254740995") },
          { "x-total": n("18446744073709551615") },
        );
        expect(account).toEqual({
          id: n("9007199254740993"),
          balance: "12.50",
          ids: [n("1"), n("9007199254740995")],
          count: n("18446744073709551615"),
          ratio: 0.5,
        });
        const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("http://x/accounts/9007199254740993?after=9007199254740995");
        expect(new Headers(init.headers).get("x-total")).toBe("18446744073709551615");
      });

      it("encodes bodies as exact JSON numbers", async () => {
        const fetch = vi.fn(async (_url: string, init: RequestInit) =>
          respond(init.body as string, { status: 201, headers: { "x-id": "9007199254740993" } }),
        );
        const api = new mod.BankClient({ baseUrl: "http://x", fetch });
        const account = { id: n("9007199254740993"), balance: "12.50", ids: [n("9007199254740995")], count: n("0") };
        const created = await api.create(account);
        const [, init] = fetch.mock.calls[0];
        expect(init.body).toBe('{"id":9007199254740993,"balance":12.50,"ids":[9007199254740995],"count":0}');
        expect(created).toEqual({ status: 201, headers: { id: n("9007199254740993") }, body: account });
      });
    });
  }
});
