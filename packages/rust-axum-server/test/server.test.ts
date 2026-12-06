import { describe, expect, it } from "vitest";
import { emitter, TARGETS } from "../../rust/test/tester.js";

describe("@tspgen/rust-axum-server", () => {
  it("generates Axum router, async services, dispatcher, mocks, swagger-ui, and WebSocket routes", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      module: "petstore::models",
      targets: [
        {
          [TARGETS.axum]: {
            module: "petstore::axum_server",
            "openapi-path": "openapi.yaml",
            features: { mocks: true, "swagger-ui": true, opentelemetry: true },
          },
        },
      ],
    }).compileAndDiagnose(`
      @service
      @useAuth(BearerAuth)
      namespace PetStore {
        model Pet { id: int64; name: string; }
        @route("/pets")
        interface Pets {
          @get list(@query limit?: int32): Pet[];
          @route("/{id}") @get read(@path id: int64): Pet;
          @post create(@body pet: Pet): { @statusCode _: 201; @body pet: Pet };
        }
        @TspGen.meta("rust", #{ webSocket: true })
        @route("/ws/{room}")
        interface Chat {
          @get connect(@path room: string): { @statusCode _: 101 };
        }
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(outputs["petstore/axum_server/mod.rs"]).toContain("pub use super::models as models;");
    expect(outputs["petstore/axum_server/services.rs"]).toContain("pub trait PetsService");
    expect(outputs["petstore/axum_server/services.rs"]).toContain("::axum::extract::ws::WebSocket");
    expect(outputs["petstore/axum_server/dispatcher.rs"]).toContain("pub struct ApiDispatcher");
    expect(outputs["petstore/axum_server/dispatcher.rs"]).toContain("swagger-ui");
    expect(outputs["petstore/axum_server/dispatcher.rs"]).toContain("opentelemetry");
    expect(outputs["petstore/axum_server/router.rs"]).toContain("pub fn router(");
    expect(outputs["petstore/axum_server/router.rs"]).toContain("pub fn mock_router()");
    expect(outputs["petstore/axum_server/router.rs"]).toContain("WebSocketUpgrade");
    expect(outputs["petstore/axum_server/mocks.rs"]).toContain("pub struct MockPetsService");
  });
});
