import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { sseNextjs } from "./tester.js";
import { typecheck } from "./typecheck.js";

const spec = `
  @service namespace Media;
  model Pet { name: string }
  model Bundle { caption: HttpPart<string>; pet: HttpPart<Pet>; photo: HttpPart<File>; extra?: HttpPart<string>; tags?: HttpPart<string>[] }
  @route("/media") interface Media {
    @get @route("/raw") raw(): { @header contentType: "application/octet-stream"; @body data: bytes };
    @put @route("/raw") upload(@body data: bytes): void;
    @get @route("/file") download(): File;
    @get @route("/form") form(): { @header contentType: "multipart/form-data"; @multipartBody body: Bundle };
    @get @route("/mixed") mixed(): { @header contentType: "multipart/mixed"; @multipartBody body: [HttpPart<Pet>, HttpPart<File>] };
    @post @route("/parts") parts(@header contentType: "multipart/mixed", @multipartBody body: [HttpPart<string>, HttpPart<File>]): void;
    @get @route("/lines") lines(): TypeSpec.Http.Streams.JsonlStream<Pet>;
    @post @route("/ingest") ingest(...TypeSpec.Http.Streams.JsonlStream<Pet>): { count: int32 };
    @get @route("/search") search(@query @encode(ArrayEncoding.pipeDelimited) tags: string[], @header @encode(DateTimeKnownEncoding.rfc7231) since: utcDateTime): {
      @header @encode(DateTimeKnownEncoding.rfc7231) lastModified: utcDateTime;
      @body pets: Pet[];
    };
  }
`;

const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function write(sub: string, outputs: Record<string, string>): string {
  for (const [path, content] of Object.entries(outputs)) {
    mkdirSync(dirname(join(dir, sub, path)), { recursive: true });
    writeFileSync(join(dir, sub, path), content);
  }
  return join(dir, sub);
}

interface Call {
  url: URL;
  init: RequestInit & { duplex?: string };
}

function stub(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = async (input: URL | string, init: RequestInit) => {
    const call = { url: new URL(String(input)), init };
    calls.push(call);
    return respond(call);
  };
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch };
}

async function load(emitterOptions: Record<string, unknown>) {
  const { outputs } = await sseNextjs(
    { features: { "react-query": false, "server-actions": false } },
    emitterOptions,
  ).compile(spec);
  return {
    outputs,
    module: await import(
      pathToFileURL(join(write(JSON.stringify(emitterOptions).replaceAll(/\W/g, ""), outputs), "client/index.ts")).href
    ),
  };
}

async function loadFlat(emitterOptions: Record<string, unknown>) {
  const { outputs } = await sseNextjs(
    { "client-style": "flat", features: { "react-query": false } },
    { layout: "single-file", ...emitterOptions },
  ).compile(
    spec.replace(/    @post @route\("\/parts"\)[^\n]*\n/, "").replace(/    @get @route\("\/search"\)[\s\S]*?\};\n/, ""),
  );
  return {
    outputs,
    module: await import(
      pathToFileURL(join(write(`flat${JSON.stringify(emitterOptions).replaceAll(/\W/g, "")}`, outputs), "client.ts"))
        .href
    ),
  };
}

