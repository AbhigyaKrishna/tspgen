import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { nextjs } from "./tester.js";
import { typecheck } from "./typecheck.js";

const spec = `
  @service namespace S;
  @route("/items") interface Items {
    @get @route("/opt/{id}") simple(@path id?: string, @query q?: string): void;
    @get @route("/seg{/id}/x") segment(@path id?: string): void;
    @get @route("/files/{+path}") reserved(@path path: string): void;
    @get @route("/m{;color}") matrix(@path color?: string): void;
    @get @route("/both/{a}{/b}") both(@path a: string, @path b?: int32): void;
  }
`;

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function write(sub: string, outputs: Record<string, string>): string {
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, sub, path)), { recursive: true });
    writeFileSync(join(dir, sub, path), content);
  }
  return join(dir, sub);
}

function stub() {
  const urls: string[] = [];
  const fetch = (async (input: URL | string) => {
    const url = new URL(String(input));
    urls.push(url.pathname + url.search);
    return new Response(null, { status: 204 });
  }) as typeof globalThis.fetch;
  return { urls, fetch };
}

describe("URI template paths and optional path parameters", () => {
  it("type-check in both styles", async () => {
    for (const target of [{}, { "client-style": "flat" }]) {
      const { outputs } = await nextjs(target, { features: { zod: true } }).compile(spec);
      expect(typecheck(outputs, { exactOptionalPropertyTypes: true, types: ["node"] })).toBe("");
    }
  });

  it("expands paths in the grouped client", async () => {
    const { outputs } = await nextjs({ features: { "react-query": false, "server-actions": false } }).compile(spec);
    const module = await import(pathToFileURL(join(write("grouped", outputs), "client/index.ts")).href);
    const { urls, fetch } = stub();
    const api = module.createSClient({ baseUrl: "http://x", fetch });
    await api.items.simple({ id: "a b" });
    await api.items.simple({ q: "1" });
    await api.items.segment({ id: "s" });
    await api.items.segment();
    await api.items.reserved({ path: "dir/file name.txt" });
    await api.items.matrix({ color: "red" });
    await api.items.matrix();
    await api.items.both({ a: "x", b: 2 });
    await api.items.both({ a: "x" });
    expect(urls).toEqual([
      "/items/opt/a%20b",
      "/items/opt/?q=1",
      "/items/seg/s/x",
      "/items/seg/x",
      "/items/files/dir/file%20name.txt",
      "/items/m;color=red",
      "/items/m",
      "/items/both/x/2",
      "/items/both/x",
    ]);
  });

  it("takes optional path parameters positionally in the flat client", async () => {
    const { outputs } = await nextjs(
      { "client-style": "flat", features: { "react-query": false } },
      { layout: "single-file" },
    ).compile(spec);
    const module = await import(pathToFileURL(join(write("flat", outputs), "client.ts")).href);
    const { urls, fetch } = stub();
    const api = new module.SClient({ baseUrl: "http://x", fetch });
    await api.simple(undefined, { q: "1" });
    await api.segment("s");
    await api.segment(undefined);
    await api.both("x", 3);
    expect(urls).toEqual(["/items/opt/?q=1", "/items/seg/s/x", "/items/seg/x", "/items/both/x/3"]);
  });
});
