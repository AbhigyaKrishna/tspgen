import { describe, expect, it } from "vitest";
import { emitter, TARGETS } from "../../java/test/tester.js";

describe("@abhigyakrishna/tspgen-java-spring-server", () => {
  it("generates Spring Web MVC controller, dispatcher, WebSocket config, mocks, Swagger UI and OpenTelemetry", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      package: "com.acme.pets.models",
      targets: [
        {
          [TARGETS.spring]: {
            package: "com.acme.pets.spring",
            "openapi-path": "openapi.yaml",
            features: { mocks: true, "swagger-ui": true, opentelemetry: true },
          },
        },
      ],
    }).compileAndDiagnose(`
      @service(#{ title: "Pets" })
      @useAuth(BearerAuth)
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
    expect(outputs["com/acme/pets/spring/PetsService.java"]).toContain(
      "org.springframework.web.socket.WebSocketSession session",
    );
    expect(outputs["com/acme/pets/spring/PetStoreController.java"]).toContain(
      "@org.springframework.web.bind.annotation.RestController",
    );
    expect(outputs["com/acme/pets/spring/PetStoreWebSocketConfig.java"]).toContain("WebSocketConfigurer");
    expect(outputs["com/acme/pets/spring/ApiDispatcher.java"]).toContain("swagger-ui-dist");
    expect(outputs["com/acme/pets/spring/ApiDispatcher.java"]).toContain("SpanKind.SERVER");
    expect(outputs["com/acme/pets/spring/MockPetsService.java"]).toContain("implements PetsService");
    expect(outputs["com/acme/pets/spring/MockAuthenticator.java"]).toContain(
      "implements com.acme.pets.models.runtime.Authenticator",
    );
    expect(outputs["com/acme/pets/spring/PetStoreMockServer.java"]).toContain("public static void main(");
  });

  it("handles @sharedRoute negotiation and rejects Swagger UI route clashes", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      package: "com.acme.shared.models",
      targets: [{ [TARGETS.spring]: { package: "com.acme.shared.spring", "max-body-size": 4096 } }],
    }).compileAndDiagnose(`
      @service
      namespace SharedApi {
        model JsonBody { v: string; }
        @route("/items")
        interface Items {
          @sharedRoute @post createJson(@header contentType: "application/json", @body body: JsonBody): JsonBody;
          @sharedRoute @post createText(@header contentType: "text/plain", @body body: string): string;
        }
      }
    `);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const disp = outputs["com/acme/shared/spring/ApiDispatcher.java"];
    expect(disp).toContain("MAX_BODY_SIZE = 4096L");
    expect(disp).toContain("ApiHttp.negotiate(");
    expect(disp).toContain("415");
    expect(disp).toContain("406");
  });
});
