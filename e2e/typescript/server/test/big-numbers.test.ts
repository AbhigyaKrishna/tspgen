import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBigNumbersClient as createBigintClient } from "../generated/big-bigint/client";
import { createBigNumbersRouter as createBigintRouter } from "../generated/big-bigint/server";
import { createBigNumbersClient as createStringClient } from "../generated/big-string/client";
import { createBigNumbersRouter as createStringRouter } from "../generated/big-string/server";
import { serve } from "./harness";
import type { Running } from "./harness";

describe("big-numbers.tsp (bigint): exact numbers across the grouped client and the Express server", () => {
  let running: Running;
  const seen: Record<string, unknown> = {};
  const account = {
    id: 9007199254740993n,
    balance: "0.1000000000000000000001",
    ratio: "12.50",
    total: 123456789012345678901234567890n,
    count: 18446744073709551615n,
    ids: [1n, 9007199254740995n],
    limits: { a: -9007199254740993n },
    code: 9007199254740993n,
    small: 1,
    share: 0.5,
  };

  beforeAll(async () => {
    running = await serve(
      createBigintRouter({
        accounts: {
          read: (params) => {
            seen.read = params;
            return { ...account, id: params.id };
          },
          create: (params) => {
            seen.create = params;
            return { status: 201, body: params.account, headers: { id: params.account.id } };
          },
          count: () => 9007199254740993n,
        },
      }),
    );
  });
  afterAll(() => running.close());

  it("round-trips a body exactly, as JSON numbers on the wire", async () => {
    const api = createBigintClient({ baseUrl: running.base });
    const created = await api.accounts.create({ account });
    expect(created).toEqual({ status: 201, headers: { id: account.id }, body: account });
    expect((seen.create as { account: unknown }).account).toEqual(account);
    const raw = await fetch(`${running.base}/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"id":9007199254740993,"balance":1.10,"ratio":1e400,"total":1,"count":0,"ids":[],"limits":{},"code":"7","small":2}',
    });
    expect(await raw.text()).toBe(
      '{"id":9007199254740993,"balance":1.10,"ratio":1e400,"total":1,"count":0,"ids":[],"limits":{},"code":"7","small":2}',
    );
  });

  it("sends path, query and header parameters exactly", async () => {
    const api = createBigintClient({ baseUrl: running.base });
    const read = await api.accounts.read({
      id: 9007199254740997n,
      after: 9007199254740999n,
      total: 18446744073709551615n,
    });
    expect(read.id).toBe(9007199254740997n);
    expect(seen.read).toEqual({ id: 9007199254740997n, after: 9007199254740999n, total: 18446744073709551615n });
    expect(await api.accounts.count()).toBe(9007199254740993n);
  });

  it("rejects out-of-range values with 400", async () => {
    const res = await fetch(`${running.base}/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"id":1,"balance":1,"ratio":1,"total":1,"count":18446744073709551616,"ids":[],"limits":{},"code":"1","small":1}',
    });
    expect(res.status).toBe(400);
  });
});

describe("big-numbers.tsp (string): exact numbers across the grouped client and the Express server", () => {
  let running: Running;
  const seen: Record<string, unknown> = {};
  const account = {
    id: "9007199254740993",
    balance: "0.1000000000000000000001",
    ratio: "12.50",
    total: "123456789012345678901234567890",
    count: "18446744073709551615",
    ids: ["1", "9007199254740995"],
    limits: { a: "-9007199254740993" },
    code: "9007199254740993",
    small: 1,
    share: 0.5,
  };

  beforeAll(async () => {
    running = await serve(
      createStringRouter({
        accounts: {
          read: (params) => {
            seen.read = params;
            return { ...account, id: params.id };
          },
          create: (params) => {
            seen.create = params;
            return { status: 201, body: params.account, headers: { id: params.account.id } };
          },
          count: () => "9007199254740993",
        },
      }),
    );
  });
  afterAll(() => running.close());

  it("round-trips a body exactly, as JSON numbers on the wire", async () => {
    const api = createStringClient({ baseUrl: running.base });
    const created = await api.accounts.create({ account });
    expect(created).toEqual({ status: 201, headers: { id: account.id }, body: account });
    expect((seen.create as { account: unknown }).account).toEqual(account);
    const raw = await fetch(`${running.base}/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"id":9007199254740993,"balance":1.10,"ratio":1e400,"total":1,"count":0,"ids":[],"limits":{},"code":"7","small":2}',
    });
    expect(await raw.text()).toBe(
      '{"id":9007199254740993,"balance":1.10,"ratio":1e400,"total":1,"count":0,"ids":[],"limits":{},"code":"7","small":2}',
    );
  });

  it("sends path, query and header parameters exactly", async () => {
    const api = createStringClient({ baseUrl: running.base });
    const read = await api.accounts.read({
      id: "9007199254740997",
      after: "9007199254740999",
      total: "18446744073709551615",
    });
    expect(read.id).toBe("9007199254740997");
    expect(seen.read).toEqual({ id: "9007199254740997", after: "9007199254740999", total: "18446744073709551615" });
    expect(await api.accounts.count()).toBe("9007199254740993");
  });

  it("rejects out-of-range values with 400", async () => {
    const res = await fetch(`${running.base}/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"id":1,"balance":1,"ratio":1,"total":1,"count":18446744073709551616,"ids":[],"limits":{},"code":"1","small":1}',
    });
    expect(res.status).toBe(400);
  });
});