describe("flat client transports", () => {
  it("type-checks", async () => {
    for (const options of [{}, { features: { zod: true } }, { features: { zod: true }, "date-type": "date" }]) {
      const { outputs } = await loadFlat(options);
      expect(typecheck(outputs, { exactOptionalPropertyTypes: true })).toBe("");
    }
  });

  it("reads bytes, files, multipart and JSON Lines and sends binary and JSON Lines bodies", async () => {
    const { module } = await loadFlat({});
    const encoder = new TextEncoder();
    const { calls, fetch } = stub(async ({ url, init }) => {
      switch (url.pathname) {
        case "/media/raw":
          return init.method === "GET"
            ? new Response(new Uint8Array([7]), { headers: { "content-type": "application/octet-stream" } })
            : new Response(null, { status: 204 });
        case "/media/file":
          return new Response("f", { headers: { "content-disposition": "attachment; filename*=UTF-8''r%C3%A9.txt" } });
        case "/media/form": {
          const form = new FormData();
          form.append("caption", "c");
          form.append("pet", new Blob(['{"name":"p"}'], { type: "application/json" }));
          form.append("photo", new Blob(["x"]), "x.png");
          return new Response(form);
        }
        case "/media/lines":
          return new Response(encoder.encode('{"name":"a"}\n{"name":"b"}\n'), {
            headers: { "content-type": "application/jsonl" },
          });
        case "/media/ingest":
          return Response.json({
            count: (await new Response(init.body as ReadableStream).text()).split("\n").filter(Boolean).length,
          });
        default:
          return Response.json([], { headers: { "last-modified": "Sun, 06 Nov 1994 08:49:37 GMT" } });
      }
    });
    const api = new module.MediaClient({ baseUrl: "http://x", fetch });
    expect([...(await api.raw())]).toEqual([7]);
    expect((await api.download()).name).toBe("ré.txt");
    const form = await api.form();
    expect(form.pet).toEqual({ name: "p" });
    const names: string[] = [];
    for await (const pet of api.lines()) names.push(pet.name);
    expect(names).toEqual(["a", "b"]);
    expect(await api.ingest([{ name: "a" }, { name: "b" }, { name: "c" }])).toEqual({ count: 3 });
    expect(calls.at(-1)!.init.duplex).toBe("half");
    await api.upload(new Uint8Array([1]));
    expect(new Headers(calls.at(-1)!.init.headers).get("content-type")).toBe("application/octet-stream");
  });
});

