import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HttpError } from "../generated/secure/api/errors";
import { createSecureStoreClient } from "../generated/secure/client";
import type { SecureStoreApiClient } from "../generated/secure/client";
import type { Ticks } from "../generated/secure/models/Ticks";
import { createSecureStoreRouter } from "../generated/secure/server";
import type { HandlerContext } from "../generated/secure/server";
import { serve } from "./harness";
import type { Running } from "./harness";

let running: Running;
const verified: string[] = [];

const greet = ({ res }: HandlerContext) => ({ message: JSON.stringify(res.locals.who ?? "anonymous") });

beforeAll(async () => {
  const handlers = {
    secure: { secret: greet, open: greet, optional: greet, either: greet, both: greet },
    partner: { list: greet, bearer: greet },
    lobby: { index: greet, members: greet },
    items: { list: greet, create: greet, purge: greet },
    signed: { either: greet, only: greet },
    stream: {
      async *ticks(): AsyncGenerator<Ticks> {
        yield { event: "tick", data: 1 };
        yield { event: "tick", data: 2 };
      },
      ticksPlugin: () => [{ event: "tick", data: 3 } as const],
    },
  };
  running = await serve(
    createSecureStoreRouter(handlers, {
      auth: {
        BearerAuth: (token, { res }) => {
          verified.push(`bearer:${token}`);
          if (token !== "tok") return false;
          if (res) res.locals.who = [...((res.locals.who as string[] | undefined) ?? []), "bearer"];
          return true;
        },
        PartnerKey: (key, { res }) => {
          verified.push(`key:${key}`);
          if (key !== "pk") return false;
          if (res) res.locals.who = [...((res.locals.who as string[] | undefined) ?? []), "key"];
          return true;
        },
        // Custom scheme: the verifier reads the request itself; undefined when no signature was sent.
        SignatureAuth: ({ req, res }) => {
          const signature = req.headers["x-signature"];
          if (signature === undefined) return undefined;
          verified.push(`signature:${String(signature)}`);
          if (signature !== "sig") return false;
          if (res) res.locals.who = [...((res.locals.who as string[] | undefined) ?? []), "signature"];
          return true;
        },
      },
    }),
  );
});

afterAll(() => running.close());

function api(auth: { bearer?: string; key?: string; signature?: string } = {}): SecureStoreApiClient {
  return createSecureStoreClient({
    baseUrl: running.base,
    auth: {
      ...(auth.bearer ? { BearerAuth: () => auth.bearer } : {}),
      ...(auth.key ? { PartnerKey: () => auth.key } : {}),
    },
    customAuth: (scheme, request) => {
      if (scheme !== "SignatureAuth" || auth.signature === undefined) return false;
      request.headers.set("x-signature", auth.signature);
    },
  });
}

async function status(call: Promise<unknown>): Promise<number> {
  try {
    await call;
    return 200;
  } catch (error) {
    if (error instanceof HttpError) return error.status;
    throw error;
  }
}

async function who(call: Promise<{ message: string }>): Promise<unknown> {
  return JSON.parse((await call).message);
}

const good = { bearer: "tok" };
const key = { key: "pk" };
const both = { bearer: "tok", key: "pk" };

