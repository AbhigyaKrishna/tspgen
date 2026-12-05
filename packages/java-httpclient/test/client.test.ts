import { describe, expect, it } from "vitest";
import { emitter, TARGETS } from "../../java/test/tester.js";

describe("@abhigyakrishna/tspgen-java-httpclient", () => {
  it("generates JDK HttpClient SDK with server URLs, paging, retry, request-helpers, head-as-boolean, WebSockets and OpenTelemetry", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      package: "com.acme.pets.models",
      "java-version": "21",
      targets: [
        {
          [TARGETS.httpclient]: {
            package: "com.acme.pets.client",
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
      @service(#{ title: "Pets" })
      @server("https://{region}.example.com", "Main", { region: "us" | "eu" = "us" })
      @useAuth(BearerAuth)
      namespace PetStore {
        model Pet { id: int64; name: string; }
        model PetPage { @pageItems items: Pet[]; @nextLink next?: string; @prevLink prev?: string; }
        @route("/pets")
        interface Pets {
          @list @get list(): PetPage;
          @head @route("/{id}") exists(@path id: int64): { @statusCode _: 200 } | { @statusCode _: 404 };
          @put @route("/{id}") save(@path id: int64, @header("If-Match") ifMatch?: string, @body pet: Pet): Pet;
          @TspGen.meta("java", #{ webSocket: true })
          @get @route("/ws") watch(): { @statusCode _: 101 };
        }
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const client = outputs["com/acme/pets/client/PetStoreClient.java"]!;
    const group = outputs["com/acme/pets/client/PetsClient.java"]!;
    const transport = outputs["com/acme/pets/client/JdkHttpTransport.java"]!;
    const servers = outputs["com/acme/pets/client/PetStoreServers.java"]!;
    const base = outputs["com/acme/pets/client/ClientBase.java"]!;

    expect(client).toContain("public Builder bearerAuth(");
    expect(client).toContain("public Builder retryPolicy(");
    expect(client).toContain("public Builder openTelemetry(");
    expect(servers).toContain("public static java.lang.String defaultUrl()");
    expect(group).toContain("public boolean exists(");
    expect(group).toContain("listPages(");
    expect(group).toContain("listItems(");
    expect(group).toContain("listPrevPage(");
    expect(group).toContain("RequestConditions conditions");
    expect(group).toContain("CompletableFuture<java.net.http.WebSocket> watch(");
    expect(transport).toContain("newVirtualThreadPerTaskExecutor()");
    expect(base).toContain("io.opentelemetry.api.OpenTelemetry");
  });
});
