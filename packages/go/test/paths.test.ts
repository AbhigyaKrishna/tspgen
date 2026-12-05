import { resolve } from "node:path";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { runGo } from "./helpers.js";

const Tester = createTester(resolve(import.meta.dirname, ".."), {
  libraries: ["@typespec/http", "@abhigyakrishna/tspgen-core", "@abhigyakrishna/tspgen-go"],
})
  .importLibraries()
  .using("Http");
const client = resolve(import.meta.dirname, "../../go-nethttp-client/dist/index.js");
const server = resolve(import.meta.dirname, "../../go-nethttp-server/dist/index.js");
const gin = resolve(import.meta.dirname, "../../go-gin-server/dist/index.js");

const spec = `
  @service namespace S;
  @route("/items") interface Items {
    @get @route("/opt/{id}") simple(@path id?: string): void;
    @get @route("/seg{/id}/x") segment(@path id?: string): void;
    @get @route("/files/{+path}") reserved(@path path: string): void;
    @get @route("/m{;color}") matrix(@path color?: string): void;
    @get @route("/pair/{x}{y}") adjacent(@path x: string, @path y: string): void;
    @get @route("/both/{a}{/b}") both(@path a: string, @path b?: int32): void;
    @get @route("/plain/{a}") plain(@path a: string): void;
  }
`;

const test = `package client_test

import (
  "context"
  "net/http"
  "net/http/httptest"
  "reflect"
  "testing"

  "example.com/paths/client"
)

func TestPaths(t *testing.T) {
  var seen []string
  server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
    seen = append(seen, r.URL.EscapedPath())
    w.WriteHeader(http.StatusNoContent)
  }))
  defer server.Close()
  api := client.NewClient(server.URL)
  ctx := context.Background()
  id, color, b := "a b", "red", int32(2)
  calls := []error{
    api.ItemsSimple(ctx, client.ItemsSimpleRequest{PathId: &id}),
    api.ItemsSimple(ctx, client.ItemsSimpleRequest{}),
    api.ItemsSegment(ctx, client.ItemsSegmentRequest{PathId: &id}),
    api.ItemsSegment(ctx, client.ItemsSegmentRequest{}),
    api.ItemsReserved(ctx, client.ItemsReservedRequest{PathPath: "dir/file name.txt"}),
    api.ItemsMatrix(ctx, client.ItemsMatrixRequest{PathColor: &color}),
    api.ItemsMatrix(ctx, client.ItemsMatrixRequest{}),
    api.ItemsBoth(ctx, client.ItemsBothRequest{PathA: "x", PathB: &b}),
    api.ItemsBoth(ctx, client.ItemsBothRequest{PathA: "x"}),
    api.ItemsPlain(ctx, client.ItemsPlainRequest{PathA: "p/q"}),
  }
  for i, err := range calls {
    if err != nil { t.Fatalf("call %d: %v", i, err) }
  }
  want := []string{
    "/items/opt/a%20b", "/items/opt/", "/items/seg/a%20b/x", "/items/seg/x", "/items/files/dir/file%20name.txt",
    "/items/m;color=red", "/items/m", "/items/both/x/2", "/items/both/x", "/items/plain/p%2Fq",
  }
  if !reflect.DeepEqual(seen, want) { t.Fatalf("paths:\\n got %q\\nwant %q", seen, want) }
}
`;

