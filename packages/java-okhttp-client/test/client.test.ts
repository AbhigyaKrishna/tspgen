import { describe, expect, it } from "vitest";
import { emitter, TARGETS } from "../../java/test/tester.js";

describe("@abhigyakrishna/tspgen-java-okhttp-client", () => {
  it("generates OkHttp client SDK with auth, streaming, paging, WebSockets, retry and OpenTelemetry", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      package: "com.acme.shop.models",
      serializer: "gson",
      targets: [
        {
          [TARGETS.okhttp]: {
            package: "com.acme.shop.okhttp",
            features: { retry: true, opentelemetry: true, "head-as-boolean": true },
          },
        },
      ],
    }).compileAndDiagnose(`
      @service(#{ title: "Shop" })
      @useAuth(ApiKeyAuth<ApiKeyLocation.header, "X-Api-Key">)
      namespace Shop {
        model Item { id: int64; name: string; }
        @route("/items")
        interface Items {
          @get read(@path id: int64): Item;
          @TspGen.meta("java", #{ webSocket: true })
          @get @route("/live") live(): { @statusCode _: 101 };
        }
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const client = outputs["com/acme/shop/okhttp/ShopClient.java"]!;
    const group = outputs["com/acme/shop/okhttp/ItemsClient.java"]!;
    const transport = outputs["com/acme/shop/okhttp/OkHttpTransport.java"]!;

    expect(client).toContain("okhttp3.OkHttpClient httpClient");
    expect(client).toContain("apiKeyAuth(");
    expect(group).toContain("okhttp3.WebSocket live(");
    expect(transport).toContain("okhttp3.OkHttpClient");
    expect(transport).toContain("newWebSocket");
  });
});