describe("binary, file, multipart and JSON Lines transports", () => {
  it("type-checks with and without zod", async () => {
    for (const options of [
      {},
      { features: { zod: true } },
      { features: { zod: true, effect: true }, "date-type": "date" },
    ]) {
      const { outputs } = await sseNextjs({ features: { effect: true } }, options).compile(spec);
      expect(typecheck(outputs, { exactOptionalPropertyTypes: true, types: ["node"] })).toBe("");
    }
  });

  it("sends and reads raw bytes and files", async () => {
    const { module } = await load({ features: { zod: true } });
    const { calls, fetch } = stub(({ url }) => {
      if (url.pathname.endsWith("/raw"))
        return new Response(new Uint8Array([1, 2, 255]), { headers: { "content-type": "application/octet-stream" } });
      return new Response("hello", {
        headers: { "content-type": "text/plain", "content-disposition": 'attachment; filename="a b.txt"' },
      });
    });
    const api = module.createMediaClient({ baseUrl: "http://x", fetch });
    const bytes = await api.media.raw();
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect([...bytes]).toEqual([1, 2, 255]);
    const file = await api.media.download();
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe("a b.txt");
    expect(await file.text()).toBe("hello");
    await api.media.upload({ data: new Uint8Array([9]) });
    const put = calls.at(-1)!;
    expect(new Headers(put.init.headers).get("content-type")).toBe("application/octet-stream");
    expect(put.init.body).toEqual(new Uint8Array([9]));
  });

  it("reads multipart responses", async () => {
    const { module } = await load({});
    const { fetch } = stub(() => {
      const form = new FormData();
      form.append("caption", "hi");
      form.append("pet", new Blob(['{"name":"rex"}'], { type: "application/json" }));
      form.append("photo", new Blob(["img"], { type: "image/png" }), "p.png");
      form.append("tags", "a");
      form.append("tags", "b");
      return new Response(form);
    });
    const api = module.createMediaClient({ baseUrl: "http://x", fetch });
    const bundle = await api.media.form();
    expect(bundle.caption).toBe("hi");
    expect(bundle.pet).toEqual({ name: "rex" });
    expect(await bundle.photo.text()).toBe("img");
    expect(bundle.tags).toEqual(["a", "b"]);
    expect("extra" in bundle).toBe(false);
  });

  it("reads positional multipart/mixed responses", async () => {
    const { module } = await load({});
    const wire = [
      '--b1\r\nContent-Type: application/json\r\n\r\n{"name":"rex"}\r\n',
      '--b1\r\nContent-Type: image/png\r\nContent-Disposition: attachment; filename="p.png"\r\n\r\nimg\r\n',
      "--b1--\r\n",
    ].join("");
    const { fetch } = stub(() => new Response(wire, { headers: { "content-type": 'multipart/mixed; boundary="b1"' } }));
    const api = module.createMediaClient({ baseUrl: "http://x", fetch });
    const result = await api.media.mixed();
    expect(result.item1).toEqual({ name: "rex" });
    expect(result.item2.type).toBe("image/png");
    expect(result.item2.name).toBe("p.png");
    expect(await result.item2.text()).toBe("img");
  });

  it("sends tuple-form multipart bodies by part position", async () => {
    const { module } = await load({});
    const { calls, fetch } = stub(() => new Response(null, { status: 204 }));
    const api = module.createMediaClient({ baseUrl: "http://x", fetch });
    await api.media.parts({ body: { item1: "note", item2: new Blob(["x"]) } });
    const form = calls[0].init.body as FormData;
    expect(form.get("part1")).toBe("note");
    expect(await (form.get("part2") as Blob).text()).toBe("x");
  });

  it("streams JSON Lines both ways", async () => {
    const { module } = await load({ features: { zod: true } });
    const encoder = new TextEncoder();
    const chunks = ['{"name":"a"}\r\n{"na', 'me":"b"}\n\n{"name":"c"}'];
    const { calls, fetch } = stub(async ({ url, init }) => {
      if (url.pathname.endsWith("/lines")) {
        return new Response(
          new ReadableStream({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
              controller.close();
            },
          }),
          { headers: { "content-type": "application/jsonl" } },
        );
      }
      const text = await new Response(init.body as ReadableStream).text();
      return Response.json({ count: text.split("\n").filter(Boolean).length });
    });
    const api = module.createMediaClient({ baseUrl: "http://x", fetch });
    const names: string[] = [];
    for await (const pet of api.media.lines()) names.push(pet.name);
    expect(names).toEqual(["a", "b", "c"]);
    expect(new Headers(calls[0].init.headers).get("accept")).toBe("application/jsonl");
    async function* pets() {
      yield { name: "x" };
      yield { name: "y" };
    }
    expect(await api.media.ingest({ body: pets() })).toEqual({ count: 2 });
    expect(calls[1].init.duplex).toBe("half");
    expect(new Headers(calls[1].init.headers).get("content-type")).toBe("application/jsonl");
    // invalid items fail validation
    chunks.splice(0, chunks.length, '{"nope":1}\n');
    await expect(async () => {
      for await (const _ of api.media.lines()) {
        // consume stream to trigger validation error
      }
    }).rejects.toThrow();
  });

  it("joins delimited arrays and writes HTTP dates", async () => {
    const { module } = await load({ features: { zod: true }, "date-type": "date" });
    const modified = "Sun, 06 Nov 1994 08:49:37 GMT";
    const { calls, fetch } = stub(() => Response.json([{ name: "a" }], { headers: { "last-modified": modified } }));
    const api = module.createMediaClient({ baseUrl: "http://x", fetch });
    const since = new Date(Date.UTC(1994, 10, 6, 8, 49, 37));
    const result = await api.media.search({ tags: ["a", "b"], since });
    expect(calls[0].url.searchParams.get("tags")).toBe("a|b");
    expect(new Headers(calls[0].init.headers).get("since")).toBe(modified);
    expect(result.headers.lastModified.getTime()).toBe(since.getTime());
  });
});
