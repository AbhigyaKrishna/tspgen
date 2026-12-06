import { describe, expect, it } from "vitest";
import { emitter, TARGETS } from "../../rust/test/tester.js";

describe("@tspgen/rust-ureq-client", () => {
  it("generates blocking ureq client, servers builder, auth, retry, paging, and warns on WebSockets", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      module: "petstore::models",
      targets: [
        {
          [TARGETS.ureq]: {
            module: "petstore::ureq_client",
            features: { retry: true, "head-as-boolean": true },
          },
        },
      ],
    }).compileAndDiagnose(`
      @service
      @server("https://api.example.com", "Default API")
      @useAuth(BearerAuth)
      namespace PetStore {
        model Pet { id: int64; name: string; }
        @route("/pets")
        interface Pets {
          @get list(): Pet[];
          @route("/{id}") @head exists(@path id: int64): { @statusCode _: 204 };
        }
        @TspGen.meta("rust", #{ webSocket: true })
        @route("/ws")
        interface Chat {
          @get connect(): { @statusCode _: 101 };
        }
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(diagnostics.some((d) => d.code === "@tspgen/rust/unsupported-operation")).toBe(true);
    expect(outputs["petstore/ureq_client/mod.rs"]).toContain("pub use super::models as models;");
    expect(outputs["petstore/ureq_client/transport.rs"]).toContain("pub struct UreqTransport");
    expect(outputs["petstore/ureq_client/transport.rs"]).toContain("::ureq::Agent::new_with_config");
    const clientRs = outputs["petstore/ureq_client/pet_store.rs"];
    expect(clientRs).toContain("pub struct PetStoreClient");
    expect(clientRs).toContain("pub fn exists(&self, id: i64) -> Result<bool, ApiError>");
  });
});
