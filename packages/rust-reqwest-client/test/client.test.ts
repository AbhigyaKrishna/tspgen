import { describe, expect, it } from "vitest";
import { emitter, TARGETS } from "../../rust/test/tester.js";

describe("@tspgen/rust-reqwest-client", () => {
  it("generates async reqwest client, servers builder, auth, retry, head-as-boolean, paging, and WebSockets", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      module: "petstore::models",
      targets: [
        {
          [TARGETS.reqwest]: {
            module: "petstore::reqwest_client",
            features: {
              retry: true,
              "page-links": true,
              "head-as-boolean": true,
              "request-helpers": true,
              opentelemetry: true,
            },
          },
        },
      ],
    }).compileAndDiagnose(`
      @service
      @server("https://{region}.api.example.com", "Regional API", {
        region: "us" | "eu" = "us",
      })
      @useAuth(BearerAuth | ApiKeyAuth<ApiKeyLocation.header, "X-Api-Key">)
      namespace PetStore {
        model Pet { id: int64; name: string; }
        model PetPage {
          @pageItems items: Pet[];
          @nextLink next?: string;
          @prevLink prev?: string;
        }
        @route("/pets")
        interface Pets {
          @list @get list(): PetPage;
          @route("/{id}") @head exists(@path id: int64): { @statusCode _: 204 };
          @route("/{id}") @patch patch(
            @path id: int64,
            @header contentType: "application/merge-patch+json",
            @body patch: Pet,
          ): Pet;
        }
        @TspGen.meta("rust", #{ webSocket: true })
        @route("/ws/{room}")
        interface Chat {
          @get connect(@path room: string): { @statusCode _: 101 };
        }
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(outputs["petstore/reqwest_client/mod.rs"]).toContain("pub use super::models as models;");
    expect(outputs["petstore/reqwest_client/transport.rs"]).toContain("pub struct ReqwestTransport");
    expect(outputs["petstore/reqwest_client/transport.rs"]).toContain("tokio_tungstenite::connect_async");
    expect(outputs["petstore/reqwest_client/pet_store_servers.rs"]).toContain("pub struct PetStoreServers");
    const clientRs = outputs["petstore/reqwest_client/pet_store.rs"];
    expect(clientRs).toContain("pub struct PetStoreClient");
    expect(clientRs).toContain("pub fn default_builder()");
    expect(clientRs).toContain("pub async fn exists(&self, id: i64) -> Result<bool, ApiError>");
    expect(clientRs).toContain("pub async fn list_pages(");
    expect(clientRs).toContain("pub async fn list_items(");
    expect(clientRs).toContain("pub async fn list_prev_page(");
    expect(clientRs).toContain("pub async fn patch_with_nulls(");
    expect(clientRs).toContain("opentelemetry");
  });
});
