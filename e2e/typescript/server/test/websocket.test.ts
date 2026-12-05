import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocketClient from "ws";
import { createSocketClient } from "../generated/websocket/client";
import type { SocketApiClient } from "../generated/websocket/client";
import { attachSocketWebSockets } from "../generated/websocket/server";
import { serve } from "./harness";
import type { Running } from "./harness";

let running: Running;
let api: SocketApiClient;
let unauthenticated: SocketApiClient;
const errors: unknown[] = [];

function messages(socket: WebSocket, count: number): Promise<string[]> {
  const got: string[] = [];
  return new Promise((resolve, reject) => {
    socket.addEventListener("message", (e) => {
      got.push(String(e.data));
      if (got.length === count) resolve(got);
    });
    socket.addEventListener("error", () => reject(new Error("socket error")));
    socket.addEventListener("close", () => reject(new Error("closed early")));
  });
}

beforeAll(async () => {
  running = await serve(express.Router(), (server) => {
    attachSocketWebSockets(
      server,
      {
        sockets: {
          connect: (params, socket, ctx) => {
            socket.send(JSON.stringify({ params, path: ctx.req.params }));
            socket.on("message", (data) => socket.send(`echo:${String(data)}`));
          },
          collisions: (params, socket) => {
            socket.send(JSON.stringify(params));
          },
          closing: (socket) => {
            socket.close(4001, "bye");
          },
        },
      },
      { auth: { BearerAuth: (token) => token === "good" }, onError: (e) => errors.push(e) },
    );
  });
  api = createSocketClient({ baseUrl: running.base, headers: { authorization: "Bearer good" } });
  unauthenticated = createSocketClient({ baseUrl: running.base });
});

afterAll(() => running.close());

function status(url: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve) => {
    const socket = new WebSocketClient(url, { headers });
    socket.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    socket.on("open", () => {
      socket.close();
      resolve(101);
    });
    socket.on("error", () => undefined);
  });
}

describe("websocket.tsp: generated client against generated server", () => {
  it("opens a socket with path, query, header and cookie parameters and echoes messages", async () => {
    const socket = await api.sockets.connect({
      room: "lobby room",
      target: "user",
      trace: "t-9",
      sid: "s-1",
      labels: ["a", "b"],
      ids: [1, 2, 3],
    });
    const received = messages(socket, 2);
    socket.addEventListener("open", () => socket.send("ping"));
    const [params, echo] = await received;
    socket.close();
    expect(JSON.parse(params!).params).toEqual({
      room: "lobby room",
      target: "user",
      trace: "t-9",
      sid: "s-1",
      labels: ["a", "b"],
      ids: [1, 2, 3],
    });
    expect(echo).toBe("echo:ping");
  });

  it("omits optional parameters", async () => {
    const socket = await api.sockets.connect({ room: "r", target: "t" });
    const [params] = await messages(socket, 1);
    socket.close();
    expect(JSON.parse(params!).params).toEqual({ room: "r", target: "t" });
  });

  it("keeps parameters named like client internals apart", async () => {
    const socket = await api.sockets.collisions({ http: "h", baseUrl: "b", consume: "c" });
    const [params] = await messages(socket, 1);
    socket.close();
    expect(JSON.parse(params!)).toEqual({ http: "h", baseUrl: "b", consume: "c" });
  });

  it("serves a NoAuth operation without credentials and relays the close code", async () => {
    const socket = await unauthenticated.sockets.closing();
    const closed = await new Promise<{ code: number; reason: string }>((resolve) =>
      socket.addEventListener("close", (e) => resolve({ code: e.code, reason: e.reason })),
    );
    expect(closed).toEqual({ code: 4001, reason: "bye" });
  });

  it("refuses the upgrade without valid bearer credentials (401)", async () => {
    const url = `${running.base.replace("http", "ws")}/rooms/x?target[type]=u`;
    expect(await status(url)).toBe(401);
    expect(await status(url, { authorization: "Bearer bad" })).toBe(401);
    expect(await status(url, { authorization: "Bearer good" })).toBe(101);
    const refused = await unauthenticated.sockets.connect({ room: "x", target: "u" });
    const outcome = await new Promise<string>((resolve) => {
      refused.addEventListener("error", () => resolve("error"));
      refused.addEventListener("open", () => resolve("open"));
    });
    expect(outcome).toBe("error");
  });

  it("refuses invalid parameters (400) and unknown paths (404)", async () => {
    const auth = { authorization: "Bearer good" };
    const base = running.base.replace("http", "ws");
    expect(await status(`${base}/rooms/x`, auth)).toBe(400);
    expect(await status(`${base}/rooms/x?target[type]=u&ids[]=a,b`, auth)).toBe(400);
    expect(await status(`${base}/nowhere`, auth)).toBe(404);
  });

  it("closes the socket when the AbortSignal fires", async () => {
    const controller = new AbortController();
    const socket = await api.sockets.connect({ room: "r", target: "t" }, { signal: controller.signal });
    await messages(socket, 1);
    const closed = new Promise<void>((resolve) => socket.addEventListener("close", () => resolve()));
    controller.abort();
    await closed;
    expect(socket.readyState).toBe(WebSocket.CLOSED);
  });
});
