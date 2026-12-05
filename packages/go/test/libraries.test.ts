import { resolve } from "node:path";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { runGo } from "./helpers.js";

const Tester = createTester(resolve(import.meta.dirname, ".."), {
  libraries: ["@typespec/http", "@abhigyakrishna/tspgen-core", "@abhigyakrishna/tspgen-go"],
})
  .importLibraries()
  .using("Http");

const target = (name: string) => resolve(import.meta.dirname, `../../${name}/dist/index.js`);

const spec = `
  @service namespace Lib;
  @format("uuid") scalar uuid extends string;
  model Order {
    id: uuid;
    total: decimal;
    @encode(string) fee: decimal;
    prices: decimal[];
    day: plainDate;
    at?: plainTime;
  }
  @route("/orders") interface Orders {
    @get read(@path id: uuid, @query day: plainDate, @query min?: decimal): Order;
    @post create(@body order: Order): Order;
  }
`;

const libraries = { decimal: "shopspring", uuid: "google", "plain-date": "civil" };

/** The OpenTelemetry SDK the test (not the generated code) records spans with. */
const otelSdk = `
require (
\tgo.opentelemetry.io/otel v1.47.0
\tgo.opentelemetry.io/otel/sdk v1.47.0
\tgo.opentelemetry.io/otel/trace v1.47.0
)
`;

const modelsTest = `package models_test

import (
  "encoding/json"
  "strings"
  "testing"

  "example.com/lib/models"
  "github.com/golang-sql/civil"
  "github.com/google/uuid"
  "github.com/shopspring/decimal"
)

func TestLibraryTypes(t *testing.T) {
  order := models.Order{
    Id: uuid.MustParse("6f1c1c2e-8c3b-4a52-9d5e-2b1f8f0f5a10"),
    Total: decimal.RequireFromString("12.50"),
    Fee: models.StringDecimal{Decimal: decimal.RequireFromString("0.10")},
    Prices: []decimal.Decimal{decimal.RequireFromString("1.1"), decimal.RequireFromString("100000000000000000000.000001")},
    Day: civil.Date{Year: 2026, Month: 12, Day: 1},
  }
  payload, err := models.EncodeJSON(&order, false, true)
  if err != nil {
    t.Fatal(err)
  }
  text := string(payload)
  for _, want := range []string{\`"id":"6f1c1c2e-8c3b-4a52-9d5e-2b1f8f0f5a10"\`, \`"total":12.5\`, \`"fee":"0.1"\`, \`"prices":[1.1,100000000000000000000.000001]\`, \`"day":"2026-12-01"\`} {
    if !strings.Contains(text, want) {
      t.Errorf("missing %s in %s", want, text)
    }
  }
  var decoded models.Order
  if err := models.DecodeJSON(payload, &decoded, false, true, true, "_"); err != nil {
    t.Fatal(err)
  }
  if decoded.Id != order.Id || !decoded.Total.Equal(order.Total) || !decoded.Fee.Equal(order.Fee.Decimal) || decoded.Day != order.Day || !decoded.Prices[1].Equal(order.Prices[1]) {
    t.Fatalf("round trip: %+v", decoded)
  }
  bad := strings.Replace(text, "6f1c1c2e", "nothex!!", 1)
  if err := models.DecodeJSON([]byte(bad), &decoded, false, true, true, "_"); err == nil {
    t.Fatal("an invalid UUID must not decode")
  }
  if err := json.Unmarshal([]byte(\`{"fee":0.1}\`), &struct{ Fee models.StringDecimal \`json:"fee"\` }{}); err == nil {
    t.Fatal("a string-encoded decimal must be a JSON string")
  }
}
`;

