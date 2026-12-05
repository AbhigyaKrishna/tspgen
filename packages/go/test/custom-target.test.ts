import { join, resolve } from "node:path";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { runGo } from "./helpers.js";

const Tester = createTester(resolve(import.meta.dirname, ".."), {
  libraries: ["@typespec/http", "@abhigyakrishna/tspgen-core", "@abhigyakrishna/tspgen-go"],
})
  .importLibraries()
  .using("Http");

const custom = join(import.meta.dirname, "fixtures/custom-target/index.js");
const client = resolve(import.meta.dirname, "../../go-nethttp-client/dist/index.js");

describe("Go server kit", () => {
  it("renders a third-party server target from a transport and two templates", async () => {
    const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/kit/models",
      "models-output-dir": "{emitter-output-dir}/shared",
      targets: [
        { [client]: { module: "example.com/kit/client", "output-dir": "{emitter-output-dir}/http" } },
        { [custom]: { module: "example.com/kit/server", "output-dir": "{emitter-output-dir}/http" } },
      ],
    }).compileAndDiagnose(`
      @service namespace Kit;
      model Pet { id: int64; name: string; }
      @route("/pets") interface Pets {
        @get read(@path id: int64, @query verbose?: boolean): Pet;
        @useAuth(BearerAuth) @post create(@body pet: Pet): { @statusCode _: 201; @header location: string; @body pet: Pet };
      }
    `);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(outputs["http/server/server.go"]).toContain(
      "func RegisterRoutes(router Router, service Service, opts ...Option)",
    );
    runGo(outputs, {
      "http/client/kit_test.go": `package client_test

import (
  "context"
  "errors"
  "fmt"
  "net/http"
  "net/http/httptest"
  "testing"

  "example.com/kit/client"
  "example.com/kit/models"
  "example.com/kit/server"
)

type service struct{}

func (service) PetsRead(_ context.Context, r server.PetsReadRequest) (*models.Pet, error) {
  return &models.Pet{Id: r.PathId, Name: "Milo"}, nil
}

func (service) PetsCreate(_ context.Context, r server.PetsCreateRequest) (*server.PetsCreateResponse, error) {
  return &server.PetsCreateResponse{HeaderLocation: fmt.Sprintf("/pets/%d", r.Body.Id), Body: r.Body}, nil
}

func TestKit(t *testing.T) {
  handler := server.NewHandler(service{}, server.WithBearerAuth(func(r *http.Request, token string) (context.Context, error) {
    if token != "ok" {
      return nil, errors.New("bad token")
    }
    return r.Context(), nil
  }))
  httpServer := httptest.NewServer(handler)
  defer httpServer.Close()
  api := client.NewClient(httpServer.URL)
  pet, err := api.PetsRead(context.Background(), client.PetsReadRequest{PathId: 4})
  if err != nil || pet.Id != 4 {
    t.Fatalf("read: %+v %v", pet, err)
  }
  api.BearerAuth = client.StaticToken("ok")
  created, err := api.PetsCreate(context.Background(), client.PetsCreateRequest{Body: &models.Pet{Id: 5, Name: "Rex"}})
  if err != nil || created.StatusCode != 201 || created.HeaderLocation != "/pets/5" {
    t.Fatalf("create: %+v %v", created, err)
  }
}
`,
    });
  }, 180000);
});
