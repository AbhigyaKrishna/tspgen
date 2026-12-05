import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expectDiagnostics } from "@typespec/compiler/testing";
import { afterAll, describe, expect, it } from "vitest";
import { nextjs } from "./tester.js";
import { typecheck } from "./typecheck.js";

const spec = `
  using TspGen;
  @service @useAuth(BearerAuth) namespace Socket;
  @meta("typescript:ts-nextjs-client", #{ webSocket: true })
  interface Sockets {
    @get @route("/rooms/{room}") connect(
      @path room: string,
      @query("target[type]") target: string,
      @header("x-trace") trace?: string,
      @cookie sid?: string,
      @query(#{ name: "labels[]", explode: true }) labels?: string[],
    ): { @statusCode status: 101 };
    @useAuth(NoAuth) @get @route("/close") closing(): void;
  }
  @route("/http") op ping(): { ok: boolean };
`;
const flatSpec = spec.replace(/\s*@header\("x-trace"\) trace\?: string,\s*@cookie sid\?: string,/, "");

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function write(sub: string, outputs: Record<string, string>): string {
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, sub, path)), { recursive: true });
    writeFileSync(join(dir, sub, path), content);
  }
  return join(dir, sub);
}

class FakeSocket {
  closed = false;
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
    readonly protocols?: string | string[],
  ) {}
  close() {
    this.closed = true;
  }
}

function factory() {
  const sockets: FakeSocket[] = [];
  const webSocket = (url: string, init: { headers: Headers; protocols?: string | string[] }) => {
    const socket = new FakeSocket(url, Object.fromEntries(init.headers), init.protocols);
    sockets.push(socket);
    return socket as unknown as WebSocket;
  };
  return { sockets, webSocket };
}

describe("WebSocket operations (@meta webSocket)", () => {
  it("type-check in both styles and skip hooks, actions and Effect", async () => {
    for (const [target, source] of [
      [{ features: { effect: true } }, spec],
      [{ "client-style": "flat", features: { effect: true } }, flatSpec],
    ] as const) {
      const { outputs } = await nextjs(target, { features: { zod: true } }).compile(source);
      expect(typecheck(outputs, { exactOptionalPropertyTypes: true, types: ["node"] })).toBe("");
      const all = Object.entries(outputs)
        .filter(([p]) => /hooks|actions|effect/.test(p))
        .map(([, c]) => c)
        .join("\n");
      expect(all).not.toMatch(/connect|closing/i);
    }
  });

  it("opens grouped-client sockets with URL, credentials and handshake headers", async () => {
    const { outputs } = await nextjs({ features: { "react-query": false, "server-actions": false } }).compile(spec);
    const module = await import(pathToFileURL(join(write("grouped", outputs), "client/index.ts")).href);
    const { sockets, webSocket } = factory();
    const api = module.createSocketClient({
      baseUrl: "https://api.test/v1",
      webSocket,
      auth: { BearerAuth: () => "tok" },
    });
    const controller = new AbortController();
    await api.sockets.connect(
      { room: "a b", target: "x", trace: "t1", sid: "s", labels: ["p", "q"] },
      { protocols: ["chat"], signal: controller.signal },
    );
    const [socket] = sockets;
    expect(socket.url).toBe("wss://api.test/v1/rooms/a%20b?target%5Btype%5D=x&labels%5B%5D=p&labels%5B%5D=q");
    expect(socket.headers).toMatchObject({ authorization: "Bearer tok", "x-trace": "t1", cookie: "sid=s" });
    expect(socket.protocols).toEqual(["chat"]);
    controller.abort();
    expect(socket.closed).toBe(true);
    await api.sockets.closing();
    expect(sockets[1].headers.authorization).toBeUndefined();
  });

  it("opens flat-client sockets", async () => {
    const { outputs } = await nextjs(
      { "client-style": "flat", features: { "react-query": false } },
      { layout: "single-file" },
    ).compile(flatSpec);
    const module = await import(pathToFileURL(join(write("flat", outputs), "client.ts")).href);
    const { sockets, webSocket } = factory();
    const api = new module.SocketClient({ baseUrl: "http://api.test", webSocket, auth: { BearerAuth: () => "tok" } });
    await api.connect("r", { "target[type]": "x" }, { headers: { "x-extra": "1" } });
    expect(sockets[0].url).toBe("ws://api.test/rooms/r?target%5Btype%5D=x");
    expect(sockets[0].headers).toMatchObject({ authorization: "Bearer tok", "x-extra": "1" });
  });

  it("rejects WebSocket metadata on operations with payloads", async () => {
    const [, diagnostics] = await nextjs().compileAndDiagnose(`
      using TspGen;
      @service namespace S;
      @meta("typescript:ts-nextjs-client", #{ webSocket: true }) @post op send(@body b: { a: string }): void;
    `);
    expectDiagnostics(diagnostics, { code: "@abhigyakrishna/tspgen-typescript/invalid-websocket" });
  });
});
