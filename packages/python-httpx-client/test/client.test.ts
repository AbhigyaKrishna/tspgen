import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FEATURES_SPEC } from "../../python/test/python.js";
import { emitter, source, TARGETS, Tester } from "../../python/test/tester.js";

const StreamTester = Tester.import("@typespec/http/streams");

const features = source(readFileSync(FEATURES_SPEC, "utf8"));

describe("httpx client", () => {
  it("emits sync and async clients with typed methods", async () => {
    const { outputs } = await emitter({
      package: "app.models",
      targets: [{ [TARGETS.client]: { package: "app.client" } }],
    }).compile(features);
    const client = outputs["app/client/client.py"];
    expect(client).toContain("class PetsOperations:");
    expect(client).toContain("class AsyncPetsOperations:");
    expect(client).toContain("    def read(self, id: _t.Annotated[_rt.Int64, _at.Ge(1)]) -> _m.Pet:");
    expect(client).toContain("    async def read(self, id: _t.Annotated[_rt.Int64, _at.Ge(1)]) -> _m.Pet:");
    expect(client).toContain(
      "    def lookup(self, name: str, *, active: bool | None = None, trace: str | None = None) -> _m.Binding:",
    );
    expect(client).toContain("class Client:");
    expect(client).toContain("class AsyncClient:");
    expect(outputs["app/client/__init__.py"]).toContain("from app.models.api import ApiError, Reply");
  });

  it("emits credentials, paging helpers, streams, WebSockets and the API version", async () => {
    const { outputs } = await StreamTester.emit("@abhigyakrishna/tspgen-python", {
      version: "v2",
      targets: [{ [TARGETS.client]: { "api-version": { in: "query", name: "api-version" } } }],
    }).compile(`
      @TypeSpec.Versioning.versioned(Versions)
      @service @useAuth(BearerAuth | ApiKeyAuth<ApiKeyLocation.header, "x-key">)
      namespace S;
      enum Versions { v1, v2 }
      model Pet { id: int32; }
      model Page { @pageItems items: Pet[]; @nextLink next?: string; }
      @list @get @route("/pets") op list(): Page;
      @get @route("/lines") op lines(): TypeSpec.Http.Streams.JsonlStream<Pet>;
      @TspGen.meta("python", #{ webSocket: true }) @get @route("/ws") op chat(): void;
    `);
    const client = outputs["client/client.py"];
    expect(client).toContain("bearer_auth: str | _t.Callable[[], str] | None = None,");
    expect(client).toContain("api_key_auth: str | _t.Callable[[], str] | None = None,");
    expect(client).toContain("api_version: str | None = _m.API_VERSION,");
    expect(client).toContain("    def list_items(self) -> _t.Iterator[_m.Pet]:");
    expect(client).toContain("    def lines(self) -> _api.Stream[_m.Pet]:");
    expect(client).toContain("    async def lines(self) -> _api.AsyncStream[_m.Pet]:");
    expect(client).toContain("return self._transport.websocket(_ops.S_CHAT");
  });
});
