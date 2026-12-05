import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FaultError, HttpError } from "../generated/errors/api/errors";
import { createFaultsClient } from "../generated/errors/client";
import type { FaultsApiClient } from "../generated/errors/client";
import { createFaultsRouter } from "../generated/errors/server";
import { serve } from "./harness";
import type { Running } from "./harness";

let running: Running;
let api: FaultsApiClient;
const unhandled: unknown[] = [];

beforeAll(async () => {
  running = await serve(
    createFaultsRouter(
      {
        items: {
          get: ({ id }) => {
            if (id === 1) return { name: "one", note: null, price: "9.99" };
            if (id === 2) throw new FaultError(422, { code: "unprocessable" });
            if (id === 3) throw new HttpError(418, { teapot: true });
            if (id === 4) throw new Error("kaboom");
            throw new HttpError(404, undefined);
          },
          search: ({ q }) => [{ name: q, note: "n" }],
          create: ({ item }) => item,
          note: ({ body }) => ({ name: body.title, note: null }),
        },
      },
      {
        onError: (error, { res }) => {
          unhandled.push(error);
          res.status(500).json({ code: "internal" });
        },
      },
    ),
  );
  api = createFaultsClient({ baseUrl: running.base });
});

afterAll(() => running.close());

describe("errors.tsp: error responses", () => {
  it("round-trips nullable and decimal fields", async () => {
    expect(await api.items.get({ id: 1 })).toEqual({ name: "one", note: null, price: "9.99" });
    expect(await api.items.create({ item: { name: "n", note: null } })).toEqual({ name: "n", note: null });
    expect(await api.items.create({ item: { name: "n", note: "x", price: "1.5" } })).toEqual({
      name: "n",
      note: "x",
      price: "1.5",
    });
  });

  it("throws the generated typed error for a declared error model", async () => {
    const error = await api.items.get({ id: 2 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FaultError);
    expect((error as FaultError).status).toBe(422);
    expect((error as FaultError).error).toEqual({ code: "unprocessable" });
  });

  it("maps any HttpError to its status and body", async () => {
    const error = await api.items.get({ id: 3 }).catch((e: unknown) => e);
    expect((error as HttpError).status).toBe(418);
    expect((error as HttpError).body).toEqual({ teapot: true });
    const empty = await api.items.get({ id: 5 }).catch((e: unknown) => e);
    expect((empty as HttpError).status).toBe(404);
    expect((empty as HttpError).body).toBeUndefined();
  });

  it("hands unexpected errors to onError", async () => {
    const error = await api.items.get({ id: 4 }).catch((e: unknown) => e);
    expect((error as HttpError).status).toBe(500);
    expect((error as HttpError).body).toEqual({ code: "internal" });
    expect((unhandled.at(-1) as Error).message).toBe("kaboom");
  });

  it("rejects a missing required query parameter with 400", async () => {
    const res = await fetch(`${running.base}/items`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ message: "query parameter 'q' is required" });
    expect(await api.items.search({ q: "ok" })).toEqual([{ name: "ok", note: "n" }]);
  });

  it("rejects malformed and invalid JSON bodies and bad path parameters with 400", async () => {
    const post = (body: string) =>
      fetch(`${running.base}/items`, { method: "POST", headers: { "content-type": "application/json" }, body });
    expect((await post("{")).status).toBe(400);
    const invalid = await post(JSON.stringify({ name: 1 }));
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).message).toBe("request body is invalid");
    expect((await fetch(`${running.base}/items/abc`)).status).toBe(400);
    expect((await fetch(`${running.base}/items`, { method: "POST" })).status).toBe(400);
  });

  it("rejects an oversized body with 413 and an unknown route with 404", async () => {
    const big = JSON.stringify({ name: "x".repeat(2 * 1024 * 1024), note: null });
    const res = await fetch(`${running.base}/items`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: big,
    });
    expect(res.status).toBe(413);
    expect((await fetch(`${running.base}/nowhere`)).status).toBe(404);
  });

  it("serves multipart forms and rejects non-multipart or empty bodies with 400", async () => {
    expect(await api.items.note({ body: { title: "t" } })).toEqual({ name: "t", note: null });
    const json = await fetch(`${running.base}/items/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(json.status).toBe(400);
    expect((await fetch(`${running.base}/items/notes`, { method: "POST" })).status).toBe(400);
  });
});
