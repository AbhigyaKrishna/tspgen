import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiErrorError, NotFoundError } from "../generated/upload-edges/api/errors";
import { createPetStoreClient } from "../generated/upload-edges/client";
import type { PetStoreApiClient } from "../generated/upload-edges/client";
import type { Pet } from "../generated/upload-edges/models/Pet";
import type { PetEvents } from "../generated/upload-edges/models/PetEvents";
import { createPetStoreRouter } from "../generated/upload-edges/server";
import type { PetStoreApiHandlers } from "../generated/upload-edges/server";
import { serve } from "./harness";
import type { Running } from "./harness";

let running: Running;
let api: PetStoreApiClient;
const seen: Record<string, any> = {};

const pet: Pet = {
  id: 5,
  name: "Rex",
  species: "parrot",
  tags: ["a", "b"],
  born_at: "2024-01-02T03:04:05.000Z",
  weight: 2.5,
};

async function text(blob: Blob): Promise<string> {
  return new TextDecoder().decode(await blob.arrayBuffer());
}

async function receipt(body: { caption: string; rating?: number; pet: Pet; photo: Blob; extras?: Blob[] }) {
  const files = [] as string[];
  const describePart = async (part: string, blob: Blob) =>
    files.push(`${part}:${(blob as File).name ?? ""}:${blob.type}:${await text(blob)}`);
  await describePart("photo", body.photo);
  for (const extra of body.extras ?? []) await describePart("extras", extra);
  return {
    caption: body.caption,
    ...(body.rating === undefined ? {} : { rating: body.rating }),
    petName: body.pet.name,
    files,
  };
}

const handlers: PetStoreApiHandlers = {
  pets: {
    list: (params) => {
      seen.list = params;
      if (params.limit === 99) throw new ApiErrorError(500, { code: "boom", message: "list failed" });
      return [pet];
    },
    get: ({ petId, trace }) => {
      seen.get = { petId, trace };
      if (petId === 404) throw new NotFoundError(404, { message: "no pet" });
      if (petId === 500) throw new ApiErrorError(503, { code: "down", message: "unavailable" });
      return { ...pet, id: petId };
    },
    create: ({ pet: body }) =>
      body.id === 0 ? { status: 200, body } : { status: 201, body, headers: { location: `/pets/${body.id}` } },
    remove: ({ petId }) => {
      if (petId === 404) throw new NotFoundError(404, { message: "gone" });
    },
    latest: ({ dates }) => [...dates].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).at(-1) ?? "",
  },
  toys: {
    list: () => [
      { kind: "ball", name: "b", diameter: 1.5 },
      { kind: "rope", name: "r", length: 3 },
    ],
    add: ({ toy }) => {
      seen.toy = toy;
    },
  },
  accessories: {
    page: ({ offset }) => ({
      items: [
        { type: "collar", size: 3, material: "nylon", rings: offset ?? 1 },
        { type: "tag", text: "hi" },
      ],
      total: 2,
    }),
    add: ({ accessory }) => {
      seen.accessory = accessory;
    },
  },
  uploads: {
    buffered: ({ body }) => receipt(body),
    streaming: ({ body }) => receipt(body),
    raw: ({ body }) => receipt(body),
    file: async ({ file }) => ({
      filename: (file as File).name || undefined,
      contentType: file.type || undefined,
      text: await text(file),
    }),
    fileStream: async ({ file }) => ({
      filename: (file as File).name || undefined,
      contentType: file.type || undefined,
      text: await text(file),
    }),
  },
  extras: {
    notes: ({ body }) => {
      seen.notes = body;
      return {
        title: body.title,
        tags: body.tags ?? [],
        times: body.times ?? [],
        ...(body.pet ? { petName: body.pet.name } : {}),
      };
    },
    notesStream: ({ body }) => ({
      title: body.title,
      tags: body.tags ?? [],
      times: body.times ?? [],
      ...(body.pet ? { petName: body.pet.name } : {}),
    }),
    notesRaw: ({ body }) => ({
      title: body.title,
      tags: body.tags ?? [],
      times: body.times ?? [],
      ...(body.pet ? { petName: body.pet.name } : {}),
    }),
    small: ({ body }) => receipt(body),
    smallStream: ({ body }) => receipt(body),
    smallRaw: ({ body }) => receipt(body),
    smallFile: async ({ file }) => ({
      filename: (file as File).name || undefined,
      contentType: file.type || undefined,
      text: await text(file),
    }),
    envelope: ({ body }) => ({ title: "env", tags: [], times: [], petName: body.pet.name }),
    envelopeRaw: ({ body }) => ({ title: "env", tags: [], times: [], petName: body.pet.name }),
    blob: async ({ body }) => ({ contentType: body.blob.type || undefined, text: await text(body.blob) }),
  },
  feed: {
    watch: ({ fail, endless }, { req }) => {
      if (fail === 404) throw new NotFoundError(404, { message: "no feed" });
      if (fail === 400) throw new ApiErrorError(400, { code: "bad", message: "bad feed" });
      return (async function* () {
        yield { event: "added", data: pet } as const;
        yield { event: "note", data: "two\nlines" } as const;
        yield { event: "count", data: 3 } as const;
        yield { event: "seen", data: "2024-05-06T00:00:00.000Z" } as const;
        if (endless) {
          let i = 0;
          // endless: runs until the client disconnects
          while (!req.destroyed && !req.socket.destroyed) {
            yield { event: "count", data: 100 + i++ } as const;
            await new Promise((r) => setTimeout(r, 5));
          }
          seen.endlessStopped = true;
        }
        yield { event: "message", data: "[done]" } as const;
        yield { event: "note", data: "never" } as const;
      })();
    },
    watchPlugin: ({ filter }) =>
      (async function* () {
        yield { event: "note", data: `species=${String(filter.species)}` } as const;
        yield { event: "message", data: "[done]" } as const;
      })(),
    raw: ({ count }) =>
      (async function* () {
        for (let i = 0; i < count; i++) yield { id: String(i), event: "tick", data: `n${i}` };
      })(),
  },
};

