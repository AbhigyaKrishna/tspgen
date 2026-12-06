import { describe, expect, it } from "vitest";
import { emitter, TARGETS } from "../../rust/test/tester.js";

describe("@tspgen/rust-actix-server", () => {
  it("generates Actix Web ServiceConfig, async services, dispatcher, mocks, and warns on WebSockets", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      module: "petstore::models",
      targets: [
        {
          [TARGETS.actix]: {
            module: "petstore::actix_server",
            features: { mocks: true },
          },
        },
      ],
    }).compileAndDiagnose(`
      @service
      namespace PetStore {
        model Pet { id: int64; name: string; }
        @route("/pets")
        interface Pets {
          @get list(): Pet[];
          @route("/{id}") @get read(@path id: int64): Pet;
        }
        @TspGen.meta("rust", #{ webSocket: true })
        @route("/ws/{room}")
        interface Chat {
          @get connect(@path room: string): { @statusCode _: 101 };
        }
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(diagnostics.some((d) => d.code === "@tspgen/rust/unsupported-server-route")).toBe(true);
    expect(outputs["petstore/actix_server/mod.rs"]).toContain("pub use super::models as models;");
    expect(outputs["petstore/actix_server/services.rs"]).toContain("pub trait PetsService");
    expect(outputs["petstore/actix_server/app.rs"]).toContain("pub fn configure(");
    expect(outputs["petstore/actix_server/app.rs"]).toContain("pub fn configure_mock(");
    expect(outputs["petstore/actix_server/dispatcher.rs"]).toContain("pub struct ApiDispatcher");
    expect(outputs["petstore/actix_server/mocks.rs"]).toContain("pub struct MockPetsService");
  });
});