describe("secure.tsp: @useAuth through generated client and server", () => {
  it("requires the service-level bearer token", async () => {
    expect(await who(api(good).secure.secret())).toEqual(["bearer"]);
    expect(await status(api().secure.secret())).toBe(401);
    expect(await status(api({ bearer: "wrong" }).secure.secret())).toBe(401);
    expect(await status(api(key).secure.secret())).toBe(401);
  });

  it("answers 401 with the bearer challenge", async () => {
    const res = await fetch(`${running.base}/secure/secret`);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    expect(await res.json()).toEqual({ message: "Unauthorized" });
    verified.length = 0;
    await fetch(`${running.base}/secure/secret`, { headers: { authorization: "Bearer abc" } });
    expect(verified).toEqual(["bearer:abc"]);
  });

  it("leaves NoAuth operations public even under a service-level scheme", async () => {
    expect(await who(api().secure.open())).toBe("anonymous");
    expect(await who(api().lobby.index())).toBe("anonymous");
    expect(await who(api().items.list())).toBe("anonymous");
  });

  it("accepts anonymous or valid credentials on an optional operation, but not a wrong one", async () => {
    expect(await who(api().secure.optional())).toBe("anonymous");
    expect(await who(api(good).secure.optional())).toEqual(["bearer"]);
    expect(await status(api({ bearer: "wrong" }).secure.optional())).toBe(401);
  });

  it("accepts either scheme when alternatives are allowed", async () => {
    expect(await who(api(good).secure.either())).toEqual(["bearer"]);
    expect(await who(api(key).secure.either())).toEqual(["key"]);
    expect(await status(api().secure.either())).toBe(401);
    expect(await status(api({ key: "wrong" }).secure.either())).toBe(401);
  });

  it("requires every scheme of a combined requirement", async () => {
    expect(await who(api(both).secure.both())).toEqual(["bearer", "key"]);
    expect(await status(api(good).secure.both())).toBe(401);
    expect(await status(api(key).secure.both())).toBe(401);
    expect(await status(api().secure.both())).toBe(401);
  });

  it("lets an interface override the service scheme, and an operation override the interface", async () => {
    expect(await who(api(key).partner.list())).toEqual(["key"]);
    expect(await status(api(good).partner.list())).toBe(401);
    expect(await who(api(good).partner.bearer())).toEqual(["bearer"]);
    expect(await status(api(key).partner.bearer())).toBe(401);
  });

  it("protects one operation inside a public interface", async () => {
    expect(await who(api(good).lobby.members())).toEqual(["bearer"]);
    expect(await status(api().lobby.members())).toBe(401);
  });

  it("applies a different requirement per method on one path", async () => {
    expect(await status(api().items.list())).toBe(200);
    expect(await status(api().items.create())).toBe(401);
    expect(await who(api(good).items.create())).toEqual(["bearer"]);
    expect(await status(api(good).items.purge())).toBe(401);
    expect(await who(api(both).items.purge())).toEqual(["bearer", "key"]);
  });

  it("sends and checks a custom scheme through customAuth and a custom verifier", async () => {
    expect(await who(api({ signature: "sig" }).signed.either())).toEqual(["signature"]);
    expect(await who(api(good).signed.either())).toEqual(["bearer"]);
    expect(await who(api({ signature: "sig" }).signed.only())).toEqual(["signature"]);
    expect(await status(api({ signature: "bad" }).signed.only())).toBe(401);
    expect(await status(api(good).signed.only())).toBe(401);
    expect(await status(api().signed.either())).toBe(401);
    const res = await fetch(`${running.base}/signed/only`);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Signature");
  });

  it("takes static credentials and calls providers per request", async () => {
    expect(
      await who(createSecureStoreClient({ baseUrl: running.base, auth: { BearerAuth: "tok" } }).secure.secret()),
    ).toEqual(["bearer"]);
    let calls = 0;
    const client = createSecureStoreClient({
      baseUrl: running.base,
      auth: { BearerAuth: async () => (++calls, "tok") },
    });
    await client.secure.secret();
    await client.secure.secret();
    expect(calls).toBe(2);
  });

  it("refreshes on a 401 and retries once, without looping", async () => {
    let token = "stale";
    let refreshes = 0;
    const refreshing = createSecureStoreClient({
      baseUrl: running.base,
      auth: { BearerAuth: () => token },
      onUnauthorized: ({ schemes }) => {
        expect(schemes).toEqual(["BearerAuth"]);
        refreshes++;
        token = "tok";
      },
    });
    expect(await who(refreshing.secure.secret())).toEqual(["bearer"]);
    expect(refreshes).toBe(1);
    // The next call already has the fresh token.
    expect(await who(refreshing.secure.secret())).toEqual(["bearer"]);
    expect(refreshes).toBe(1);

    verified.length = 0;
    let attempts = 0;
    const hopeless = createSecureStoreClient({
      baseUrl: running.base,
      auth: { BearerAuth: () => `wrong${++attempts}` },
      onUnauthorized: () => true,
    });
    expect(await status(hopeless.secure.secret())).toBe(401);
    expect(verified).toEqual(["bearer:wrong1", "bearer:wrong2"]);
  });

  it("protects event streams and refuses before streaming", async () => {
    const collect = async (iterable: AsyncIterable<Ticks>) => {
      const out: Ticks[] = [];
      for await (const tick of iterable) out.push(tick);
      return out;
    };
    expect(await collect(api(good).stream.ticks())).toEqual([
      { event: "tick", data: 1 },
      { event: "tick", data: 2 },
    ]);
    expect(await collect(api(good).stream.ticksPlugin())).toEqual([{ event: "tick", data: 3 }]);
    expect(await status(collect(api().stream.ticks()))).toBe(401);
    expect(await status(collect(api({ bearer: "wrong" }).stream.ticksPlugin()))).toBe(401);
  });
});