const roundTrip = (server: string) => `package client_test

import (
  "context"
  "testing"

  "example.com/lib/client"
  "example.com/lib/models"
  server "${server}"
  "github.com/golang-sql/civil"
  "github.com/google/uuid"
  "github.com/shopspring/decimal"
  "go.opentelemetry.io/otel"
  "go.opentelemetry.io/otel/propagation"
  sdktrace "go.opentelemetry.io/otel/sdk/trace"
  "go.opentelemetry.io/otel/sdk/trace/tracetest"
  "net/http/httptest"
)

type service struct{}

func (service) OrdersRead(_ context.Context, r server.OrdersReadRequest) (*models.Order, error) {
  total := decimal.Zero
  if r.QueryMin != nil {
    total = *r.QueryMin
  }
  return &models.Order{Id: r.PathId, Total: total, Day: r.QueryDay, Prices: []decimal.Decimal{}}, nil
}

func (service) OrdersCreate(_ context.Context, r server.OrdersCreateRequest) (*models.Order, error) {
  return r.Body, nil
}

func TestLibrariesAndTracing(t *testing.T) {
  recorder := tracetest.NewSpanRecorder()
  otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(recorder)))
  otel.SetTextMapPropagator(propagation.TraceContext{})
  httpServer := httptest.NewServer(server.NewHandler(service{}))
  defer httpServer.Close()
  api := client.NewClient(httpServer.URL)
  id := uuid.New()
  min := decimal.RequireFromString("3.25")
  day := civil.Date{Year: 2026, Month: 1, Day: 31}
  order, err := api.OrdersRead(context.Background(), client.OrdersReadRequest{PathId: id, QueryDay: day, QueryMin: &min})
  if err != nil || order.Id != id || !order.Total.Equal(min) || order.Day != day {
    t.Fatalf("read: %+v %v", order, err)
  }
  sent := &models.Order{Id: id, Total: decimal.RequireFromString("0.3"), Fee: models.StringDecimal{Decimal: decimal.RequireFromString("1")}, Prices: []decimal.Decimal{}, Day: day}
  created, err := api.OrdersCreate(context.Background(), client.OrdersCreateRequest{Body: sent})
  if err != nil || !created.Total.Equal(sent.Total) || !created.Fee.Equal(sent.Fee.Decimal) {
    t.Fatalf("create: %+v %v", created, err)
  }
  var serverSpans, clientSpans int
  traces := map[string]bool{}
  for _, span := range recorder.Ended() {
    traces[span.SpanContext().TraceID().String()] = true
    switch span.SpanKind().String() {
    case "server":
      serverSpans++
      if span.Name() != "GET /orders/{p2}" && span.Name() != "POST /orders" && span.Name() != "GET /orders/:p2" {
        t.Errorf("server span name %q", span.Name())
      }
    case "client":
      clientSpans++
    }
  }
  if serverSpans != 2 || clientSpans != 2 || len(traces) != 2 {
    t.Fatalf("spans: %d server, %d client, %d traces", serverSpans, clientSpans, len(traces))
  }
}
`;

describe("Go optional libraries", () => {
  it("maps uuid, decimal and plain dates to library types with their wire forms", async () => {
    const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/lib/models",
      ...libraries,
    }).compileAndDiagnose(spec);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(outputs["models/go.mod"]).toContain("github.com/shopspring/decimal v1.4.0");
    expect(outputs["models/go.mod"]).toContain("github.com/google/uuid v1.6.0");
    expect(outputs["models/models.go"]).toMatch(/Total\s+decimal\.Decimal/);
    runGo(outputs, { "models/libraries_test.go": modelsTest });
  }, 180000);

  it("leaves go.mod without requirements when the options are off", async () => {
    const { outputs } = await Tester.emit("@abhigyakrishna/tspgen-go", { module: "example.com/lib/models" }).compile(
      spec,
    );
    expect(outputs["models/go.mod"]).not.toContain("require");
    expect(outputs["models/models.go"]).toMatch(/Total\s+json\.Number/);
  });

  it.each([
    ["net/http", "go-nethttp-server"],
    ["Gin", "go-gin-server"],
  ])(
    "traces client and %s server with OpenTelemetry",
    async (_name, server) => {
      const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
        module: "example.com/lib/models",
        ...libraries,
        "models-output-dir": "{emitter-output-dir}/shared",
        targets: [
          {
            [target("go-nethttp-client")]: {
              module: "example.com/lib/client",
              "output-dir": "{emitter-output-dir}/http",
              features: { opentelemetry: true },
            },
          },
          {
            [target(server)]: {
              module: "example.com/lib/server",
              "output-dir": "{emitter-output-dir}/http",
              features: { opentelemetry: true },
            },
          },
        ],
      }).compileAndDiagnose(spec);
      expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      for (const kind of ["client", "server"]) {
        expect(outputs[`http/${kind}/go.mod`]).toContain(
          "go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp v0.72.0",
        );
        expect(outputs[`http/${kind}/go.mod`]).toMatch(/^go 1\.2[6-9]/m);
      }
      runGo(
        { ...outputs, "http/client/go.mod": outputs["http/client/go.mod"] + otelSdk },
        {
          "http/client/tracing_test.go": roundTrip("example.com/lib/server"),
        },
      );
    },
    300000,
  );
});
