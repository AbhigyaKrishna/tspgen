import { describe, expect, it } from "vitest";
import { emitter, TARGETS } from "../../java/test/tester.js";

describe("@abhigyakrishna/tspgen-java-jaxrs-server", () => {
  it("generates JAX-RS Resource, Application, ApiDispatcher, mocks, Swagger UI and warns on WebSockets", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      package: "com.acme.pets.models",
      targets: [
        {
          [TARGETS.jaxrs]: {
            package: "com.acme.pets.jaxrs",
            "openapi-path": "openapi.yaml",
            features: { mocks: true, "swagger-ui": true, opentelemetry: true },
          },
        },
      ],
    }).compileAndDiagnose(`
      @service(#{ title: "Pets" })
      namespace PetStore {
        model Pet { id: int64; name: string; }
        @route("/pets")
        interface Pets {
          @get @route("/{id}") read(@path id: int64): Pet;
          @TspGen.meta("java", #{ webSocket: true })
          @get @route("/ws") events(): { @statusCode _: 101 };
        }
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(diagnostics.some((d) => d.code === "@abhigyakrishna/tspgen-java/unsupported-server-route")).toBe(true);
    expect(outputs["com/acme/pets/jaxrs/PetStoreResource.java"]).toContain('@jakarta.ws.rs.Path("/")');
    expect(outputs["com/acme/pets/jaxrs/PetStoreApplication.java"]).toContain("extends jakarta.ws.rs.core.Application");
    expect(outputs["com/acme/pets/jaxrs/ApiDispatcher.java"]).toContain("swagger-ui-dist");
    expect(outputs["com/acme/pets/jaxrs/MockPetsService.java"]).toContain("implements PetsService");
    expect(outputs["com/acme/pets/jaxrs/PetStoreMockServer.java"]).toContain("public static void main(");
  });

  it("dispatches shared routes and warns on ambiguous overlapping routes", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      package: "com.acme.amb.models",
      targets: [{ [TARGETS.jaxrs]: { package: "com.acme.amb.jaxrs" } }],
    }).compileAndDiagnose(`
      @service
      namespace AmbApi {
        @route("/dup")
        interface Dup {
          @sharedRoute @get a(): string;
          @sharedRoute @get b(): string;
        }
      }
    `);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(diagnostics.some((d) => d.code === "@abhigyakrishna/tspgen-java/unsupported-server-route")).toBe(true);
    expect(outputs["com/acme/amb/jaxrs/AmbApiResource.java"]).toBeDefined();
  });
});
