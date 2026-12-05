import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NotFoundError } from "../generated/features/api/errors";
import { createPetStoreClient } from "../generated/features/client";
import type { PetStoreApiClient } from "../generated/features/client";
import { createPetStoreRouter } from "../generated/features/server";
import { serve } from "./harness";
import type { Running } from "./harness";

let running: Running;
let api: PetStoreApiClient;
const seen: Record<string, unknown> = {};

beforeAll(async () => {
  running = await serve(
    createPetStoreRouter({
      pets: {
        list: (params) => {
          seen.list = params;
          return { items: [], total: 0 };
        },
        read: ({ id }) => {
          if (id === 404) throw new NotFoundError(404, { message: `no pet ${id}` });
          return { id, name: "Rex", species: "parrot", born_at: "2024-01-02T03:04:05.000Z", price: "2.50", note: null };
        },
        create: ({ pet }) => {
          seen.create = pet;
          return pet;
        },
        remove: ({ id }) => {
          if (id === 404) throw new NotFoundError(404, { message: "gone" });
        },
        lookup: (params, { req }) => {
          seen.lookup = { params, accept: req.headers["x-trace"] };
          return { name: params.name, active: params.active, trace: params.trace };
        },
        labels: ({ labels }) => labels.map((l) => l.toUpperCase()),
        fail: () => ({ id: 1, name: "x" }) as never,
      },
      toys: { echo: ({ toy }) => toy },
      tagging: {
        echo: ({ tags, sort }) => {
          seen.sort = sort;
          return tags;
        },
      },
    }),
  );
  api = createPetStoreClient({ baseUrl: running.base });
});

afterAll(() => running.close());

const rex = {
  id: 7,
  name: "Rex",
  species: "parrot" as const,
  born_at: "2024-01-02T03:04:05.000Z",
  price: "2.50",
  note: null,
};

describe("features.tsp: generated client against generated Express server", () => {
  it("lists with optional and constrained query parameters", async () => {
    expect(await api.pets.list()).toEqual({ items: [], total: 0 });
    expect(seen.list).toEqual({});
    await api.pets.list({ limit: 5 });
    expect(seen.list).toEqual({ limit: 5 });
  });

  it("reads a pet by path parameter and keeps encoded names and enums", async () => {
    expect(await api.pets.read({ id: 7 })).toEqual(rex);
  });

  it("throws the generated typed error for 404", async () => {
    const error = await api.pets.read({ id: 404 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundError);
    expect((error as NotFoundError).status).toBe(404);
    expect((error as NotFoundError).error).toEqual({ message: "no pet 404" });
    const removed = await api.pets.remove({ id: 404 }).catch((e: unknown) => e);
    expect(removed).toBeInstanceOf(NotFoundError);
  });

  it("creates a pet through a JSON body and returns 201", async () => {
    expect(await api.pets.create({ pet: rex })).toEqual(rex);
    expect(seen.create).toEqual(rex);
  });

  it("removes with an empty 204 response", async () => {
    await expect(api.pets.remove({ id: 7 })).resolves.toBeUndefined();
  });

  it("maps path, query and header parameters", async () => {
    const binding = await api.pets.lookup({ name: "a/b c", active: true, trace: "t-1" });
    expect(binding).toEqual({ name: "a/b c", active: true, trace: "t-1" });
    expect(seen.lookup).toEqual({ params: { name: "a/b c", active: true, trace: "t-1" }, accept: "t-1" });
    expect(await api.pets.lookup({ name: "plain" })).toEqual({ name: "plain" });
  });

  it("round-trips collection bodies", async () => {
    expect(await api.pets.labels({ labels: ["a", "b"] })).toEqual(["A", "B"]);
  });

  it("round-trips discriminated inheritance", async () => {
    expect(await api.toys.echo({ toy: { kind: "ball", label: "red", bounce: 4 } })).toEqual({
      kind: "ball",
      label: "red",
      bounce: 4,
    });
    expect(await api.toys.echo({ toy: { kind: "kite", label: "sky", length: 2.5 } })).toEqual({
      kind: "kite",
      label: "sky",
      length: 2.5,
    });
  });

  it("round-trips additional properties and scalar-union query values", async () => {
    const tags = await api.tagging.echo({ tags: { pet: "rex", color: "red" }, sort: "newest" });
    expect(tags).toEqual({ pet: "rex", color: "red" });
    expect(seen.sort).toBe("newest");
  });

  // Scalar-union parameters decode numeric text to a number when the union has a numeric member.
  it("decodes a numeric member of a scalar-union query parameter", async () => {
    await api.tagging.echo({ tags: { pet: "rex" }, sort: 3 });
    expect(seen.sort).toBe(3);
  });

  it("rejects constraint violations with 400 from server validation", async () => {
    const res = await fetch(`${running.base}/pets/0`);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ message: expect.any(String) });
    const bad = await fetch(`${running.base}/pets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...rex, name: "x" }),
    });
    expect(bad.status).toBe(400);
    const noBody = await fetch(`${running.base}/pets/labels`, { method: "POST" });
    expect(noBody.status).toBe(400);
  });

  it("client surfaces server 400 as an HttpError", async () => {
    const error = await api.pets.read({ id: 0 }).catch((e: unknown) => e);
    expect((error as { status: number }).status).toBe(400);
  });

  it("client rejects a response that violates the schema", async () => {
    await expect(api.pets.fail()).rejects.toBeTruthy();
  });
});
