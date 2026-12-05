import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { BigNumbersClient, bigNumbersKeys, bigNumbersQueries } from "../generated/big-flat";

const WIRE =
  '{"id":9007199254740993,"balance":12.50,"ratio":0.1000000000000000000001,"total":123456789012345678901234567890,"count":18446744073709551615,"ids":[9007199254740995],"limits":{"a":1},"code":"9007199254740993","small":1}';
const respond = (text: string, init: ResponseInit = {}) => {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return new Response(text, { ...init, headers });
};

describe("big-numbers.tsp: flat client with big-numbers: bigint", () => {
  it("decodes exact values and sends exact parameters", async () => {
    const fetch = vi.fn(async () => respond(WIRE));
    const api = new BigNumbersClient({ baseUrl: "http://x", fetch });
    const account = await api.read(
      9007199254740993n,
      { after: 9007199254740995n },
      { "x-total": 18446744073709551615n },
    );
    expect(account).toEqual({
      id: 9007199254740993n,
      balance: "12.50",
      ratio: "0.1000000000000000000001",
      total: 123456789012345678901234567890n,
      count: 18446744073709551615n,
      ids: [9007199254740995n],
      limits: { a: 1n },
      code: 9007199254740993n,
      small: 1,
    });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://x/accounts/9007199254740993?after=9007199254740995");
    expect(new Headers(init.headers).get("x-total")).toBe("18446744073709551615");
  });

  it("encodes request bodies as exact JSON numbers", async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      respond(String(init?.body), { status: 201, headers: { "x-id": "9007199254740993" } }),
    );
    const api = new BigNumbersClient({ baseUrl: "http://x", fetch });
    const body = {
      id: 9007199254740993n,
      balance: "1.10",
      ratio: "1",
      total: 1n,
      count: 0n,
      ids: [],
      limits: {},
      code: 7n,
      small: 2,
    };
    const created = await api.create(body);
    expect((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body).toBe(
      '{"id":9007199254740993,"balance":1.10,"ratio":1,"total":1,"count":0,"ids":[],"limits":{},"code":"7","small":2}',
    );
    expect(created).toEqual({ status: 201, headers: { id: 9007199254740993n }, body });
  });

  it("builds bigint-free query keys TanStack Query can hash", async () => {
    const fetch = vi.fn(async () => respond(WIRE));
    const api = new BigNumbersClient({ baseUrl: "http://x", fetch });
    const queryClient = new QueryClient();
    const vars = { id: 9007199254740993n };
    const account = await queryClient.fetchQuery(bigNumbersQueries.accounts.read(api, vars));
    expect(account.id).toBe(9007199254740993n);
    expect(queryClient.getQueryData(bigNumbersKeys.accounts.read(vars))).toEqual(account);
  });
});