beforeAll(async () => {
  running = await serve(createPetStoreRouter(handlers));
  api = createPetStoreClient({ baseUrl: running.base });
});

afterAll(() => running.close());

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}

describe("upload-edges.tsp (pet store): JSON operations", () => {
  it("lists with scalar, exploded array, enum and date query parameters", async () => {
    expect(
      await api.pets.list({ limit: 2, tags: ["x", "y"], species: "parrot", bornAfter: "2024-01-01T00:00:00.000Z" }),
    ).toEqual([pet]);
    expect(seen.list).toEqual({ limit: 2, tags: ["x", "y"], species: "parrot", bornAfter: "2024-01-01T00:00:00.000Z" });
    await api.pets.list();
    expect(seen.list).toEqual({});
  });

  it("maps the default error model to ApiErrorError and 404 to NotFoundError", async () => {
    const api500 = await api.pets.list({ limit: 99 }).catch((e: unknown) => e);
    expect(api500).toBeInstanceOf(ApiErrorError);
    expect((api500 as ApiErrorError).status).toBe(500);
    expect((api500 as ApiErrorError).error).toEqual({ code: "boom", message: "list failed" });
    expect(await api.pets.get({ petId: 3, trace: "t" })).toEqual({ ...pet, id: 3 });
    expect(seen.get).toEqual({ petId: 3, trace: "t" });
    const missing = await api.pets.get({ petId: 404 }).catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(NotFoundError);
    const down = await api.pets.get({ petId: 500 }).catch((e: unknown) => e);
    expect(down).toBeInstanceOf(ApiErrorError);
    expect((down as ApiErrorError).status).toBe(503);
  });

  it("tells result variants apart by status and carries typed headers", async () => {
    const created = await api.pets.create({ pet });
    expect(created).toEqual({ status: 201, body: pet, headers: { location: "/pets/5" } });
    const ok = await api.pets.create({ pet: { ...pet, id: 0 } });
    expect(ok).toEqual({ status: 200, body: { ...pet, id: 0 } });
  });

  it("removes and reports typed 404", async () => {
    await expect(api.pets.remove({ petId: 1 })).resolves.toBeUndefined();
    await expect(api.pets.remove({ petId: 404 })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("round-trips bare date arrays and scalar responses", async () => {
    expect(await api.pets.latest({ dates: ["2024-01-01T00:00:00.000Z", "2025-01-01T00:00:00.000Z"] })).toBe(
      "2025-01-01T00:00:00.000Z",
    );
  });

  it("round-trips discriminated models and discriminated unions", async () => {
    expect(await api.toys.list()).toEqual([
      { kind: "ball", name: "b", diameter: 1.5 },
      { kind: "rope", name: "r", length: 3 },
    ]);
    await api.toys.add({ toy: { kind: "rope", name: "r2", length: 9 } });
    expect(seen.toy).toEqual({ kind: "rope", name: "r2", length: 9 });
    const page = await api.accessories.page({ offset: 4 });
    expect(page).toEqual({
      items: [
        { type: "collar", size: 3, material: "nylon", rings: 4 },
        { type: "tag", text: "hi" },
      ],
      total: 2,
    });
    await api.accessories.add({ accessory: { type: "tag", text: "yo" } });
    expect(seen.accessory).toEqual({ type: "tag", text: "yo" });
  });
});

describe("upload-edges.tsp: multipart and file uploads", () => {
  const photoUpload = () => ({
    caption: "cap",
    rating: 4,
    pet,
    photo: new File(["PHOTO"], "cat.jpg", { type: "image/jpeg" }),
    extras: [
      new File(["E1"], "e1.txt", { type: "text/plain" }),
      new File(["E2"], "e2.bin", { type: "application/octet-stream" }),
    ],
  });
  const expected = {
    caption: "cap",
    rating: 4,
    petName: "Rex",
    files: [
      "photo:cat.jpg:image/jpeg:PHOTO",
      "extras:e1.txt:text/plain:E1",
      "extras:e2.bin:application/octet-stream:E2",
    ],
  };

  it("uploads text, JSON and file parts (buffered, streaming and raw modes)", async () => {
    expect(await api.uploads.buffered({ body: photoUpload() })).toEqual(expected);
    expect(await api.uploads.streaming({ body: photoUpload() })).toEqual(expected);
    expect(await api.uploads.raw({ body: photoUpload() })).toEqual(expected);
  });

  it("omits optional parts", async () => {
    const out = await api.uploads.buffered({
      body: { caption: "c", pet, photo: new File(["P"], "p.png", { type: "image/png" }) },
    });
    expect(out).toEqual({ caption: "c", petName: "Rex", files: ["photo:p.png:image/png:P"] });
  });

  it("serves the same multipart models from the extras interface", async () => {
    expect(await api.extras.small({ body: photoUpload() })).toEqual(expected);
    expect(await api.extras.smallStream({ body: photoUpload() })).toEqual(expected);
    expect(await api.extras.smallRaw({ body: photoUpload() })).toEqual(expected);
  });

  it("uploads text-only and JSON parts, including nullable and repeated ones", async () => {
    const body = { title: "T", tags: ["a", "b"], times: ["2024-01-01T00:00:00.000Z"], pet };
    const expectedNote = { title: "T", tags: ["a", "b"], times: ["2024-01-01T00:00:00.000Z"], petName: "Rex" };
    expect(await api.extras.notes({ body })).toEqual(expectedNote);
    expect(seen.notes).toEqual(body);
    expect(await api.extras.notesStream({ body })).toEqual(expectedNote);
    expect(await api.extras.notesRaw({ body })).toEqual(expectedNote);
    expect(await api.extras.notes({ body: { title: "only" } })).toEqual({ title: "only", tags: [], times: [] });
  });

  it("uploads a JSON part declared with a vnd envelope content type", async () => {
    expect((await api.extras.envelope({ body: { pet } })).petName).toBe("Rex");
    expect((await api.extras.envelopeRaw({ body: { pet } })).petName).toBe("Rex");
  });

  it("uploads a bytes part", async () => {
    const out = await api.extras.blob({ body: { blob: new Blob(["bytes!"], { type: "application/octet-stream" }) } });
    expect(out.text).toBe("bytes!");
  });

  it("uploads a file as the whole request body", async () => {
    const file = new File(["whole file"], "notes.txt", { type: "text/plain" });
    const out = await api.uploads.file({ file });
    expect(out.text).toBe("whole file");
    expect(out.contentType).toMatch(/^text\/plain/);
    expect((await api.uploads.fileStream({ file })).text).toBe("whole file");
    expect((await api.extras.smallFile({ file })).text).toBe("whole file");
  });

  it("rejects an invalid multipart request with 400", async () => {
    const missing = new FormData();
    missing.append("caption", "c");
    const res = await fetch(`${running.base}/uploads/buffered`, { method: "POST", body: missing });
    expect(res.status).toBe(400);
    const badJson = new FormData();
    badJson.append("caption", "c");
    badJson.append("pet", new Blob([JSON.stringify({ id: "x" })], { type: "application/json" }));
    badJson.append("photo", new File(["p"], "p.png"));
    expect((await fetch(`${running.base}/uploads/buffered`, { method: "POST", body: badJson })).status).toBe(400);
  });
});

describe("upload-edges.tsp: server-sent events", () => {
  it("streams typed events until the terminal event", async () => {
    const events = await collect(api.feed.watch());
    expect(events).toEqual<PetEvents[]>([
      { event: "added", data: pet },
      { event: "note", data: "two\nlines" },
      { event: "count", data: 3 },
      { event: "seen", data: "2024-05-06T00:00:00.000Z" },
      { event: "message", data: "[done]" },
    ]);
  });

  it("answers typed errors before streaming", async () => {
    await expect(collect(api.feed.watch({ fail: 404 }))).rejects.toBeInstanceOf(NotFoundError);
    const bad = await collect(api.feed.watch({ fail: 400 })).catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(ApiErrorError);
    expect((bad as ApiErrorError).status).toBe(400);
  });

  it("stops an endless stream when the client aborts", async () => {
    const controller = new AbortController();
    const got: PetEvents[] = [];
    await collect(
      (async function* () {
        for await (const event of api.feed.watch({ endless: true }, { signal: controller.signal })) {
          got.push(event);
          if (got.length === 6) controller.abort();
          yield event;
        }
      })(),
    ).catch(() => undefined);
    expect(got.length).toBeGreaterThanOrEqual(6);
    await vi_waitFor(() => seen.endlessStopped === true);
  });

  it("streams over POST with a JSON body", async () => {
    expect(await collect(api.feed.watchPlugin({ filter: { species: "cat" } }))).toEqual([
      { event: "note", data: "species=cat" },
      { event: "message", data: "[done]" },
    ]);
  });

  it("streams untyped events with ids", async () => {
    const messages = await collect(api.feed.raw({ count: 3 }));
    expect(messages.map((m) => [m.id, m.event, m.data])).toEqual([
      ["0", "tick", "n0"],
      ["1", "tick", "n1"],
      ["2", "tick", "n2"],
    ]);
  });
});

async function vi_waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("condition not reached");
}
