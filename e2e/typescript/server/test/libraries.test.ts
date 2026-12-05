import { context, propagation, trace, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import { Exit, Schema } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DirectoryClient, DirectoryError } from "../generated/libraries-flat/client";
import { createDirectoryRouter as createFlatRouter } from "../generated/libraries-flat/server";
import { createDirectoryClient } from "../generated/libraries/client";
import type { DirectoryApiClient } from "../generated/libraries/client";
import { MemberEffectSchema, MemberSchema } from "../generated/libraries/models";
import type { Member } from "../generated/libraries/models";
import { createDirectoryRouter } from "../generated/libraries/server";
import { serve } from "./harness";
import type { Running } from "./harness";

const ID = "6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70";
const OTHER = "0b8f1d2e-3c4a-4b5d-8e6f-7a8b9c0d1e2f";
const ada: Member = { id: ID, email: "ada@example.com", team: ID };

const exporter = new InMemorySpanExporter();
const contextManager = new AsyncLocalStorageContextManager().enable();
let running: Running;
let flat: Running;
let api: DirectoryApiClient;
let flatApi: DirectoryClient;

function handlers() {
  return {
    members: {
      read: ({ id }: { id: string }) => {
        if (id === OTHER) throw new Error("boom");
        // A span the handler starts nests under the route's SERVER span.
        return trace.getTracer("e2e").startActiveSpan("load member", (span) => {
          span.end();
          return { ...ada, id };
        });
      },
      list: ({ ids }: { ids?: string[] }) => (ids ?? [ID]).map((id) => ({ ...ada, id })),
      create: ({ member }: { member: Member }) =>
        trace.getTracer("e2e").startActiveSpan("store member", (span) => {
          span.end();
          return member;
        }),
    },
  };
}

beforeAll(async () => {
  context.setGlobalContextManager(contextManager);
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }));
  running = await serve(createDirectoryRouter(handlers()));
  flat = await serve(createFlatRouter(handlers()));
  api = createDirectoryClient({ baseUrl: running.base });
  flatApi = new DirectoryClient({ baseUrl: flat.base });
});

afterAll(async () => {
  await Promise.all([running.close(), flat.close()]);
  trace.disable();
  propagation.disable();
  context.disable();
});

beforeEach(() => exporter.reset());

/** The finished spans once `count` have ended (a SERVER span ends when its response is finished, after the client reads it). */
async function spans(count: number): Promise<ReadableSpan[]> {
  for (let i = 0; i < 100 && exporter.getFinishedSpans().length < count; i++)
    await new Promise((r) => setTimeout(r, 10));
  return exporter.getFinishedSpans();
}

function named(all: ReadableSpan[], name: string, kind: SpanKind): ReadableSpan {
  const span = all.find((s) => s.name === name && s.kind === kind);
  expect(span, `${SpanKind[kind]} span ${name}`).toBeDefined();
  return span!;
}

describe("libraries.tsp: format-checks", () => {
  it("zod and Effect model schemas check @format(uuid) and @format(email) strings", () => {
    const decode = Schema.decodeUnknownExit(MemberEffectSchema);
    for (const [value, ok] of [
      [ada, true],
      [{ ...ada, manager: OTHER, aliases: ["grace@example.org"] }, true],
      [{ ...ada, id: "42" }, false],
      [{ ...ada, email: "not an email" }, false],
      [{ ...ada, manager: "nope" }, false],
      [{ ...ada, aliases: ["grace@example.org", "@example.org"] }, false],
    ] as const) {
      expect(MemberSchema.safeParse(value).success, JSON.stringify(value)).toBe(ok);
      expect(Exit.isSuccess(decode(value)), JSON.stringify(value)).toBe(ok);
    }
  });

  it("the Express server rejects malformed uuid parameters and email bodies with 400 (zod)", async () => {
    const res = await fetch(`${running.base}/members/not-a-uuid`);
    expect(res.status).toBe(400);
    const listed = await fetch(`${running.base}/members?ids=${ID}&ids=bad`);
    expect(listed.status).toBe(400);
    const created = await fetch(`${running.base}/members`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...ada, email: "nope" }),
    });
    expect(created.status).toBe(400);
    expect(await api.members.read({ id: ID })).toEqual(ada);
  });

  it("the Express server rejects them with 400 (Effect schema-library)", async () => {
    expect((await fetch(`${flat.base}/members/not-a-uuid`)).status).toBe(400);
    const created = await fetch(`${flat.base}/members`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...ada, aliases: ["x"] }),
    });
    expect(created.status).toBe(400);
    expect((await fetch(`${flat.base}/members/${ID}`)).status).toBe(200);
  });

  it("the flat client validates uuid path parameters and email bodies before sending", async () => {
    await expect(flatApi.read("not-a-uuid")).rejects.toThrow();
    await expect(flatApi.create({ ...ada, email: "nope" })).rejects.toThrow();
    await expect(flatApi.list({ ids: ["bad"] })).rejects.toThrow();
    expect(await spans(0)).toEqual([]);
    expect(await flatApi.create(ada)).toEqual(ada);
  });
});

