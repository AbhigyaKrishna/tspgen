import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import expressApp from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { versionedExpress } from "./tester.js";

const spec = `
  @service @versioned(Versions) namespace Library;
  enum Versions { v1: "2024-01-01", v2: "2024-06-01" }
  model Book { id: int64; title: string }
  @route("/books") interface Books {
    @get list(@query limit?: int32): Book[];
    @get @route("{id}") get(@path id: int64, @header("x-api-version") version?: string): Book;
  }
`;

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
const servers: Server[] = [];
const bases: Record<string, string> = {};

async function start(
  name: string,
  targetOptions: Record<string, unknown>,
  routerOptions: Record<string, unknown> = {},
) {
  const { outputs } = await versionedExpress(targetOptions).compile(spec);
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, name, path)), { recursive: true });
    writeFileSync(join(dir, name, path), content);
  }
  const mod = await import(pathToFileURL(join(dir, name, "server/index.ts")).href);
  const app = expressApp();
  const book = { id: 1, title: "Dune" };
  app.use(mod.createLibraryRouter({ books: { list: () => [book], get: () => book } }, routerOptions));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  servers.push(server);
  bases[name] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  await start("header", { "api-version": { in: "header", name: "X-Api-Version" } });
  await start("query", { "api-version": { in: "query", name: "api-version" } });
  await start("off", { "api-version": { in: "header", name: "X-Api-Version" } }, { validateApiVersion: false });
}, 300000);

afterAll(() => {
  for (const server of servers) server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("generated Express server api-version (runtime)", () => {
  it("accepts the served version in the header", async () => {
    const res = await fetch(`${bases.header}/books`, { headers: { "x-api-version": "2024-06-01" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: 1, title: "Dune" }]);
  });

  it("answers 400 with a clear message when the header is missing or different", async () => {
    const missing = await fetch(`${bases.header}/books`);
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ message: 'Missing X-Api-Version header: expected "2024-06-01"' });
    const other = await fetch(`${bases.header}/books`, { headers: { "x-api-version": "2024-01-01" } });
    expect(other.status).toBe(400);
    expect(await other.json()).toEqual({ message: 'Unsupported X-Api-Version header: expected "2024-06-01"' });
  });

  it("leaves operations that declare the header parameter themselves alone", async () => {
    const res = await fetch(`${bases.header}/books/1`);
    expect(res.status).toBe(200);
  });

  it("validates the query parameter", async () => {
    expect((await fetch(`${bases.query}/books?api-version=2024-06-01&limit=1`)).status).toBe(200);
    const missing = await fetch(`${bases.query}/books`);
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ message: 'Missing api-version query parameter: expected "2024-06-01"' });
    expect((await fetch(`${bases.query}/books?api-version=nope`)).status).toBe(400);
  });

  it("can be switched off through the router options", async () => {
    expect((await fetch(`${bases.off}/books`)).status).toBe(200);
    expect((await fetch(`${bases.off}/books`, { headers: { "x-api-version": "other" } })).status).toBe(200);
  });
});
