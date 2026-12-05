import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NotFoundError as NotFoundV1 } from "../generated/versioned-v1/api/errors";
import { createLibraryClient as clientV1 } from "../generated/versioned-v1/client";
import { createLibraryRouter as routerV1 } from "../generated/versioned-v1/server";
import { NotFoundError as NotFoundV2 } from "../generated/versioned-v2/api/errors";
import { createLibraryClient as clientV2 } from "../generated/versioned-v2/client";
import { createLibraryRouter as routerV2 } from "../generated/versioned-v2/server";
import { serve } from "./harness";
import type { Running } from "./harness";

let v1: Running;
let v2: Running;
const seen: Record<string, unknown> = {};

beforeAll(async () => {
  v1 = await serve(
    routerV1({
      books: {
        list: (params) => {
          seen.listV1 = params;
          return { items: [{ id: 1, name: "Dune", genre: "fiction", shelf: "A1", author: "Herbert", pages: 412 }] };
        },
        get: ({ id }) => {
          if (id !== 1) throw new NotFoundV1(404, { message: `no book ${id}` });
          return { id, name: "Dune", genre: "fiction", author: "Herbert", pages: 412 };
        },
        remove: ({ id }) => {
          if (id !== 1) throw new NotFoundV1(404, { message: `no book ${id}` });
        },
      },
    }),
  );
  v2 = await serve(
    routerV2({
      books: {
        list: (params) => {
          seen.listV2 = params;
          return { items: [{ id: 2, title: "Odes", genre: "poetry", isbn: "123", pages: 90 }], next: "p2" };
        },
        get: ({ id }) => {
          if (id !== 2) throw new NotFoundV2(404, { message: `no book ${id}` });
          return { id, title: "Odes", genre: "poetry", pages: 90 };
        },
        reviews: ({ id }) => [{ stars: 5, text: `great ${id}` }, { stars: 3 }],
      },
    }),
  );
});

afterAll(async () => {
  await v1.close();
  await v2.close();
});

describe("versioned.tsp: version 2024-01-01", () => {
  const api = () => clientV1({ baseUrl: v1.base });

  it("lists with the v1 model (name, shelf, required author)", async () => {
    expect(await api().books.list({ limit: 5 })).toEqual({
      items: [{ id: 1, name: "Dune", genre: "fiction", shelf: "A1", author: "Herbert", pages: 412 }],
    });
    expect(seen.listV1).toEqual({ limit: 5 });
  });

  it("gets, removes and maps NotFound", async () => {
    expect(await api().books.get({ id: 1 })).toEqual({
      id: 1,
      name: "Dune",
      genre: "fiction",
      author: "Herbert",
      pages: 412,
    });
    await expect(api().books.remove({ id: 1 })).resolves.toBeUndefined();
    const error = await api()
      .books.get({ id: 9 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundV1);
    expect((error as NotFoundV1).error).toEqual({ message: "no book 9" });
    await expect(api().books.remove({ id: 9 })).rejects.toBeInstanceOf(NotFoundV1);
  });

  it("does not serve operations added in v2", async () => {
    expect((await fetch(`${v1.base}/books/1/reviews`)).status).toBe(404);
  });
});

describe("versioned.tsp: api-version validation", () => {
  it("clients send the version their server expects", async () => {
    expect(await clientV1({ baseUrl: v1.base }).books.get({ id: 1 })).toMatchObject({ id: 1 });
    expect(await clientV2({ baseUrl: v2.base }).books.get({ id: 2 })).toMatchObject({ id: 2 });
  });

  it("answers 400 when the header is missing", async () => {
    const res = await fetch(`${v2.base}/books/2`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ message: 'Missing X-Api-Version header: expected "2024-06-01"' });
  });

  it("answers 400 when a client sends the other version", async () => {
    const res = await fetch(`${v1.base}/books/1`, { headers: { "x-api-version": "2024-06-01" } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ message: 'Unsupported X-Api-Version header: expected "2024-01-01"' });
    await expect(clientV1({ baseUrl: v1.base, apiVersion: "2024-06-01" }).books.get({ id: 1 })).rejects.toMatchObject({
      status: 400,
    });
    await expect(clientV1({ baseUrl: v1.base, apiVersion: false }).books.get({ id: 1 })).rejects.toMatchObject({
      status: 400,
    });
  });

  it("can be switched off with validateApiVersion", async () => {
    const lax = await serve(
      routerV2(
        {
          books: {
            list: () => ({ items: [] }),
            get: () => ({ id: 2, title: "Odes", genre: "poetry", pages: 90 }),
            reviews: () => [],
          },
        },
        { validateApiVersion: false },
      ),
    );
    try {
      expect((await fetch(`${lax.base}/books/2`)).status).toBe(200);
    } finally {
      await lax.close();
    }
  });
});

describe("versioned.tsp: version 2024-06-01", () => {
  const api = () => clientV2({ baseUrl: v2.base });

  it("lists with the v2 model, the genre filter and paging", async () => {
    expect(await api().books.list({ limit: 1, genre: "poetry" })).toEqual({
      items: [{ id: 2, title: "Odes", genre: "poetry", isbn: "123", pages: 90 }],
      next: "p2",
    });
    expect(seen.listV2).toEqual({ limit: 1, genre: "poetry" });
  });

  it("gets a book with the now optional author, and maps NotFound", async () => {
    expect(await api().books.get({ id: 2 })).toEqual({ id: 2, title: "Odes", genre: "poetry", pages: 90 });
    await expect(api().books.get({ id: 1 })).rejects.toBeInstanceOf(NotFoundV2);
  });

  it("serves the reviews operation added in v2", async () => {
    expect(await api().books.reviews({ id: 2 })).toEqual([{ stars: 5, text: "great 2" }, { stars: 3 }]);
  });

  it("no longer serves the delete operation removed in v2", async () => {
    expect((await fetch(`${v2.base}/books/2`, { method: "DELETE" })).status).toBe(404);
  });

  it("ignores v2-only query parameters on the v1 server", async () => {
    const res = await fetch(`${v1.base}/books?genre=poetry`, { headers: { "x-api-version": "2024-01-01" } });
    expect(res.status).toBe(200); // genre is not a v1 parameter: ignored
  });
});