describe("Go URI-template paths", () => {
  it("expands optional, segment, reserved and matrix path parameters in the client", async () => {
    const { outputs } = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/paths/models",
      targets: [{ [client]: { module: "example.com/paths/client" } }],
    }).compile(spec);
    runGo(outputs, { "client/paths_test.go": test });
  });

  it.each([
    ["net/http", server],
    ["gin", gin],
  ])("rejects routes the %s server cannot match", async (_name, target) => {
    const [, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/paths/models",
      targets: [{ [target]: { module: "example.com/paths/server" } }],
    }).compileAndDiagnose(spec);
    const messages = diagnostics
      .filter((d) => d.code === "@abhigyakrishna/tspgen-go/unsupported-operation")
      .map((d) => d.message);
    expect(messages.some((m) => m.includes("Items.adjacent") && m.includes("adjacent"))).toBe(true);
    for (const op of ["simple", "segment", "reserved", "matrix", "both", "plain"]) {
      expect(messages.some((m) => m.includes(`Items.${op}`))).toBe(false);
    }
  });

  it.each([
    ["net/http", server],
    ["gin", gin],
  ])(
    "routes optional and reserved path parameters on the %s server",
    async (name, target) => {
      const { outputs } = await Tester.emit("@abhigyakrishna/tspgen-go", {
        module: "example.com/paths/models",
        "go-version": "1.25",
        targets: [
          { [client]: { module: "example.com/paths/client" } },
          { [target]: { module: "example.com/paths/server" } },
        ],
      }).compile(spec.replaceAll(/.*(matrix|adjacent).*\n/g, ""));
      const serverTest = `package server_test

import (
  "context"
  "fmt"
  "net/http/httptest"
  "reflect"
  "testing"

  "example.com/paths/client"
  "example.com/paths/server"
)

type service struct{ seen *[]string }

func show(value any) string {
  if v := reflect.ValueOf(value); v.Kind() == reflect.Pointer {
    if v.IsNil() { return "-" }
    return fmt.Sprint(v.Elem().Interface())
  }
  return fmt.Sprint(value)
}

func (s service) ItemsSimple(_ context.Context, r server.ItemsSimpleRequest) error { *s.seen = append(*s.seen, "simple:"+show(r.PathId)); return nil }
func (s service) ItemsSegment(_ context.Context, r server.ItemsSegmentRequest) error { *s.seen = append(*s.seen, "segment:"+show(r.PathId)); return nil }
func (s service) ItemsReserved(_ context.Context, r server.ItemsReservedRequest) error { *s.seen = append(*s.seen, "reserved:"+r.PathPath); return nil }
func (s service) ItemsBoth(_ context.Context, r server.ItemsBothRequest) error { *s.seen = append(*s.seen, "both:"+r.PathA+"/"+show(r.PathB)); return nil }
func (s service) ItemsPlain(_ context.Context, r server.ItemsPlainRequest) error { *s.seen = append(*s.seen, "plain:"+r.PathA); return nil }

func TestRoutes(t *testing.T) {
  var seen []string
  httpServer := httptest.NewServer(server.NewHandler(service{&seen}))
  defer httpServer.Close()
  api := client.NewClient(httpServer.URL)
  ctx := context.Background()
  id, b := "a b", int32(2)
  calls := []error{
    api.ItemsSimple(ctx, client.ItemsSimpleRequest{PathId: &id}),
    api.ItemsSimple(ctx, client.ItemsSimpleRequest{}),
    api.ItemsSegment(ctx, client.ItemsSegmentRequest{PathId: &id}),
    api.ItemsSegment(ctx, client.ItemsSegmentRequest{}),
    api.ItemsReserved(ctx, client.ItemsReservedRequest{PathPath: "dir/file name.txt"}),
    api.ItemsBoth(ctx, client.ItemsBothRequest{PathA: "x", PathB: &b}),
    api.ItemsBoth(ctx, client.ItemsBothRequest{PathA: "x"}),
    api.ItemsPlain(ctx, client.ItemsPlainRequest{PathA: "p/q"}),
  }
  for i, err := range calls {
    if err != nil { t.Fatalf("call %d: %v", i, err) }
  }
  want := []string{"simple:a b", "simple:-", "segment:a b", "segment:-", "reserved:dir/file name.txt", "both:x/2", "both:x/-", "plain:p/q"}
  if !reflect.DeepEqual(seen, want) { t.Fatalf("${name} routes:\\n got %q\\nwant %q", seen, want) }
}
`;
      runGo(outputs, { "server/routes_test.go": serverTest });
    },
    180000,
  );
});
