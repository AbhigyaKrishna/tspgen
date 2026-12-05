import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createContractsClient } from "../generated/contracts/client/index";
import {
  EncodedPrimitivesSchema,
  EncodedValuesEffectSchema,
  EncodedValuesSchema,
  ExactDefaultsSchema,
  GeometryEffectSchema,
  GeometrySchema,
  NumbersSchema,
  OpenModelSchema,
  SettingsEffectSchema,
  SettingsSchema,
  ValidatedSchema,
} from "../generated/contracts/models/index";

function client(respond: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const fetch = (async (input: URL | string, init: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    return respond(url, init);
  }) as typeof globalThis.fetch;
  return { calls, api: createContractsClient({ baseUrl: "http://contracts.test", fetch }) };
}

describe("shared contracts: models", () => {
  it("decodes and encodes wire encodings", () => {
    const wire = {
      date: "Wed, 01 Jan 2025 00:00:00 GMT",
      epoch: 1735689600,
      reset: "2025-01-01T00:00:00.000Z",
      values: [1.5, 2],
      elapsed: 250,
      standard: 1735689600,
    };
    const value = EncodedValuesSchema.parse(wire);
    expect(value.date.toISOString()).toBe("2025-01-01T00:00:00.000Z");
    expect(value.epoch.getTime()).toBe(value.reset.getTime());
    expect(z.encode(EncodedValuesSchema, value)).toEqual(wire);
    expect(
      Schema.encodeSync(EncodedValuesEffectSchema)(Schema.decodeUnknownSync(EncodedValuesEffectSchema)(wire)),
    ).toEqual(wire);
    expect(EncodedPrimitivesSchema.parse({ enabled: "true", count: "3", tags: "a|b", numbers: "1,2" })).toEqual({
      enabled: "true",
      count: "3",
      tags: "a|b",
      numbers: "1,2",
    });
    expect(EncodedPrimitivesSchema.safeParse({ enabled: true, count: "3", tags: "a", numbers: "1" }).success).toBe(
      false,
    );
  });

  it("keeps tuples, additional properties and constrained items", () => {
    const geometry = { point: [1, 2], metadata: ["a", 1, true] };
    expect(GeometrySchema.parse(geometry)).toEqual(geometry);
    expect(Schema.decodeUnknownSync(GeometryEffectSchema)(geometry)).toEqual(geometry);
    expect(GeometrySchema.safeParse({ ...geometry, point: [1] }).success).toBe(false);
    expect(OpenModelSchema.parse({ display_name: "n", extra: { any: 1 } })).toEqual({
      display_name: "n",
      extra: { any: 1 },
    });
    expect(NumbersSchema.safeParse({ count: 1, other: 2 }).success).toBe(true);
    expect(NumbersSchema.safeParse({ count: 1, other: "x" }).success).toBe(false);
    expect(ValidatedSchema.safeParse({ names: ["ab"] }).success).toBe(true);
    expect(ValidatedSchema.safeParse({ names: ["a"] }).success).toBe(false);
  });

  it("fills declared defaults (features.defaults)", () => {
    const settings = {
      kind: "settings",
      version: 2,
      tags: ["a", "b"],
      config: { enabled: true },
      labels: { region: "east" },
    };
    expect(SettingsSchema.parse({ kind: "settings", version: 2 })).toEqual(settings);
    expect(Schema.decodeUnknownSync(SettingsEffectSchema)({ kind: "settings", version: 2 })).toEqual(settings);
    // Exact numbers beyond a JavaScript number and envelope unions keep their defaults out of the schema.
    expect(ExactDefaultsSchema.safeParse({}).success).toBe(false);
  });
});

describe("shared contracts: transports", () => {
  it("picks a same-status variant by media type and reads its stream lazily", async () => {
    const { api } = client((url) =>
      url.searchParams.get("jsonl") === "true"
        ? new Response('{"name":"a"}\n{"name":"b"}\n', { headers: { "content-type": "application/jsonl" } })
        : new Response("data: hi\n\n", { headers: { "content-type": "text/event-stream" } }),
    );
    const lines = await api.operations.mixedStream({ jsonl: true });
    const names: string[] = [];
    for await (const pet of lines.body as AsyncIterable<{ name: string }>) names.push(pet.name);
    expect(names).toEqual(["a", "b"]);
    const events = await api.operations.mixedStream({ jsonl: false });
    const data: string[] = [];
    for await (const event of events.body as AsyncIterable<{ data: string }>) data.push(event.data);
    expect(data).toEqual(["hi"]);
  });

  it("returns stream metadata with the stream", async () => {
    const { api } = client(
      () =>
        new Response('{"name":"x"}\n', { status: 201, headers: { "content-type": "application/jsonl", trace: "t-1" } }),
    );
    const result = await api.operations.linesMetadata();
    if (result.status !== 201) throw new Error("expected 201");
    expect(result.headers.trace).toBe("t-1");
    const pets = [];
    for await (const pet of result.body) pets.push(pet);
    expect(pets).toEqual([{ name: "x" }]);
  });

  it("sends structured query parameters as JSON", async () => {
    const { api, calls } = client(() => Response.json({ filter: {}, code: 1 }));
    await api.operations.probe({ filter: { a: "1" }, code: 1 }).catch(() => undefined);
    expect(calls[0]!.url.searchParams.get("filter")).toBe('{"a":"1"}');
  });

  it("reads file and positional multipart responses", async () => {
    const wire =
      '--b\r\nContent-Type: application/json\r\n\r\n{"name":"rex"}\r\n--b\r\nContent-Type: image/png\r\n\r\nPNG\r\n--b--\r\n';
    const { api } = client((url) =>
      url.pathname.endsWith("/download")
        ? new Response(new Uint8Array([1, 2]), {
            headers: {
              "content-type": "application/octet-stream",
              "content-disposition": 'attachment; filename="d.bin"',
            },
          })
        : new Response(wire, { headers: { "content-type": "multipart/mixed; boundary=b" } }),
    );
    const file = await api.operations.download();
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2]));
    const bundle = await api.operations.mixedBundle();
    expect(bundle.item1).toEqual({ name: "rex" });
    expect(await bundle.item2.text()).toBe("PNG");
  });
});
