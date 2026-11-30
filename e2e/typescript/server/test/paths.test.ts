import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPathsClient } from "../generated/paths/client";
import type { PathsApiClient } from "../generated/paths/client";
import { createPathsRouter } from "../generated/paths/server";
import { serve } from "./harness";
import type { Running } from "./harness";

let running: Running;
let api: PathsApiClient;
const seen: Record<string, unknown> = {};

beforeAll(async () => {
  running = await serve(
    createPathsRouter({
      routes: {
        simple: (params) => {
          seen.simple = params;
          return { ...params };
        },
        segment: (params) => {
          seen.segment = params;
          return { ...params };
        },
        reserved: (params) => {
          seen.reserved = params;
          return { ...params };
        },
        both: (params) => {
          seen.both = params;
          return { ...params };
        },
      },
    }),
  );
  api = createPathsClient({ baseUrl: running.base });
});

afterAll(() => running.close());

describe("paths.tsp: URI-template paths", () => {
  it("handles an optional path parameter", async () => {
    expect(await api.routes.simple({ id: "abc" })).toEqual({ id: "abc" });
    expect(await api.routes.simple({ id: "a b/c" })).toEqual({ id: "a b/c" });
    expect(await api.routes.simple()).toEqual({});
    expect(seen.simple).toEqual({});
  });

  it("handles an optional path segment in the middle of the path", async () => {
    expect(await api.routes.segment({ id: "7" })).toEqual({ id: "7" });
    expect(await api.routes.segment()).toEqual({});
  });

  it("keeps slashes of reserved expansion", async () => {
    expect(await api.routes.reserved({ path: "a/b/c.txt" })).toEqual({ path: "a/b/c.txt" });
    expect(await api.routes.reserved({ path: "dir/with space/é.txt" })).toEqual({ path: "dir/with space/é.txt" });
    expect(seen.reserved).toEqual({ path: "dir/with space/é.txt" });
  });

  it("handles a required and an optional numeric parameter together", async () => {
    expect(await api.routes.both({ a: "x", b: 5 })).toEqual({ a: "x", b: 5 });
    expect(await api.routes.both({ a: "x" })).toEqual({ a: "x" });
    expect(seen.both).toEqual({ a: "x" });
  });

  it("rejects a non-numeric optional segment with 400", async () => {
    expect((await fetch(running.base + "/paths/both/x/notanumber")).status).toBe(400);
  });
});
