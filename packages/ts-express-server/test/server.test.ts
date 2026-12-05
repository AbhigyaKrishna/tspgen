import { describe, expect, it } from "vitest";
import { express, petSpec, streamExpress, Tester, TARGET, versionedExpress } from "./tester.js";
import { typecheck } from "./typecheck.js";

describe("Express server target", () => {
  it("emits handler interfaces and a router per service", async () => {
    const { outputs } = await express().compile(petSpec);
    expect(
      Object.keys(outputs)
        .filter((k) => k.startsWith("server/"))
        .toSorted(),
    ).toEqual(["server/index.ts", "server/petStore.ts", "server/runtime.ts"]);
    const service = outputs["server/petStore.ts"];
    expect(service).toContain("export interface PetsHandlers {");
    expect(service).toContain("get(params: PetsGetParams, ctx: HandlerContext): Promise<Pet> | Pet;");
    expect(service).toContain(
      "create(params: PetsCreateParams, ctx: HandlerContext): Promise<CreateResult> | CreateResult;",
    );
    expect(service).toContain(
      "export interface PetStoreApiHandlers {\n  petStore: PetStoreHandlers;\n  pets: PetsHandlers;\n}",
    );
    expect(service).toContain(
      "export function createPetStoreRouter(handlers: PetStoreApiHandlers, options: PetStoreRouterOptions = {}): Router {",
    );
    // Literal segments are registered before parameters.
    expect(service.indexOf('router.get("/pets/search"')).toBeLessThan(service.indexOf('router.get("/pets/:petId"'));
    expect(outputs["server/index.ts"]).toContain('export * from "./petStore";');
  });

  it("typechecks without zod", async () => {
    const { outputs } = await express().compile(petSpec);
    expect(outputs["server/petStore.ts"]).not.toContain("zod");
    expect(typecheck(outputs)).toBe("");
  });

  it("typechecks with zod validation and date codecs", async () => {
    const { outputs } = await express({}, { features: { zod: true }, "date-type": "date" }).compile(petSpec);
    expect(outputs["server/petStore.ts"]).toContain("const PetsGetParamsSchema = z.object({");
    expect(outputs["server/petStore.ts"]).toContain("const _schema3 = z.lazy(() => PetSchema);");
    expect(outputs["server/petStore.ts"]).toContain(
      'encodeWith(_schema3, result, true, validateResponses, "PetStore.Pets.get")',
    );
    expect(typecheck(outputs)).toBe("");
  });

  it("skips validation with features.validate off", async () => {
    const { outputs } = await express({ features: { validate: false } }, { features: { zod: true } }).compile(petSpec);
    expect(outputs["server/petStore.ts"]).not.toContain("ParamsSchema");
    expect(typecheck(outputs)).toBe("");
  });

  it("converts URI templates to Express 5 routes", async () => {
    const { outputs } = await express().compile(`
      @service namespace Files;
      @route("/files") interface Files {
        @get @route("/{+path}") read(@path path: string): string;
        @get @route("/v{version}/items{/id}") item(@path version: int32, @path id?: string): string;
        @get @route("/(raw)/{pet-id}") raw(@path("pet-id") petId: string): void;
      }
    `);
    const service = outputs["server/files.ts"];
    expect(service).toContain('router.get("/files/*path"');
    expect(service).toContain('router.get("/files/v:version/items{/:id}"');
    expect(service).toContain('router.get("/files/\\\\(raw\\\\)/:\\"pet-id\\""');
    expect(typecheck(outputs)).toBe("");
  });

  it("serves every path operator with RegExp routes, but not required fragments", async () => {
    const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-typescript", {
      targets: [{ [TARGET]: {} }],
    })
      .compileAndDiagnose(`
      @service namespace Paths;
      @route("/p") interface Paths {
        @get @route("/x{.ext}") label(@path ext: string): void;
        @get @route("/m{;color}") matrix(@path color: string): void;
        @get @route("/f{#frag}") fragment(@path frag: string): void;
      }
    `)
      .then(([r, d]) => [r as { outputs: Record<string, string> }, d] as const);
    expect(diagnostics.map((d) => d.code)).toEqual(["@abhigyakrishna/tspgen-core/unsupported-path-expression"]);
    const service = outputs["server/paths.ts"];
    expect(service).toContain("router.get(/^\\/p\\/x\\.(?<p0>[^/]*?)\\/?$/");
    expect(service).toContain("router.get(/^\\/p\\/m;color=(?<p0>[^/;]*)\\/?$/");
    expect(service).not.toContain("fragment(");
    expect(typecheck(outputs)).toBe("");
  });

  it("serves the operations of the selected version", async () => {
    const spec = `
      @versioned(Versions) @service namespace Shop;
      enum Versions { v1, v2 }
      model Item { id: int32; @added(Versions.v2) color?: string }
      @route("/items") interface Items {
        @get list(): Item[];
        @added(Versions.v2) @post create(@body item: Item): Item;
      }
    `;
    const { outputs: v1 } = await versionedExpress({}, { version: "v1" }).compile(spec);
    expect(v1["server/shop.ts"]).not.toContain("create(");
    expect(v1["models/Item.ts"]).not.toContain("color");
    expect(typecheck(v1)).toBe("");
    const { outputs: v2 } = await versionedExpress({}, { version: "v2" }).compile(spec);
    expect(v2["server/shop.ts"]).toContain('router.post("/items"');
    expect(typecheck(v2)).toBe("");
  });

  it("typechecks with the single-file layout and .js imports", async () => {
    const { outputs } = await express(
      {},
      { features: { zod: true }, layout: "single-file", "import-extension": ".js" },
    ).compile(petSpec);
    expect(outputs["server/petStore.ts"]).toContain('from "../types.js"');
    expect(typecheck(outputs, { module: "nodenext", moduleResolution: "nodenext" })).toBe("");
  });

  it("typechecks every transport without zod", async () => {
    const { outputs } = await streamExpress({}, { features: { "raw-streams": true } }).compile(`
      using TypeSpec.Http.Streams;
      @service @useAuth(BearerAuth | ApiKeyAuth<ApiKeyLocation.cookie, "sid"> | NoAuth) namespace Media;
      model Pet { name: string }
      @events union Feed { pet: Pet, @Events.contentType("text/plain") note: string }
      model Upload { photo: HttpPart<File>; pet: HttpPart<Pet>; tags?: HttpPart<string>[] }
      @route("/media") interface Media {
        @post @route("/upload") upload(@header contentType: "multipart/form-data", @multipartBody body: Upload): void;
        @post @route("/mixed") mixed(@header contentType: "multipart/mixed", @multipartBody body: [HttpPart<string>, HttpPart<File>]): void;
        @get @route("/form") form(): { @header contentType: "multipart/form-data"; @multipartBody body: Upload };
        @get @route("/events") events(): SSEStream<Feed>;
        @get @route("/raw") raw(): { @header contentType: "text/event-stream"; @body body: string };
        @get @route("/lines") lines(): JsonlStream<Pet>;
        @post @route("/ingest") ingest(...JsonlStream<Pet>): void;
        @get @route("/bytes") bytes(): HttpStream<bytes, "application/octet-stream", bytes>;
        @post @route("/bytes") upBytes(...HttpStream<bytes, "application/octet-stream", bytes>): int32;
        @get @route("/file") download(): File;
        @put @route("/file") putFile(@body file: File): void;
        @get @route("/x{.ext}{;v}/{a,b}") odd(@path ext: string, @path v?: string, @path a: string, @path b: string): void;
      }
    `);
    const media = outputs["server/media.ts"];
    expect(media).toBeDefined();
    // Event streams see the client's Last-Event-ID and may yield events with id / retry.
    expect(media).toContain(
      'router.get("/media/events", async (req, res) => {\n    const ctx: HandlerContext = { req, res, lastEventId: req.get("last-event-id") };',
    );
    expect(media).toContain("AsyncIterable<(Feed) & SseFields>");
    expect(media).toContain("AsyncIterable<(SseMessage) & SseFields>");
    expect(media).toContain("AsyncIterable<Pet> | Iterable<Pet>");
    expect(media).toContain(
      'router.get("/media/lines", async (req, res) => {\n    const ctx: HandlerContext = { req, res };',
    );
    expect(typecheck(outputs)).toBe("");
  });

  it("reports auth schemes it cannot check and lets a custom verifier check them", async () => {
    const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-typescript", {
      targets: [{ [TARGET]: {} }],
    }).compileAndDiagnose(`
      @service @useAuth(Digest | BearerAuth) namespace Sec {
        model Digest { type: AuthType.http; scheme: "Digest" }
        @route("/s") op s(): void;
      }
    `);
    expect(diagnostics.map((d) => d.code)).toEqual(["@abhigyakrishna/tspgen-core/unsupported-auth-scheme"]);
    expect(diagnostics[0]?.message).toBe(
      "Auth scheme 'Digest' (http Digest) has no built-in support in the Express server; alternatives needing it are only used through a custom verifier (auth.Digest).",
    );
    const service =
      Object.entries(outputs).find(([path]) => path.startsWith("server/") && path.endsWith("sec.ts"))?.[1] ??
      Object.values(outputs).join("\n");
    expect(service).toContain(
      'await authorize(ctx, [[{ id: "Digest", kind: "custom", challenge: "Digest" }], [{ id: "BearerAuth", kind: "bearer" }]], options.auth);',
    );
    expect(service).toContain("  Digest?: CustomAuthVerifier;");
    expect(service).toContain("  BearerAuth: AuthVerifier<string>;");
    expect(service).toContain("& { auth: SecAuth }");
    expect(typecheck(outputs)).toBe("");
  });

  it("fails closed for custom-only operations without a verifier; auth is then optional", async () => {
    const [{ outputs }] = await Tester.emit("@abhigyakrishna/tspgen-typescript", { targets: [{ [TARGET]: {} }] })
      .compileAndDiagnose(`
      @service @useAuth(Sig) namespace Sec {
        model Sig { type: AuthType.http; scheme: "Signature" }
        @route("/s") op s(): void;
      }
    `);
    const service =
      Object.entries(outputs).find(([path]) => path.startsWith("server/") && path.endsWith("sec.ts"))?.[1] ??
      Object.values(outputs).join("\n");
    expect(service).toContain(
      'await authorize(ctx, [[{ id: "Sig", kind: "custom", challenge: "Signature" }]], options.auth);',
    );
    expect(service).toContain("& { auth?: SecAuth }");
    expect(service).toContain(": SecRouterOptions = {}): Router {");
    expect(typecheck(outputs)).toBe("");
  });
});
