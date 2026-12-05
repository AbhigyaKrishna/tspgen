import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPetStoreClient as createFeaturesClient } from "../generated/features-date/client";
import type { PetStoreApiClient as FeaturesClient } from "../generated/features-date/client";
import { createPetStoreRouter as createFeaturesRouter } from "../generated/features-date/server";
import { createPetStoreClient as createUploadsClient } from "../generated/upload-edges-date/client";
import type { PetStoreApiClient as UploadsClient } from "../generated/upload-edges-date/client";
import { createPetStoreRouter as createUploadsRouter } from "../generated/upload-edges-date/server";
import { serve } from "./harness";
import type { Running } from "./harness";

let features: Running;
let uploads: Running;
let featuresApi: FeaturesClient;
let uploadsApi: UploadsClient;
const seen: Record<string, any> = {};

const BORN = new Date("2024-01-02T03:04:05.000Z");

beforeAll(async () => {
  features = await serve(
    createFeaturesRouter({
      pets: {
        list: () => ({ items: [], total: 0 }),
        read: ({ id }) => ({ id, name: "Rex", species: "dog", born_at: BORN, note: null }),
        create: ({ pet }) => {
          seen.created = pet;
          return pet;
        },
        remove: () => undefined,
        lookup: ({ name }) => ({ name }),
        labels: ({ labels }) => labels,
        fail: () => ({ id: 1, name: "x" }) as never,
      },
      toys: { echo: ({ toy }) => toy },
      tagging: { echo: ({ tags }) => tags },
    }),
  );
  featuresApi = createFeaturesClient({ baseUrl: features.base });

  uploads = await serve(
    createUploadsRouter({
      pets: {
        list: (params) => {
          seen.list = params;
          return [{ id: 1, name: "Rex", species: "dog", born_at: BORN }];
        },
        get: ({ petId }) => ({ id: petId, name: "Rex", species: "cat", born_at: BORN }),
        create: ({ pet }) => ({ status: 201, body: pet, headers: { location: `/pets/${pet.id}` } }),
        remove: () => undefined,
        latest: ({ dates }) => {
          seen.dates = dates;
          return new Date(Math.max(...dates.map((d) => d.getTime())));
        },
      },
      toys: { list: () => [], add: () => undefined },
      accessories: { page: () => ({ items: [], total: 0 }), add: () => undefined },
      uploads: {
        buffered: () => ({ caption: "", petName: "", files: [] }),
        streaming: () => ({ caption: "", petName: "", files: [] }),
        raw: () => ({ caption: "", petName: "", files: [] }),
        file: () => ({ text: "" }),
        fileStream: () => ({ text: "" }),
      },
      extras: {
        notes: ({ body }) => {
          seen.notes = body;
          return { title: body.title, tags: [], times: body.times ?? [] };
        },
        notesStream: () => ({ title: "", tags: [], times: [] }),
        notesRaw: () => ({ title: "", tags: [], times: [] }),
        small: () => ({ caption: "", petName: "", files: [] }),
        smallStream: () => ({ caption: "", petName: "", files: [] }),
        smallRaw: () => ({ caption: "", petName: "", files: [] }),
        smallFile: () => ({ text: "" }),
        envelope: ({ body }) => {
          seen.envelope = body;
          return { title: "", tags: [], times: [], petName: body.pet.name };
        },
        envelopeRaw: () => ({ title: "", tags: [], times: [] }),
        blob: () => ({ text: "" }),
      },
      feed: { watch: () => [], watchPlugin: () => [], raw: () => [] },
    }),
  );
  uploadsApi = createUploadsClient({ baseUrl: uploads.base });
});

afterAll(async () => {
  await features.close();
  await uploads.close();
});

describe("date-type: date (features.tsp)", () => {
  it("decodes response dates to Date and encodes request dates to ISO strings", async () => {
    const pet = await featuresApi.pets.read({ id: 3 });
    expect(pet.born_at).toBeInstanceOf(Date);
    expect(pet.born_at.toISOString()).toBe(BORN.toISOString());
    const created = await featuresApi.pets.create({ pet: { ...pet, born_at: new Date("2025-05-06T07:08:09.000Z") } });
    expect(seen.created.born_at).toBeInstanceOf(Date);
    expect(seen.created.born_at.toISOString()).toBe("2025-05-06T07:08:09.000Z");
    expect(created.born_at).toBeInstanceOf(Date);
  });

  it("writes ISO strings on the wire", async () => {
    const res = await fetch(`${features.base}/pets/3`);
    expect((await res.json()).born_at).toBe("2024-01-02T03:04:05.000Z");
  });

  it("rejects an invalid date on the wire with 400", async () => {
    const res = await fetch(`${features.base}/pets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: 1, name: "Rex", species: "dog", born_at: "yesterday", note: null }),
    });
    expect(res.status).toBe(400);
  });
});

describe("date-type: date (upload-edges.tsp)", () => {
  it("sends Date query parameters and receives optional Date fields", async () => {
    const after = new Date("2024-01-01T00:00:00.000Z");
    const pets = await uploadsApi.pets.list({ bornAfter: after });
    expect(seen.list.bornAfter).toBeInstanceOf(Date);
    expect(seen.list.bornAfter.toISOString()).toBe(after.toISOString());
    expect(pets[0]!.born_at).toBeInstanceOf(Date);
  });

  it("round-trips bare Date arrays and Date results", async () => {
    const a = new Date("2024-01-01T00:00:00.000Z");
    const b = new Date("2026-06-07T08:09:10.000Z");
    const latest = await uploadsApi.pets.latest({ dates: [a, b] });
    expect(seen.dates.every((d: unknown) => d instanceof Date)).toBe(true);
    expect(latest).toBeInstanceOf(Date);
    expect(latest.toISOString()).toBe(b.toISOString());
  });

  it("keeps the result-variant union with Date bodies", async () => {
    const result = await uploadsApi.pets.create({ pet: { id: 2, name: "Tom", species: "cat", born_at: BORN } });
    expect(result.status).toBe(201);
    expect(result.body.born_at).toBeInstanceOf(Date);
    expect(result.status === 201 ? result.headers.location : undefined).toBe("/pets/2");
  });

  it("decodes Date lists and JSON parts of multipart forms", async () => {
    const times = [new Date("2024-02-03T00:00:00.000Z"), new Date("2024-03-04T00:00:00.000Z")];
    const receipt = await uploadsApi.extras.notes({ body: { title: "t", times } });
    expect(seen.notes.times.every((d: unknown) => d instanceof Date)).toBe(true);
    expect(receipt.times).toEqual(times);
    const out = await uploadsApi.extras.envelope({
      body: { pet: { id: 1, name: "Rex", species: "dog", born_at: BORN } },
    });
    expect(seen.envelope.pet.born_at).toBeInstanceOf(Date);
    expect(out.petName).toBe("Rex");
  });
});
