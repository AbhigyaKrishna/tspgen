import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { runGo } from "./helpers.js";

const Tester = createTester(resolve(import.meta.dirname, ".."), {
  libraries: [
    "@typespec/http",
    "@typespec/streams",
    "@typespec/events",
    "@typespec/sse",
    "@typespec/versioning",
    "@abhigyakrishna/tspgen-core",
    "@abhigyakrishna/tspgen-go",
  ],
})
  .importLibraries()
  .using("Http");

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const target = (name: string) => resolve(import.meta.dirname, `../../${name}/dist/index.js`);
const service = (module: string, name: string) =>
  fixture("http-features-service_test.go").replaceAll("__SERVER_MODULE__", module).replaceAll("__NAME__", name);

describe("Go HTTP features", () => {
  it("round-trips parameters, responses, bodies, streams, paging and auth through net/http and Gin", async () => {
    const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/shop/models",
      "go-version": "1.25",
      "models-output-dir": "{emitter-output-dir}/shared",
      features: { "raw-streams": true },
      targets: [
        {
          [target("go-nethttp-client")]: {
            module: "example.com/shop/client",
            errors: "typed",
            "output-dir": "{emitter-output-dir}/http",
          },
        },
        {
          [target("go-nethttp-server")]: {
            module: "example.com/shop/server",
            errors: "typed",
            "output-dir": "{emitter-output-dir}/http",
          },
        },
        {
          [target("go-gin-server")]: {
            module: "example.com/shop/gin",
            errors: "typed",
            "output-dir": "{emitter-output-dir}/gin",
          },
        },
      ],
    }).compileAndDiagnose(fixture("http-features.tsp"));
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(outputs["http/client/client.go"]).toContain("func (c *Client) ShopListByLinkItems(");
    expect(outputs["http/server/server.go"]).toContain("func WithBearerAuth(");
    runGo(outputs, {
      "http/client/exercise_test.go": fixture("http-features-exercise_test.go"),
      "http/client/nethttp_test.go": service("example.com/shop/server", "Nethttp"),
      "http/client/gin_test.go": service("example.com/shop/gin", "Gin"),
    });
  }, 240000);

  it.each([
    ["net/http", "go-nethttp-server"],
    ["Gin", "go-gin-server"],
  ])(
    "sends and validates the API version with the %s server",
    async (_name, server) => {
      const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
        module: "example.com/v/models",
        "go-version": "1.25",
        "models-output-dir": "{emitter-output-dir}/shared",
        targets: [
          {
            [target("go-nethttp-client")]: {
              module: "example.com/v/client",
              "output-dir": "{emitter-output-dir}/http",
              "api-version": { in: "header", name: "X-Api-Version" },
            },
          },
          {
            [target(server)]: {
              module: "example.com/v/server",
              "output-dir": "{emitter-output-dir}/http",
              "api-version": { in: "header", name: "X-Api-Version" },
            },
          },
        ],
      }).compileAndDiagnose(`
      @TypeSpec.Versioning.versioned(Versions)
      @service namespace V;
      enum Versions { v1: "2024-01-01", v2: "2025-06-01" }
      @route("/ping") op ping(): { version: string };
    `);
      expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      runGo(outputs, {
        "http/client/version_test.go": `package client_test

import (
  "context"
  "errors"
  "net/http"
  "net/http/httptest"
  "testing"

  "example.com/v/client"
  "example.com/v/models"
  "example.com/v/server"
)

type service struct{}

func (service) VPing(ctx context.Context, _ server.VPingRequest) (*models.PingResponse, error) {
  return &models.PingResponse{Version: "ok"}, nil
}

func TestVersion(t *testing.T) {
  strict := httptest.NewServer(server.NewHandler(service{}))
  defer strict.Close()
  lenient := httptest.NewServer(server.NewHandler(service{}, server.WithoutAPIVersionValidation()))
  defer lenient.Close()
  if _, err := client.NewClient(strict.URL).VPing(context.Background(), client.VPingRequest{}); err != nil {
    t.Fatalf("generated version: %v", err)
  }
  none, old := "", "2024-01-01"
  for _, version := range []*string{&none, &old} {
    api := client.NewClient(strict.URL)
    api.APIVersion = version
    var httpErr *client.HTTPError
    if _, err := api.VPing(context.Background(), client.VPingRequest{}); !errors.As(err, &httpErr) || httpErr.StatusCode != http.StatusBadRequest {
      t.Fatalf("version %q: %v", *version, err)
    }
    api.BaseURL = lenient.URL
    if _, err := api.VPing(context.Background(), client.VPingRequest{}); err != nil {
      t.Fatalf("lenient %q: %v", *version, err)
    }
  }
  request, _ := http.NewRequest(http.MethodGet, strict.URL+"/ping", nil)
  request.Header.Set("X-Api-Version", "2025-06-01")
  response, err := http.DefaultClient.Do(request)
  if err != nil || response.StatusCode != http.StatusOK {
    t.Fatalf("raw request: %v %v", response, err)
  }
}
`,
      });
    },
    240000,
  );

  it.each([
    ["net/http", "go-nethttp-server"],
    ["Gin", "go-gin-server"],
  ])(
    "opens authenticated WebSockets with the %s server",
    async (_name, server) => {
      const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
        module: "example.com/ws/models",
        "models-output-dir": "{emitter-output-dir}/shared",
        targets: [
          {
            [target("go-nethttp-client")]: {
              module: "example.com/ws/client",
              "output-dir": "{emitter-output-dir}/http",
            },
          },
          { [target(server)]: { module: "example.com/ws/server", "output-dir": "{emitter-output-dir}/http" } },
        ],
      }).compileAndDiagnose(`
      @service namespace Chat;
      @TspGen.meta("go", #{ webSocket: true })
      @route("/ws") interface Sockets {
        @useAuth(BearerAuth) @get @route("/rooms/{room}") connect(@path room: string, @query n?: int32): { @statusCode status: 101 };
      }
    `);
      expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      expect(outputs["http/client/go.mod"]).toContain("github.com/coder/websocket v1.8.15");
      expect(outputs["http/client/go.mod"]).toMatch(/^go 1\.2[3-9]/m);
      runGo(outputs, {
        "http/client/ws_test.go": `package client_test

import (
  "context"
  "errors"
  "fmt"
  "net/http"
  "net/http/httptest"
  "strings"
  "testing"

  "github.com/coder/websocket"
  "example.com/ws/client"
  "example.com/ws/server"
)

type service struct{}

func (service) SocketsConnect(ctx context.Context, request server.SocketsConnectRequest, conn *websocket.Conn) error {
  _, data, err := conn.Read(ctx)
  if err != nil {
    return err
  }
  n := int32(0)
  if request.QueryN != nil {
    n = *request.QueryN
  }
  return conn.Write(ctx, websocket.MessageText, []byte(fmt.Sprintf("%s:%d:%s", request.PathRoom, n, data)))
}

func TestWebSocket(t *testing.T) {
  httpServer := httptest.NewServer(server.NewHandler(service{}, server.WithBearerAuth(func(r *http.Request, token string) (context.Context, error) {
    if token != "good" {
      return nil, errors.New("bad token")
    }
    return r.Context(), nil
  })))
  defer httpServer.Close()
  ctx := context.Background()
  api := client.NewClient(httpServer.URL)
  if _, err := api.SocketsConnect(ctx, client.SocketsConnectRequest{PathRoom: "lobby"}); err == nil || !strings.Contains(err.Error(), "no credentials") {
    t.Fatalf("missing credentials: %v", err)
  }
  api.BearerAuth = client.StaticToken("bad")
  var httpErr *client.HTTPError
  if _, err := api.SocketsConnect(ctx, client.SocketsConnectRequest{PathRoom: "lobby"}); !errors.As(err, &httpErr) || httpErr.StatusCode != http.StatusUnauthorized {
    t.Fatalf("bad token: %v", err)
  }
  api.BearerAuth = client.StaticToken("good")
  n := int32(4)
  conn, err := api.SocketsConnect(ctx, client.SocketsConnectRequest{PathRoom: "a b", QueryN: &n})
  if err != nil {
    t.Fatal(err)
  }
  defer conn.CloseNow()
  if err := conn.Write(ctx, websocket.MessageText, []byte("hi")); err != nil {
    t.Fatal(err)
  }
  _, reply, err := conn.Read(ctx)
  if err != nil || string(reply) != "a b:4:hi" {
    t.Fatalf("reply %q %v", reply, err)
  }
}
`,
      });
    },
    240000,
  );
});