describe("libraries.tsp: opentelemetry", () => {
  for (const style of ["grouped", "flat"] as const) {
    it(`${style}: a call is a CLIENT span whose trace the server's SERVER span continues`, async () => {
      const member = style === "grouped" ? await api.members.read({ id: ID }) : await flatApi.read(ID);
      expect(member.id).toBe(ID);
      const all = await spans(3);
      const client = named(all, "GET /members/{id}", SpanKind.CLIENT);
      const server = named(all, "GET /members/{id}", SpanKind.SERVER);
      const inner = named(all, "load member", SpanKind.INTERNAL);
      expect(server.spanContext().traceId).toBe(client.spanContext().traceId);
      expect(server.parentSpanContext?.spanId).toBe(client.spanContext().spanId);
      expect(inner.parentSpanContext?.spanId).toBe(server.spanContext().spanId);
      expect(client.attributes).toMatchObject({
        "http.request.method": "GET",
        "url.template": "/members/{id}",
        "http.response.status_code": 200,
      });
      expect(server.attributes).toMatchObject({
        "http.request.method": "GET",
        "http.route": "/members/{id}",
        "http.response.status_code": 200,
      });
      expect(server.status.code).toBe(SpanStatusCode.UNSET);
    });

    it(`${style}: a JSON body route keeps the handler in the server span past the body parser`, async () => {
      if (style === "grouped") await api.members.create({ member: ada });
      else await flatApi.create(ada);
      const all = await spans(3);
      const client = named(all, "POST /members", SpanKind.CLIENT);
      const server = named(all, "POST /members", SpanKind.SERVER);
      const inner = named(all, "store member", SpanKind.INTERNAL);
      expect(server.parentSpanContext?.spanId).toBe(client.spanContext().spanId);
      expect(inner.parentSpanContext?.spanId).toBe(server.spanContext().spanId);
    });

    it(`${style}: a handler exception marks both spans as errors (500)`, async () => {
      const failed = style === "grouped" ? api.members.read({ id: OTHER }) : flatApi.read(OTHER);
      await expect(failed).rejects.toBeInstanceOf(style === "grouped" ? Error : DirectoryError);
      const all = await spans(2);
      const client = named(all, "GET /members/{id}", SpanKind.CLIENT);
      const server = named(all, "GET /members/{id}", SpanKind.SERVER);
      expect(server.attributes["http.response.status_code"]).toBe(500);
      expect(server.status.code).toBe(SpanStatusCode.ERROR);
      expect(server.events.some((e) => e.name === "exception")).toBe(true);
      expect(client.attributes["http.response.status_code"]).toBe(500);
      expect(client.status.code).toBe(SpanStatusCode.ERROR);
    });
  }

  it("a 400 is not a server error, but the client span records it", async () => {
    await expect(api.members.read({ id: "nope" })).rejects.toBeInstanceOf(Error);
    const all = await spans(2);
    expect(named(all, "GET /members/{id}", SpanKind.SERVER).status.code).toBe(SpanStatusCode.UNSET);
    expect(named(all, "GET /members/{id}", SpanKind.CLIENT).status.code).toBe(SpanStatusCode.ERROR);
  });
});
