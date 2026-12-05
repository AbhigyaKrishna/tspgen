import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPetFeedClient } from "../generated/pet-feed/client";
import type { PetFeedApiClient } from "../generated/pet-feed/client";
import type { Pet } from "../generated/pet-feed/models/Pet";
import type { PetEvents } from "../generated/pet-feed/models/PetEvents";
import { createPetFeedRouter } from "../generated/pet-feed/server";
import { serve } from "./harness";
import type { Running } from "./harness";

let running: Running;
let api: PetFeedApiClient;
let aborted = false;

const pet: Pet = { id: 1, name: "Rex", species: "parrot", born_at: "2024-01-02T03:04:05.000Z" };

async function collect<T>(iterable: AsyncIterable<T>, limit = Infinity): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) {
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

beforeAll(async () => {
  running = await serve(
    createPetFeedRouter({
      feed: {
        watch: ({ endless }, { res }) => {
          res.on("close", () => {
            aborted = true;
          });
          return (async function* (): AsyncGenerator<PetEvents> {
            yield { event: "added", data: pet };
            yield { event: "note", data: "multi\nline note" };
            yield { event: "count", data: 7 };
            yield { event: "seen", data: "2024-05-06T00:00:00.000Z" };
            if (endless) {
              for (let i = 0; ; i++) {
                yield { event: "count", data: i };
                await new Promise((r) => setTimeout(r, 5));
              }
            }
            yield { event: "message", data: "[done]" };
            yield { event: "count", data: -1 };
          })();
        },
        watchPlugin: ({ filter }) => [
          { event: "note", data: JSON.stringify(filter) },
          { event: "message", data: "[done]" } as const,
        ],
        raw: ({ count }, { lastEventId }) => {
          // count -1: a resumable stream; a reconnecting client sends back the last id it received.
          if (count === -1) {
            if (lastEventId === undefined) return [{ id: "r0", retry: 1, data: "first" }];
            return lastEventId === "r0" ? [{ id: "r1", data: `resumed after ${lastEventId}` }] : [];
          }
          return Array.from({ length: count }, (_, i) => ({
            id: `id${i}`,
            data: `hello ${i}`,
            ...(i % 2 ? { event: "odd" } : {}),
          }));
        },
      },
      pets: { getPet: ({ petId }) => ({ ...pet, id: petId }) },
    }),
  );
  api = createPetFeedClient({ baseUrl: running.base });
});

afterAll(() => running.close());

describe("pet-feed.tsp: SSE over generated client and server", () => {
  it("reads a pet", async () => {
    expect(await api.pets.getPet({ petId: 9 })).toEqual({ ...pet, id: 9 });
  });

  it("streams every typed event and stops at the terminal one", async () => {
    expect(await collect(api.feed.watch())).toEqual([
      { event: "added", data: pet },
      { event: "note", data: "multi\nline note" },
      { event: "count", data: 7 },
      { event: "seen", data: "2024-05-06T00:00:00.000Z" },
      { event: "message", data: "[done]" },
    ]);
  });

  it("sends the event-stream headers", async () => {
    const res = await fetch(`${running.base}/feed`, { headers: { accept: "text/event-stream" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    const body = await res.text();
    expect(body).toContain("event: added\ndata: ");
    expect(body).toContain("event: note\ndata: multi\ndata: line note\n");
    expect(body).toContain("data: [done]\n\n");
    expect(body).not.toContain("-1");
  });

  it("closes the server stream when the client stops reading", async () => {
    aborted = false;
    const events = await collect(api.feed.watch({ endless: true }), 8);
    expect(events).toHaveLength(8);
    for (let i = 0; i < 100; i++) {
      if (aborted) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(aborted).toBe(true);
  });

  it("streams over POST with a JSON body", async () => {
    expect(await collect(api.feed.watchPlugin({ filter: { species: "cat", endless: false } }))).toEqual([
      { event: "note", data: '{"species":"cat","endless":false}' },
      { event: "message", data: "[done]" },
    ]);
  });

  it("streams untyped messages with ids and event names", async () => {
    expect(await collect(api.feed.raw({ count: 3 }))).toEqual([
      { id: "id0", data: "hello 0" },
      { id: "id1", event: "odd", data: "hello 1" },
      { id: "id2", data: "hello 2" },
    ]);
    expect(await collect(api.feed.raw({ count: 0 }))).toEqual([]);
  });

  it("sends id and retry and resumes a reconnecting client after Last-Event-ID", async () => {
    const res = await fetch(`${running.base}/feed/raw?count=-1`);
    expect(await res.text()).toBe("id: r0\nretry: 1\ndata: first\n\n");
    const resuming = createPetFeedClient({
      baseUrl: running.base,
      sseReconnect: { maxAttempts: 1, initialDelayMs: 60_000 },
    });
    expect(await collect(resuming.feed.raw({ count: -1 }))).toEqual([
      { id: "r0", retry: 1, data: "first" },
      { id: "r1", data: "resumed after r0" },
    ]);
    // Without sseReconnect the stream ends with its connection.
    expect(await collect(api.feed.raw({ count: -1 }))).toEqual([{ id: "r0", retry: 1, data: "first" }]);
  });
});
