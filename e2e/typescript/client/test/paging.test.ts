import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Effect, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPagingClient } from "../generated/paging/client";
import { createPagingEffectClient } from "../generated/paging/client/effect";
import { PagingClient } from "../generated/paging-flat/client";

const all = [1, 2, 3, 4, 5].map((id) => ({ id, name: `pet${id}` }));

let server: Server;
let baseUrl = "";

/** Serves the paging contract (e2e/spec/paging.tsp). */
beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const q = url.searchParams;
    const send = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    switch (url.pathname) {
      case "/api/pets/links": {
        const page = Number(q.get("page") ?? 1);
        if (page === 1) return send({ items: all.slice(0, 2), links: { next: "pets/links?page=2" } });
        if (page === 2) return send({ items: all.slice(2, 4), links: { next: `${baseUrl}/pets/links?page=3` } });
        return send({ items: all.slice(4) });
      }
      case "/api/pets/tokens": {
        const token = q.get("token");
        if (token === "loop") return send({ items: all.slice(0, 1), nextToken: "loop" });
        if (token === "t1") return send({ items: all.slice(2, 4), nextToken: "t2" });
        if (token === "t2") return send({ items: all.slice(4) });
        return send({ items: all.slice(0, 2), nextToken: "t1" });
      }
      case "/api/pets/offset": {
        const offset = Number(q.get("offset") ?? 0);
        return send({ items: all.slice(offset, offset + Number(q.get("limit") ?? 2)) });
      }
      case "/api/pets/index": {
        const page = Number(q.get("page") ?? 0);
        return send({ items: page < 3 ? [all[page]] : [] });
      }
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(() => server.close());

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const value of iterable) out.push(value);
  return out;
}

describe("paging (grouped client)", () => {
  it("follows next links, tokens, offsets and page indexes", async () => {
    const pets = createPagingClient({ baseUrl }).pets;
    expect(await collect(pets.listByLinkItems())).toEqual(all);
    expect(await collect(pets.listByLinkPages())).toHaveLength(3);
    expect(await collect(pets.listByTokenItems())).toEqual(all);
    await expect(collect(pets.listByTokenItems({ token: "loop" }))).rejects.toThrow("twice");
    expect(await collect(pets.listByOffsetItems({ limit: 2 }))).toEqual(all);
    expect(await collect(pets.listByIndexItems())).toEqual(all.slice(0, 3));
  });

  it("streams items through the Effect client", async () => {
    const effect = createPagingEffectClient({ baseUrl });
    const items = await Effect.runPromise(Stream.runCollect(effect.pets.listByTokenItems()));
    expect([...items]).toEqual(all);
  });
});

describe("paging (flat client)", () => {
  it("follows next links, tokens, offsets and page indexes", async () => {
    const client = new PagingClient({ baseUrl });
    expect(await collect(client.listByLinkItems())).toEqual(all);
    expect(await collect(client.listByTokenItems())).toEqual(all);
    await expect(collect(client.listByTokenItems({ token: "loop" }))).rejects.toThrow("twice");
    expect(await collect(client.listByOffsetItems({ limit: 2 }))).toEqual(all);
    expect(await collect(client.listByIndexItems())).toEqual(all.slice(0, 3));
  });
});
