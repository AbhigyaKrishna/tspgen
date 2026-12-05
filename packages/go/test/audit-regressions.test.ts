import { resolve } from "node:path";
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

const client = resolve(import.meta.dirname, "../../go-nethttp-client/dist/index.js");
const server = resolve(import.meta.dirname, "../../go-nethttp-server/dist/index.js");
const gin = resolve(import.meta.dirname, "../../go-gin-server/dist/index.js");

describe("Go ecosystem audit regressions", () => {
  it("supports custom-only auth schemes in HTTP and WebSocket clients and custom+NoAuth on server", async () => {
    const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/customauth/models",
      "models-output-dir": "{emitter-output-dir}/shared",
      targets: [
        { [client]: { module: "example.com/customauth/client", "output-dir": "{emitter-output-dir}/http" } },
        { [server]: { module: "example.com/customauth/server", "output-dir": "{emitter-output-dir}/http" } },
        { [gin]: { module: "example.com/customauth/gin", "output-dir": "{emitter-output-dir}/gin" } },
      ],
    }).compileAndDiagnose(`
      @service namespace S;
      #suppress "@abhigyakrishna/tspgen-core/unsupported-auth-scheme" "custom"
      model SigAuth { type: Http.AuthType.http; scheme: "Signature"; }

      @route("/api") interface Api {
        @useAuth(SigAuth) @get @route("/strict") strict(): { user: string };
        @useAuth(SigAuth | NoAuth) @get @route("/optional") optional(): { user: string };
        @TspGen.meta("go", #{ webSocket: true })
        @useAuth(SigAuth) @get @route("/ws") ws(): { @statusCode _: 101 };
      }
    `);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(outputs["http/client/client.go"]).toContain("func (c *Client) authorize(");
    expect(outputs["http/client/client.go"]).toContain("OnUnauthorized");

    runGo(outputs, {
      "http/client/custom_auth_test.go": `package client_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/coder/websocket"
	"example.com/customauth/client"
	"example.com/customauth/models"
	"example.com/customauth/server"
)

type userKey struct{}
type svc struct{}

func (svc) ApiStrict(ctx context.Context, _ server.ApiStrictRequest) (*models.StrictResponse, error) {
	u, _ := ctx.Value(userKey{}).(string)
	if u == "" { u = "anon" }
	return &models.StrictResponse{User: u}, nil
}
func (svc) ApiOptional(ctx context.Context, _ server.ApiOptionalRequest) (*models.OptionalResponse, error) {
	u, _ := ctx.Value(userKey{}).(string)
	if u == "" { u = "anon" }
	return &models.OptionalResponse{User: u}, nil
}
func (svc) ApiWs(_ context.Context, _ server.ApiWsRequest, _ *websocket.Conn) error { return nil }

func TestCustomOnlyAuthAndOptionalNoAuth(t *testing.T) {
	h := server.NewHandler(svc{}, server.WithSigAuth(func(r *http.Request) (context.Context, error) {
		switch r.Header.Get("X-Sig") {
		case "good":
			return context.WithValue(r.Context(), userKey{}, "signed"), nil
		case "forbidden":
			return nil, &server.HTTPError{StatusCode: 403}
		default:
			return nil, errors.New("missing or bad sig")
		}
	}))
	ts := httptest.NewServer(h)
	defer ts.Close()
	ctx := context.Background()

	// Custom-only auth invokes CustomAuth and OnUnauthorized retry.
	var refreshed atomic.Int32
	c := client.NewClient(ts.URL)
	c.CustomAuth = func(req *http.Request, scheme string) error {
		if refreshed.Load() > 0 {
			req.Header.Set("X-Sig", "good")
		} else {
			req.Header.Set("X-Sig", "stale")
		}
		return nil
	}
	c.OnUnauthorized = func(_ context.Context, _ *http.Response) (bool, error) {
		refreshed.Add(1)
		return true, nil
	}
	res, err := c.ApiStrict(ctx, client.ApiStrictRequest{})
	if err != nil || res.User != "signed" || refreshed.Load() != 1 {
		t.Fatalf("strict custom auth: %+v %v refreshed=%d", res, err, refreshed.Load())
	}

	// Custom + NoAuth allows anonymous request when signature is absent.
	anon := client.NewClient(ts.URL)
	opt, err := anon.ApiOptional(ctx, client.ApiOptionalRequest{})
	if err != nil || opt.User != "anon" {
		t.Fatalf("optional anonymous: %+v %v", opt, err)
	}

	// Custom + NoAuth authenticates when valid signature is sent.
	optSigned, err := c.ApiOptional(ctx, client.ApiOptionalRequest{})
	if err != nil || optSigned.User != "signed" {
		t.Fatalf("optional signed: %+v %v", optSigned, err)
	}

	// Custom + NoAuth still enforces explicit 403 from verifier.
	forb := client.NewClient(ts.URL)
	forb.CustomAuth = func(req *http.Request, _ string) error {
		req.Header.Set("X-Sig", "forbidden")
		return nil
	}
	var httpErr *client.HTTPError
	if _, err := forb.ApiOptional(ctx, client.ApiOptionalRequest{}); !errors.As(err, &httpErr) || httpErr.StatusCode != 403 {
		t.Fatalf("expected 403, got %v", err)
	}
}
`,
    });
  }, 180000);

  it("protects FromLink against cross-origin credential leaks, maps errors, and handles paging edge cases", async () => {
    const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/paging/models",
      targets: [{ [client]: { module: "example.com/paging/client", errors: "typed" } }],
    }).compileAndDiagnose(`
      @service namespace P;
      model Item { id: int32; }
      model LinkPage { @pageItems items: Item[]; @nextLink next?: string; }
      model OffsetPage { @pageItems items: Item[]; }
      @error model Gone { @statusCode _: 410; why: string; }

      @useAuth(BearerAuth)
      @route("/p") interface Paging {
        @list @get @route("/links") byLink(@header("x-custom") custom?: string): LinkPage | Gone;
        @list @get @route("/narrow") byNarrowOffset(@query @offset offset?: int8, @query @pageSize size?: integer): OffsetPage;
      }
    `);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    runGo(outputs, {
      "client/paging_test.go": `package client_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"example.com/paging/client"
	"example.com/paging/models"
)

func TestFromLinkOriginErrorsAndNarrowOffset(t *testing.T) {
	ctx := context.Background()

	// Cross-origin server that verifies no Authorization or Cookie header is leaked.
	var foreignAuth, foreignCookie, foreignCT string
	foreign := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		foreignAuth = r.Header.Get("Authorization")
		foreignCookie = r.Header.Get("Cookie")
		foreignCT = r.Header.Get("Content-Type")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(\`{"items":[{"id":2}]}\`))
	}))
	defer foreign.Close()

	var originAuth string
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		originAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/p/links":
			if r.URL.Query().Get("page") == "gone" {
				w.WriteHeader(410)
				_, _ = w.Write([]byte(\`{"why":"expired"}\`))
				return
			}
			if r.URL.Query().Get("page") == "dup" {
				_, _ = w.Write([]byte(\`{"items":[{"id":1}],"next":"/p/links?page=dup"}\`))
				return
			}
			_, _ = w.Write([]byte(\`{"items":[{"id":1}],"next":"\` + foreign.URL + \`/next"}\`))
		case "/p/narrow":
			// Return 100 items each page so int8 offset overflows on 2nd step (100+100 > 127).
			items := make([]models.Item, 100)
			for i := range items {
				items[i] = models.Item{Id: int32(i)}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"items": items})
		}
	}))
	defer origin.Close()

	c := client.NewClient(origin.URL)
	c.BearerAuth = client.StaticToken("secret-token")

	// Cross-origin nextLink must NOT receive BearerAuth.
	var ids []int32
	c.PagingByLinkItems(ctx, client.PagingByLinkRequest{})(func(item *models.Item, err error) bool {
		if err != nil { t.Fatalf("items err: %v", err) }
		ids = append(ids, item.Id)
		return true
	})
	if len(ids) != 2 || originAuth != "Bearer secret-token" || foreignAuth != "" || foreignCookie != "" || foreignCT != "" {
		t.Fatalf("origin=%q foreignAuth=%q foreignCookie=%q foreignCT=%q ids=%v", originAuth, foreignAuth, foreignCookie, foreignCT, ids)
	}

	// FromLink maps typed errors.
	_, err := c.PagingByLinkFromLink(ctx, "/p/links?page=gone", client.PagingByLinkRequest{})
	var gone *client.PagingByLink410Error
	if !errors.As(err, &gone) || gone.Body.Why != "expired" {
		t.Fatalf("expected typed 410 error, got %v", err)
	}

	// Duplicate nextLink yields zero page alongside error.
	var dupErr error
	var dupPage *models.LinkPage
	c.PagingByLinkPages(ctx, client.PagingByLinkRequest{})(func(page *models.LinkPage, err error) bool {
		if err != nil {
			dupErr = err
			dupPage = page
		}
		return true
	})
	_ = dupErr
	// Trigger duplicate explicitly via direct FromLink + Pages:
	dupOrigin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(\`{"items":[{"id":1}],"next":"/p/links?same=1"}\`))
	}))
	defer dupOrigin.Close()
	cDup := client.NewClient(dupOrigin.URL)
	cDup.BearerAuth = client.StaticToken("tok")
	cDup.PagingByLinkPages(ctx, client.PagingByLinkRequest{})(func(page *models.LinkPage, err error) bool {
		if err != nil {
			dupErr = err
			dupPage = page
		}
		return true
	})
	if dupErr == nil || !strings.Contains(dupErr.Error(), "returned twice") || dupPage != nil {
		t.Fatalf("expected zero page on duplicate link, got page=%v err=%v", dupPage, dupErr)
	}

	// Narrow int8 offset with json.Number pageSize catches overflow cleanly.
	size := json.Number("100")
	var overflowErr error
	c.PagingByNarrowOffsetPages(ctx, client.PagingByNarrowOffsetRequest{QuerySize: &size})(func(page *models.OffsetPage, err error) bool {
		if err != nil {
			overflowErr = err
			if page != nil {
				t.Fatalf("expected nil page on overflow, got %+v", page)
			}
		}
		return true
	})
	if overflowErr == nil || !strings.Contains(overflowErr.Error(), "overflow") {
		t.Fatalf("expected offset overflow error, got %v", overflowErr)
	}
}
`,
    });
  }, 180000);

  it("handles huge decimal exponents, case-variant JSON keys, wire durations, delimited defaults, and union jsonKinds", async () => {
    const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/runtime/models",
      "date-time": "time.Time",
      duration: "time.Duration",
      decimal: "json.Number",
    }).compileAndDiagnose(`
      @service namespace R;
      model Inner { must: string; }
      model Outer { profile?: Inner; }
      model Bounded {
        @minValue(0) @maxValue(100) amount: decimal;
      }
      enum Mixed { a: "a", hundred: 100 }
      model WithMixed { m: Mixed; }
      model DelimitedDefault {
        @encode(ArrayEncoding.commaDelimited) tags?: string[] = #["a", "b"];
      }
      @encode(DateTimeKnownEncoding.unixTimestamp, int64)
      scalar UnixTs extends utcDateTime;
      @encode(DurationKnownEncoding.seconds, float64)
      scalar SecDur extends duration;
      model WireDurations {
        iso: duration;
        sec: SecDur;
        @encode(DurationKnownEncoding.milliseconds, float64) ms: duration;
        ts: UnixTs;
      }
      union TimeOrBool {
        UnixTs,
        boolean,
      }
      union DurOrBool {
        SecDur,
        boolean,
      }
      model Holder {
        t: TimeOrBool;
        d: DurOrBool;
      }
      @get op read(): { outer: Outer; bounded: Bounded; mixed: WithMixed; delim: DelimitedDefault; wire: WireDurations; holder: Holder };
    `);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    runGo(outputs, {
      "models/runtime_audit_test.go": `package models_test

import (
	"math"
	"testing"
	"time"

	"example.com/runtime/models"
)

func TestRuntimeAuditFixes(t *testing.T) {
	// Security 2.3: huge exponent does not hang or OOM.
	start := time.Now()
	var b models.Bounded
	if err := models.DecodeJSON([]byte(\`{"amount":1e99999999}\`), &b, false, true, true); err == nil {
		t.Fatal("expected huge exponent to exceed maxValue")
	}
	var m models.WithMixed
	if err := models.DecodeJSON([]byte(\`{"m":1e99999999}\`), &m, false, true, true); err == nil {
		t.Fatal("expected huge exponent to fail mixed enum")
	}
	if err := models.DecodeJSON([]byte(\`{"m":1e2}\`), &m, false, true, true); err != nil || m.M != models.MixedHundred {
		t.Fatalf("expected 1e2 to match 100, got %+v %v", m, err)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("decimal parsing took too long: %v", elapsed)
	}

	// Security 2.6: case-variant optional JSON key must not bypass nested required checks.
	var outer models.Outer
	if err := models.DecodeJSON([]byte(\`{"Profile":{}}\`), &outer, false, true, true); err == nil {
		t.Fatal("expected case-variant Profile with missing nested required 'must' to fail")
	}
	if err := models.DecodeJSON([]byte(\`{"Profile":{"must":"ok"}}\`), &outer, false, true, true); err != nil || outer.Profile == nil || outer.Profile.Must != "ok" {
		t.Fatalf("expected valid case-variant Profile to pass, got %+v %v", outer, err)
	}

	// Bug 2.8: wire.eta duration codec fixes.
	var ds models.DurationSeconds
	if err := ds.UnmarshalText([]byte("NaN")); err == nil {
		t.Fatal("expected DurationSeconds NaN to fail")
	}
	if err := ds.UnmarshalText([]byte("9223372036.854775808")); err == nil {
		t.Fatal("expected DurationSeconds 2^63 ns to fail")
	}
	var iso models.ISODuration
	if err := iso.UnmarshalText([]byte("-P")); err == nil {
		t.Fatal("expected ISODuration -P to fail")
	}
	minText, err := models.ISODuration(math.MinInt64).MarshalText()
	if err != nil {
		t.Fatalf("ISODuration(MinInt64).MarshalText: %v", err)
	}
	var roundTrip models.ISODuration
	if err := roundTrip.UnmarshalText(minText); err != nil || roundTrip != models.ISODuration(math.MinInt64) {
		t.Fatalf("ISODuration(MinInt64) roundtrip %q: got %v err=%v", minText, roundTrip, err)
	}

	// Bug 2.10: delimited array defaults work in New<Struct>() and DecodeJSON.
	d := models.NewDelimitedDefault()
	if d.Tags == nil || len(*d.Tags) != 2 || (*d.Tags)[0] != "a" || (*d.Tags)[1] != "b" {
		t.Fatalf("NewDelimitedDefault: %+v", d)
	}
	var d2 models.DelimitedDefault
	if err := models.DecodeJSON([]byte(\`{}\`), &d2, false, true, true); err != nil || d2.Tags == nil || len(*d2.Tags) != 2 {
		t.Fatalf("DecodeJSON delimited default: %+v err=%v", d2, err)
	}

	// Bug 2.5: untagged union jsonKind for UnixTime and DurationSeconds.
	var holder models.Holder
	if err := models.DecodeJSON([]byte(\`{"t":1700000000,"d":1.5}\`), &holder, false, true, true); err != nil {
		t.Fatalf("DecodeJSON union wire types: %v", err)
	}
	if holder.T == nil || holder.T.UnixTs == nil || holder.T.UnixTs.Unix() != 1700000000 {
		t.Fatalf("UnixTime union variant: %+v", holder.T)
	}
	if holder.D == nil || holder.D.SecDur == nil || time.Duration(*holder.D.SecDur) != 1500*time.Millisecond {
		t.Fatalf("DurationSeconds union variant: %+v", holder.D)
	}
}
`,
    });
  }, 180000);

  it("compiles grouped net/http server with opentelemetry, fixes Gin OTel status/bytes, ServeMux catch-all conflicts, and shared-status nil branch", async () => {
    // Bug 2.1: grouped net/http server with opentelemetry compiles cleanly.
    const [{ outputs: otelOutputs }, otelDiag] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/otel/models",
      "go-version": "1.25",
      "models-output-dir": "{emitter-output-dir}/shared",
      targets: [
        {
          [server]: {
            module: "example.com/otel/server",
            grouping: "per-interface",
            "output-dir": "{emitter-output-dir}/http",
            features: { opentelemetry: true },
          },
        },
        {
          [gin]: {
            module: "example.com/otel/gin",
            grouping: "per-interface",
            "output-dir": "{emitter-output-dir}/gin",
            features: { opentelemetry: true },
          },
        },
      ],
    }).compileAndDiagnose(`
      @service namespace S;
      model Item { id: string; }
      @route("/items") interface Items {
        @get @route("/{id}") read(@path id: string): Item;
      }
    `);
    expect(otelDiag.filter((d) => d.severity === "error")).toEqual([]);
    const opFile = Object.keys(otelOutputs).find((k) => k.startsWith("http/server/") && k.endsWith("_operations.go"));
    expect(opFile).toBeDefined();
    expect(otelOutputs[opFile!]).toContain("go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp");
    expect(otelOutputs["gin/server/server.go"]).toContain("type otelGinWriter struct");
    runGo(otelOutputs, {
      "gin/server/otel_test.go": `package server_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	server "example.com/otel/gin"
	"example.com/otel/models"
)

type svc struct{}

func (svc) ItemsRead(_ context.Context, r server.ItemsReadRequest) (*models.Item, error) {
	if r.PathId == "missing" {
		return nil, &server.HTTPError{StatusCode: http.StatusNotFound}
	}
	return &models.Item{Id: r.PathId}, nil
}

func TestGinOTelWriter(t *testing.T) {
	h := server.NewHandler(svc{})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/items/42", nil))
	if rec.Code != 200 || rec.Body.Len() == 0 {
		t.Fatalf("expected 200 with body, got %d %q", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/items/missing", nil))
	if rec.Code != 404 {
		t.Fatalf("expected 404, got %d", rec.Code)
	}
}
`,
    });

    // Bug 2.3: ServeMux conflict check catches cross-length catch-all conflict and allows {x} + {+rest}.
    const [, conflictDiag] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/conflict/models",
      targets: [{ [server]: { module: "example.com/conflict/server" } }],
    }).compileAndDiagnose(`
      @service namespace S;
      @get @route("/a/{+rest}") op one(@path rest: string): void;
      @get @route("/{y}/b/c") op two(@path y: string): void;
    `);
    expect(conflictDiag.some((d) => d.code === "@abhigyakrishna/tspgen-go/unsupported-operation")).toBe(true);

    const [{ outputs: nonConflictOutputs }, nonConflictDiag] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/nonconflict/models",
      targets: [{ [server]: { module: "example.com/nonconflict/server" } }],
    }).compileAndDiagnose(`
      @service namespace S;
      @get @route("/a/{x}") op one(@path x: string): void;
      @get @route("/a/{+rest}") op two(@path rest: string): void;
    `);
    expect(nonConflictDiag.filter((d) => d.severity === "error")).toEqual([]);
    runGo(nonConflictOutputs, {
      "server/mux_test.go": `package server_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"example.com/nonconflict/server"
)

type svc struct{}
func (svc) SOne(context.Context, server.SOneRequest) error { return nil }
func (svc) STwo(context.Context, server.STwoRequest) error { return nil }

func TestServeMuxNoPanic(t *testing.T) {
	h := server.NewHandler(svc{})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/a/single", nil))
	if rec.Code != 204 { t.Fatalf("single: %d", rec.Code) }
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/a/x/y", nil))
	if rec.Code != 204 { t.Fatalf("rest: %d", rec.Code) }
}
`,
    });
  }, 180000);

  it("covers SSE bare CR, streaming bounds, path traversal, model response headers, shared-status nil guard, and multi-var RFC 6570", async () => {
    const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/edge/models",
      "go-version": "1.25",
      "models-output-dir": "{emitter-output-dir}/shared",
      targets: [
        {
          [client]: {
            module: "example.com/edge/client",
            "max-response-size": 128,
            "output-dir": "{emitter-output-dir}/http",
          },
        },
        {
          [server]: {
            module: "example.com/edge/server",
            "max-body-size": 128,
            "output-dir": "{emitter-output-dir}/http",
          },
        },
        { [gin]: { module: "example.com/edge/gin", "max-body-size": 128, "output-dir": "{emitter-output-dir}/gin" } },
      ],
    }).compileAndDiagnose(`
      using TypeSpec.Http.Streams;
      @service namespace E;
      model Meta { tag: string; }
      model Pet { name: string; }

      @route("/e") interface Edge {
        @get @route("/hdr") hdr(): { @header("x-meta") meta: Meta; @body ok: string };
        @get @route("/either") either(): { @statusCode _: 200; @header contentType: "application/json"; @body pet: Pet } | { @statusCode _: 200; @header contentType: "text/plain"; @body note: string };
        @get @route("/item/{id}") item(@path id: string): void;
        @get @route("/sse") sse(): { @header contentType: "text/event-stream"; @body body: string };
        @post @route("/jsonl") ingest(...JsonlStream<Pet>): { count: int32 };
        @get @route("/jsonl") export(): JsonlStream<Pet>;
        @get @route("/bytes") rawBytes(): { @header contentType: "application/octet-stream"; @body data: bytes };
      }
    `);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    runGo(outputs, {
      "http/client/edge_test.go": `package client_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"example.com/edge/client"
	"example.com/edge/models"
	"example.com/edge/server"
)

type svc struct{}
func (svc) EdgeHdr(context.Context, server.EdgeHdrRequest) (*server.EdgeHdrResponse, error) {
	return &server.EdgeHdrResponse{HeaderMeta: &models.Meta{Tag: "v1"}, Body: "ok"}, nil
}
func (svc) EdgeEither(context.Context, server.EdgeEitherRequest) (*server.EdgeEitherResponse, error) {
	return nil, nil // Bug 2.7: must not nil-deref on last shared-status pointer branch
}
func (svc) EdgeItem(context.Context, server.EdgeItemRequest) error { return nil }
func (svc) EdgeSse(context.Context, server.EdgeSseRequest) (func(yield func(server.SSEMessage, error) bool), error) {
	return func(yield func(server.SSEMessage, error) bool) {
		yield(server.SSEMessage{Event: "msg", Data: "line1\\revent: forged\\rdata: bad"}, nil)
	}, nil
}
func (svc) EdgeIngest(_ context.Context, r server.EdgeIngestRequest) (*models.IngestResponse, error) {
	var count int32
	var failure error
	r.Body(func(_ *models.Pet, err error) bool {
		if err != nil { failure = err; return false }
		count++
		return true
	})
	return &models.IngestResponse{Count: count}, failure
}
func (svc) EdgeExport(context.Context, server.EdgeExportRequest) (func(yield func(*models.Pet, error) bool), error) {
	return func(yield func(*models.Pet, error) bool) {
		yield(&models.Pet{Name: strings.Repeat("x", 200)}, nil) // exceeds client max-response-size=128
	}, nil
}
func (svc) EdgeRawBytes(context.Context, server.EdgeRawBytesRequest) ([]byte, error) {
	return []byte("abc"), nil
}

func TestEdgeSecurityAndBugs(t *testing.T) {
	ts := httptest.NewServer(server.NewHandler(svc{}))
	defer ts.Close()
	ctx := context.Background()
	c := client.NewClient(ts.URL)

	// Bug 2.4: model-typed response header round-trips as JSON.
	hdr, err := c.EdgeHdr(ctx, client.EdgeHdrRequest{})
	if err != nil || hdr.HeaderMeta == nil || hdr.HeaderMeta.Tag != "v1" {
		t.Fatalf("model response header: %+v %v", hdr, err)
	}

	// Bug 2.7: shared-status nil response does not panic.
	resp, err := http.Get(ts.URL + "/e/either")
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("either nil response: %v %v", resp, err)
	}
	resp.Body.Close()

	// Security 2.10: nosniff header on bytes response.
	resp, err = http.Get(ts.URL + "/e/bytes")
	if err != nil || resp.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("expected nosniff header, got %v %v", resp, err)
	}
	resp.Body.Close()

	// Security 2.8: reject . and .. in simple path params.
	for _, bad := range []string{".", ".."} {
		if err := c.EdgeItem(ctx, client.EdgeItemRequest{PathId: bad}); err == nil {
			t.Fatalf("expected error for dot segment %q", bad)
		}
	}

	// Security 2.7: formatSSE splits bare CR into separate data lines (no event injection).
	stream, err := c.EdgeSse(ctx, client.EdgeSseRequest{})
	if err != nil { t.Fatalf("sse: %v", err) }
	defer stream.Close()
	if !stream.Next() { t.Fatalf("expected sse event, err=%v", stream.Err()) }
	if ev := stream.Current(); ev.Event != "msg" || ev.Data != "line1\\nevent: forged\\ndata: bad" {
		t.Fatalf("unexpected sse event: %+v", ev)
	}

	// Security 2.5: readSSE supports bare CR line endings and enforces max-response-size.
	crServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("event: ping\\rdata: ok\\r\\r"))
	}))
	defer crServer.Close()
	crStream, err := client.NewClient(crServer.URL).EdgeSse(ctx, client.EdgeSseRequest{})
	if err != nil { t.Fatalf("cr sse: %v", err) }
	defer crStream.Close()
	if !crStream.Next() || crStream.Current().Event != "ping" || crStream.Current().Data != "ok" {
		t.Fatalf("bare CR SSE: %+v err=%v", crStream.Current(), crStream.Err())
	}

	bigSSEServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: " + strings.Repeat("a", 200) + "\\n\\n"))
	}))
	defer bigSSEServer.Close()
	bigSSE, err := client.NewClient(bigSSEServer.URL).EdgeSse(ctx, client.EdgeSseRequest{})
	if err != nil { t.Fatalf("big sse: %v", err) }
	defer bigSSE.Close()
	if bigSSE.Next() || bigSSE.Err() == nil {
		t.Fatalf("expected oversized SSE event error, got next=true or err=%v", bigSSE.Err())
	}

	// Security 2.4: server readJSONLines rejects wrong Content-Type and oversized lines.
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/e/jsonl", strings.NewReader(\`{"name":"ok"}\`+"\\n"))
	req.Header.Set("Content-Type", "text/plain")
	resp, err = http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusUnsupportedMediaType {
		t.Fatalf("expected 415 for wrong JSONL content-type, got %v %v", resp, err)
	}
	resp.Body.Close()

	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/e/jsonl", strings.NewReader(\`{"name":"\`+strings.Repeat("a", 200)+\`"}\`+"\\n"))
	req.Header.Set("Content-Type", "application/jsonl")
	resp, err = http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized JSONL line, got %v %v", resp, err)
	}
	resp.Body.Close()

	// Security 2.5: client JSONL stream enforces max-response-size.
	expStream, err := c.EdgeExport(ctx, client.EdgeExportRequest{})
	if err != nil { t.Fatalf("export: %v", err) }
	defer expStream.Close()
	if expStream.Next() || expStream.Err() == nil {
		t.Fatalf("expected oversized client JSONL line error, got err=%v", expStream.Err())
	}
}
`,
    });

    // Bug 2.10: RFC 6570 multi-var /e/multi/{a,b} with a=nil, b="val" -> /e/multi/val.
    const [{ outputs: multiOutputs }, multiDiag] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/multi/models",
      targets: [{ [client]: { module: "example.com/multi/client" } }],
    }).compileAndDiagnose(`
      @service namespace M;
      @route("/e") interface Multi {
        @get @route("/multi/{a,b}") expand(@path a?: string, @path b?: string): void;
      }
    `);
    expect(multiDiag.filter((d) => d.severity === "error")).toEqual([]);
    runGo(multiOutputs, {
      "client/multi_test.go": `package client_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"example.com/multi/client"
)

func TestMultiVarRFC6570(t *testing.T) {
	var seen []string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.URL.EscapedPath())
		w.WriteHeader(204)
	}))
	defer ts.Close()
	c := client.NewClient(ts.URL)
	aVal, bVal := "first", "val"
	if err := c.MultiExpand(context.Background(), client.MultiExpandRequest{PathB: &bVal}); err != nil {
		t.Fatal(err)
	}
	if err := c.MultiExpand(context.Background(), client.MultiExpandRequest{PathA: &aVal, PathB: &bVal}); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 2 || seen[0] != "/e/multi/val" || seen[1] != "/e/multi/first,val" {
		t.Fatalf("unexpected paths: %q", seen)
	}
}
`,
    });
  }, 180000);

  it("reserves parameter runtime helpers and API version constants and quotes modelsDir with spaces", async () => {
    // Bug 2.9: missing identifier reservations.
    const [, diag] = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/reserve/models",
      "type-names": { "S.Ver": "API_VERSION" },
    }).compileAndDiagnose(`
      @TypeSpec.Versioning.versioned(Versions)
      @service namespace S;
      enum Versions { v1: "1" }
      model EncodeParameterValues { x: string; }
      model Ver { x: string; }
      @get op read(): { a: EncodeParameterValues; b: Ver };
    `);
    const dupes = diag.filter((d) => d.code === "@abhigyakrishna/tspgen-go/duplicate-name").map((d) => d.message);
    expect(dupes.some((m) => m.includes("EncodeParameterValues"))).toBe(true);
    expect(dupes.some((m) => m.includes("API_VERSION"))).toBe(true);

    // Bug 2.10: quote modelsDir with spaces in go.mod replace.
    const { outputs } = await Tester.emit("@abhigyakrishna/tspgen-go", {
      module: "example.com/space/models",
      "models-output-dir": "{emitter-output-dir}/my models",
      targets: [{ [client]: { module: "example.com/space/client" } }, { [gin]: { module: "example.com/space/gin" } }],
    }).compile(`@service namespace S; @get op ping(): void;`);
    expect(outputs["client/go.mod"]).toMatch(/replace example\.com\/space\/models => ".*my models\/models"/);
    expect(outputs["server/go.mod"]).toMatch(/replace example\.com\/space\/models => ".*my models\/models"/);
  });
});
