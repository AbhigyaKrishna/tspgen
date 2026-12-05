import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { runGo } from "./helpers.js";

// e2e/conformance has every TypeSpec library, @typespec/xml included.
const Tester = createTester(resolvePath(import.meta.dirname, "../../../e2e/conformance"), {
  libraries: ["@typespec/http", "@typespec/xml", "@abhigyakrishna/tspgen-core", "@abhigyakrishna/tspgen-go"],
})
  .importLibraries()
  .using("Http");

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const target = (name: string) => resolve(import.meta.dirname, `../../${name}/dist/index.js`);
const servers = ["go-nethttp-server", "go-gin-server"];

async function emit(
  spec: string,
  server: string | undefined,
  client: object = {},
  serverOptions: object = {},
  models: object = {},
) {
  const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
    module: "example.com/lib/models",
    "go-version": "1.25",
    ...models,
    targets: [
      { [target("go-nethttp-client")]: { module: "example.com/lib/client", ...client } },
      ...(server ? [{ [target(server)]: { module: "example.com/lib/server", ...serverOptions } }] : []),
    ],
  }).compileAndDiagnose(spec);
  return { outputs, diagnostics: diagnostics.filter((d) => d.code.includes("tspgen")) };
}

const test = (name: string, imports: string, body: string) => ({
  [name]: `package client_test

import (
	"testing"
${imports
  .split(" ")
  .map((path) => `\t"${path}"`)
  .join("\n")}
)

${body}
`,
});

describe("Go XML bodies", () => {
  it.each(servers)(
    "carries XML through the client and the %s",
    async (server) => {
      const { outputs, diagnostics } = await emit(fixture("xml.tsp"), server, { errors: "typed" }, { errors: "typed" });
      expect(diagnostics).toEqual([]);
      expect(outputs["models/models.go"]).toContain('tspxml:"attr|||born|||"');
      expect(outputs["client/client.go"]).toContain(
        'models.EncodeXML(request.Body, "b|http://example.com/books|Book")',
      );
      expect(outputs["server/server.go"]).toContain("writeHTTPXML(");
      runGo(outputs, { "client/xml_test.go": fixture("xml_test.go") });
    },
    240000,
  );

  it("emits the XML codec only for APIs with XML bodies", async () => {
    const { outputs } = await emit("@service namespace S; model A { a: string; } @get op read(): A;", undefined);
    expect(outputs["models/models.go"]).not.toMatch(/XML|tspxml/);
  });

  it("skips what XML cannot carry and never sends it as JSON", async () => {
    const bodies: Record<string, string> = {
      "must be models": 'op read(): { @header contentType: "application/xml"; @body b: string[] };',
      "has no XML form": "model M { a: { x: string } | { y: int32 } }",
      "(array) has no XML form": "model M { a: string[][] }",
      "(nullable) has no XML form": "model M { a: (string | null)[] }",
      "must be a scalar": "model M { @Xml.attribute a: { b: string } }",
      "@unwrapped": "model M { @Xml.unwrapped a: { b: string } }",
      "invalid XML name": 'model M { @Xml.name("a b") a: string }',
      "mixes text": "model M { @Xml.unwrapped a: string; b: string }",
      "(unknown) has no XML form": "model M { a: unknown }",
      "additional properties": "model M { a: string; ...Record<string> }",
    };
    for (const [reason, body] of Object.entries(bodies)) {
      const op = body.startsWith("op")
        ? `@get ${body}`
        : `${body} @get op read(): { @header contentType: "application/xml"; @body b: M };`;
      const { outputs, diagnostics } = await emit(
        `@service namespace S; ${op} @route("/ok") @get op ok(): string;`,
        "go-nethttp-server",
      );
      expect(
        diagnostics.map((d) => [d.code, d.severity]),
        reason,
      ).toEqual([["@abhigyakrishna/tspgen-go/unsupported-operation", "warning"]]);
      expect(diagnostics[0].message).toContain(reason);
      expect(outputs["client/client.go"]).toContain("SOk(");
      expect(outputs["client/client.go"]).not.toContain("SRead(");
    }
  }, 120000);
});

const SHARED = `
  @service namespace Media;
  model Doc { name: string; }
  @sharedRoute @route("/doc") interface Reads {
    @get asJson(@header accept: "application/json"): { @header contentType: "application/json"; @body doc: Doc };
    @get asText(@header accept: "text/plain"): { @header contentType: "text/plain"; @body text: string };
  }
  @sharedRoute @route("/doc") interface Writes {
    @put putJson(@header contentType: "application/json", @body doc: Doc): { @header contentType: "text/plain"; @body text: string };
    @put putText(@header contentType: "text/plain", @body text: string): { @header contentType: "text/plain"; @body text: string };
  }
  @sharedRoute @route("/doc") interface More {
    @get asHtml(@header accept: "text/html"): { @header contentType: "text/html"; @body html: string };
  }
`;

describe("Go operations sharing a route", () => {
  it.each(
    servers.flatMap((server) => [
      [server, "single-file"],
      [server, "per-interface"],
    ]),
  )(
    "dispatches by media type (%s, %s)",
    async (server, grouping) => {
      const { outputs, diagnostics } = await emit(SHARED, server, {}, { grouping });
      expect(diagnostics).toEqual([]);
      runGo(
        outputs,
        test(
          "client/shared_test.go",
          "context io net/http net/http/httptest strings example.com/lib/client example.com/lib/models example.com/lib/server",
          `
type service struct{}

func (service) ReadsAsJson(context.Context, server.ReadsAsJsonRequest) (*models.Doc, error) { return &models.Doc{Name: "n"}, nil }
func (service) ReadsAsText(context.Context, server.ReadsAsTextRequest) (string, error) { return "text", nil }
func (service) MoreAsHtml(context.Context, server.MoreAsHtmlRequest) (string, error) { return "<p>", nil }
func (service) WritesPutJson(_ context.Context, request server.WritesPutJsonRequest) (string, error) { return "json " + request.Body.Name, nil }
func (service) WritesPutText(_ context.Context, request server.WritesPutTextRequest) (string, error) { return "text " + request.Body, nil }

func TestShared(t *testing.T) {
	httpServer := httptest.NewServer(server.NewHandler(service{}))
	defer httpServer.Close()
	ctx, api := context.Background(), client.NewClient(httpServer.URL)
	doc, err := api.ReadsAsJson(ctx, client.ReadsAsJsonRequest{HeaderAccept: "application/json"})
	if err != nil || doc.Name != "n" { t.Fatal(doc, err) }
	if text, err := api.ReadsAsText(ctx, client.ReadsAsTextRequest{HeaderAccept: "text/plain"}); err != nil || text != "text" { t.Fatal(text, err) }
	if text, err := api.MoreAsHtml(ctx, client.MoreAsHtmlRequest{HeaderAccept: "text/html"}); err != nil || text != "<p>" { t.Fatal(text, err) }
	if text, err := api.WritesPutJson(ctx, client.WritesPutJsonRequest{Body: &models.Doc{Name: "a"}}); err != nil || text != "json a" { t.Fatal(text, err) }
	if text, err := api.WritesPutText(ctx, client.WritesPutTextRequest{Body: "b"}); err != nil || text != "text b" { t.Fatal(text, err) }
	for _, c := range []struct{ method, accept, contentType, body string; status int; want string }{
		{"GET", "", "", "", 200, "application/json"},
		{"GET", "*/*", "", "", 200, "application/json"},
		{"GET", "text/*", "", "", 200, "text/plain"},
		{"GET", "application/json;q=0.2, text/html;q=0.9, text/*;q=0.5", "", "", 200, "text/html"},
		{"GET", "text/plain;q=0, text/*", "", "", 200, "text/html"},
		{"GET", "image/png, */*;q=0.1", "", "", 200, "application/json"},
		{"GET", "image/png", "", "", 406, ""},
		{"PUT", "", "application/json; charset=utf-8", "{\\"name\\":\\"c\\"}", 200, "text/plain"},
		{"PUT", "", "image/png", "x", 415, ""},
		{"PUT", "", "", "x", 415, ""},
	} {
		request, _ := http.NewRequest(c.method, httpServer.URL+"/doc", strings.NewReader(c.body))
		if c.accept != "" { request.Header.Set("Accept", c.accept) }
		if c.contentType != "" { request.Header.Set("Content-Type", c.contentType) }
		response, err := http.DefaultClient.Do(request)
		if err != nil { t.Fatal(err) }
		data, _ := io.ReadAll(response.Body)
		response.Body.Close()
		if response.StatusCode != c.status || (c.want != "" && !strings.HasPrefix(response.Header.Get("Content-Type"), c.want)) {
			t.Errorf("%+v: %d %s %s", c, response.StatusCode, response.Header.Get("Content-Type"), data)
		}
	}
}`,
        ),
      );
    },
    240000,
  );

  it("skips an operation nothing tells apart", async () => {
    const { outputs, diagnostics } = await emit(
      `@service namespace S;
      @sharedRoute @route("/a") @get op one(@query a: string): string;
      @sharedRoute @route("/a") @get op two(@query b: string): string;
    `,
      "go-nethttp-server",
    );
    expect(diagnostics.map((d) => d.severity)).toEqual(["warning"]);
    expect(diagnostics[0].message).toContain("tells the operations apart");
    expect(outputs["client/client.go"]).toContain("STwo(");
    expect(outputs["server/server.go"]).not.toContain("STwo(");
  });
});

describe("Go client features", () => {
  it("retries only when the retry feature is on", async () => {
    const spec = `@service namespace S;
      @route("/a") interface Ops { @get read(): string; @post create(@body body: string, @header contentType: "text/plain"): void;
        @put upload(@header contentType: "application/octet-stream", @body body: bytes): void; }`;
    expect((await emit(spec, undefined)).outputs["client/client.go"]).not.toContain("Retry");
    const { outputs } = await emit(spec, undefined, { features: { retry: true } });
    runGo(
      outputs,
      test(
        "client/retry_test.go",
        "context errors io net/http net/http/httptest strings time example.com/lib/client",
        `
func TestRetry(t *testing.T) {
	var calls int
	var bodies []string
	status, header, failures := 503, "", 2
	httpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		data, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(data))
		if calls <= failures {
			if status == 0 {
				conn, _, _ := w.(http.Hijacker).Hijack()
				conn.Close()
				return
			}
			if header != "" { w.Header().Set("Retry-After", header) }
			w.WriteHeader(status)
			return
		}
		w.Header().Set("Content-Type", "text/plain")
		if r.Method != "GET" { w.WriteHeader(204) } else { w.Write([]byte("\\"ok\\"")) }
	}))
	defer httpServer.Close()
	ctx, api := context.Background(), client.NewClient(httpServer.URL)
	api.Retry = &client.RetryPolicy{InitialDelay: time.Millisecond}
	read := func() error { calls, bodies = 0, nil; _, err := api.OpsRead(ctx, client.OpsReadRequest{}); return err }
	for _, code := range []int{408, 429, 500, 502, 503, 504} {
		status = code
		if err := read(); err != nil || calls != 3 { t.Fatalf("status %d: %d %v", code, calls, err) }
	}
	// net/http itself also resends a GET after a lost reused connection.
	status = 0
	if err := read(); err != nil || calls < 3 { t.Fatalf("connection: %d %v", calls, err) }
	for _, code := range []int{400, 501} {
		status = code
		if err := read(); err == nil || calls != 1 { t.Fatalf("status %d: %d %v", code, calls, err) }
	}
	status, failures = 503, 10
	if err := read(); err == nil || calls != 4 { t.Fatalf("limit: %d %v", calls, err) }
	failures = 1
	header = time.Now().Add(time.Hour).UTC().Format(http.TimeFormat)
	if err := read(); err == nil || calls != 1 { t.Fatalf("long Retry-After: %d %v", calls, err) }
	header = "1"
	start := time.Now()
	if err := read(); err != nil || calls != 2 || time.Since(start) < time.Second { t.Fatalf("Retry-After: %d %v", calls, err) }
	canceled, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	header, calls = "30", 0
	start = time.Now()
	if _, err := api.OpsRead(canceled, client.OpsReadRequest{}); !errors.Is(err, context.DeadlineExceeded) || time.Since(start) > 5*time.Second { t.Fatalf("cancel: %v", err) }
	header = ""
	upload := func() error { calls, bodies = 0, nil; return api.OpsUpload(ctx, client.OpsUploadRequest{Body: []byte("data")}) }
	if err := upload(); err != nil || strings.Join(bodies, ",") != "data,data" { t.Fatalf("upload: %v %v", bodies, err) }
	create := func() error { calls = 0; return api.OpsCreate(ctx, client.OpsCreateRequest{Body: "x"}) }
	if err := create(); err == nil || calls != 1 { t.Fatalf("POST: %d %v", calls, err) }
	api.Retry.AllowUnsafeMethods = true
	if err := create(); err != nil || calls != 2 { t.Fatalf("unsafe POST: %d %v", calls, err) }
	api.Retry = nil
	if err := read(); err == nil || calls != 1 { t.Fatalf("off: %d %v", calls, err) }
}`,
      ),
    );
  }, 240000);

  it("uses the declared server as default base URL", async () => {
    const { outputs, diagnostics } = await emit(
      `
      @service
      @server("https://{region}.example.com/{version}", "main", { region: S.Region = S.Region.eu, version: string })
      @server("https://static.example.com", "static")
      namespace S;
      enum Region { eu, us }
      @route("/a") @get op read(): string;
    `,
      undefined,
    );
    expect(diagnostics).toEqual([]);
    expect(outputs["client/client.go"]).not.toContain("const DefaultBaseURL =");
    runGo(
      outputs,
      test(
        "client/url_test.go",
        "example.com/lib/client",
        `
func TestURL(t *testing.T) {
	api, err := client.NewClientForServer(client.ServerVariables{Version: "v1"})
	if err != nil || api.BaseURL != "https://eu.example.com/v1" { t.Fatal(api, err) }
	if url, err := (client.ServerVariables{Region: client.ServerRegionUs, Version: "v2"}).URL(); err != nil || url != "https://us.example.com/v2" { t.Fatal(url, err) }
	if _, err := (client.ServerVariables{}).URL(); err == nil { t.Fatal("missing variable accepted") }
	if _, err := (client.ServerVariables{Region: "mars", Version: "v"}).URL(); err == nil { t.Fatal("unknown value accepted") }
	if client.Default2BaseURL != "https://static.example.com" { t.Fatal(client.Default2BaseURL) }
}`,
      ),
    );
    const single = await emit(
      '@service @server("https://api.example.com", "main") namespace S; @route("/a") @get op read(): string;',
      undefined,
    );
    runGo(
      single.outputs,
      test(
        "client/url_test.go",
        "example.com/lib/client",
        `
func TestURL(t *testing.T) {
	if got := client.NewClient("").BaseURL; got != "https://api.example.com" { t.Fatal(got) }
	if got := client.NewClient("http://localhost").BaseURL; got != "http://localhost" { t.Fatal(got) }
}`,
      ),
    );
    const off = await emit(
      '@service @server("https://api.example.com", "main") namespace S; @route("/a") @get op read(): string;',
      undefined,
      { features: { "server-url": false } },
    );
    expect(off.outputs["client/client.go"]).not.toContain("DefaultBaseURL");
  }, 240000);

  it("pages by header tokens and follows page links", async () => {
    const { outputs, diagnostics } = await emit(
      `@service namespace S;
      model Page { @pageItems items: string[]; @nextLink next?: url; @prevLink prev?: url; @firstLink first?: url; }
      @route("/links") @list @get op links(): Page;
      @route("/tokens") @list @get op tokens(@continuationToken @header("X-Token") token?: string): { @continuationToken @header("X-Next") next?: string; @pageItems items: string[] };
    `,
      undefined,
      { features: { "page-links": true } },
    );
    expect(diagnostics).toEqual([]);
    expect(outputs["client/client.go"]).not.toContain("LastPage");
    runGo(
      outputs,
      test(
        "client/paging_test.go",
        "context errors fmt net/http net/http/httptest strings example.com/lib/client",
        `
func TestPaging(t *testing.T) {
	httpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/tokens" {
			token := r.Header.Get("X-Token")
			if token == "" { w.Header().Set("X-Next", "t2") }
			fmt.Fprintf(w, "{\\"items\\":[\\"p%s\\"]}", token)
			return
		}
		switch r.URL.Query().Get("p") {
		case "2": fmt.Fprint(w, "{\\"items\\":[\\"two\\"],\\"prev\\":\\"/links?p=1\\",\\"first\\":\\"/links?p=1\\"}")
		default: fmt.Fprint(w, "{\\"items\\":[\\"one\\"],\\"next\\":\\"/links?p=2\\"}")
		}
	}))
	defer httpServer.Close()
	ctx, api := context.Background(), client.NewClient(httpServer.URL)
	var got []string
	collect := func(item string, err error) bool {
		if err != nil { t.Fatal(err) }
		got = append(got, item)
		return true
	}
	api.STokensItems(ctx, client.STokensRequest{})(collect)
	api.SLinksItems(ctx, client.SLinksRequest{})(collect)
	if strings.Join(got, ",") != "p,pt2,one,two" { t.Fatal(got) }
	second, err := api.SLinksFromLink(ctx, "/links?p=2", client.SLinksRequest{})
	if err != nil { t.Fatal(err) }
	first, err := api.SLinksPrevPage(ctx, second, client.SLinksRequest{})
	if err != nil || first.Items[0] != "one" { t.Fatal(first, err) }
	if page, err := api.SLinksFirstPage(ctx, second, client.SLinksRequest{}); err != nil || page.Items[0] != "one" { t.Fatal(page, err) }
	if _, err := api.SLinksPrevPage(ctx, first, client.SLinksRequest{}); !errors.Is(err, client.ErrNoPage) { t.Fatal(err) }
}`,
      ),
    );
  }, 240000);

  it("returns a bool from HEAD operations with head-as-boolean", async () => {
    const spec = `@service namespace S; @route("/a/{id}") @head op exists(@path id: string): void;`;
    expect((await emit(spec, undefined)).outputs["client/client.go"]).toContain(
      "SExists(ctx context.Context, request SExistsRequest) (err error)",
    );
    const { outputs } = await emit(spec, undefined, { features: { "head-as-boolean": true } });
    runGo(
      outputs,
      test(
        "client/head_test.go",
        "context errors net/http net/http/httptest strconv strings example.com/lib/client",
        `
func TestHead(t *testing.T) {
	httpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		status, _ := strconv.Atoi(strings.TrimPrefix(r.URL.Path, "/a/"))
		w.WriteHeader(status)
	}))
	defer httpServer.Close()
	ctx, api := context.Background(), client.NewClient(httpServer.URL)
	for id, want := range map[string]bool{"200": true, "204": true, "404": false} {
		if got, err := api.SExists(ctx, client.SExistsRequest{PathId: id}); err != nil || got != want { t.Fatal(id, got, err) }
	}
	var httpErr *client.HTTPError
	if _, err := api.SExists(ctx, client.SExistsRequest{PathId: "500"}); !errors.As(err, &httpErr) || httpErr.StatusCode != 500 { t.Fatal(err) }
}`,
      ),
    );
  }, 240000);

  it.each(servers)(
    "carries bytes parameters, HTTP-date headers, conditional headers and merge patches (%s)",
    async (server) => {
      const { outputs, diagnostics } = await emit(
        `@service namespace S;
      model Patch { name: string | null; }
      @route("/a/{raw}") interface Ops {
        @patch(#{ implicitOptionality: false }) update(
          @path raw: bytes,
          @query @encode("base64url") q: bytes, @query list: bytes[], @header h: bytes, @header("If-Match") ifMatch: string,
          @header("Repeatability-First-Sent") sent: utcDateTime,
          @header contentType: "application/merge-patch+json", @body body: Patch): { @header out: bytes; @header date: utcDateTime; @body ok: string };
      }`,
        server,
        {},
        {},
        { "date-time": "time.Time" },
      );
      expect(diagnostics).toEqual([]);
      runGo(
        outputs,
        test(
          "client/bytes_test.go",
          "context bytes net/http net/http/httptest time example.com/lib/client example.com/lib/models example.com/lib/server",
          `
type service struct{}

func (service) OpsUpdate(_ context.Context, r server.OpsUpdateRequest) (*server.OpsUpdateResponse, error) {
	ok := "no"
	if bytes.Equal(r.PathRaw, []byte{251, 255}) && bytes.Equal(r.QueryQ, []byte{251, 255}) && len(r.QueryList) == 2 && bytes.Equal(r.QueryList[1], []byte{2}) && r.HeaderIfMatch == "\\"e\\"" && r.Body.Name == nil { ok = "yes" }
	return &server.OpsUpdateResponse{HeaderOut: r.HeaderH, HeaderDate: r.HeaderSent, Body: ok}, nil
}

func TestBytes(t *testing.T) {
	handler := server.NewHandler(service{})
	httpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("H") != "+/8=" || r.URL.Query().Get("q") != "-_8" || r.Header.Get("Content-Type") != "application/merge-patch+json" || r.Header.Get("Repeatability-First-Sent") != "Tue, 15 Nov 2022 12:45:26 GMT" {
			t.Errorf("%v %v", r.URL, r.Header)
		}
		handler.ServeHTTP(w, r)
	}))
	defer httpServer.Close()
	sent := models.HTTPDate{Time: time.Date(2022, 11, 15, 12, 45, 26, 0, time.UTC)}
	got, err := client.NewClient(httpServer.URL).OpsUpdate(context.Background(), client.OpsUpdateRequest{
		PathRaw: []byte{251, 255}, QueryQ: []byte{251, 255}, QueryList: [][]byte{{1}, {2}}, HeaderH: []byte{251, 255}, HeaderIfMatch: "\\"e\\"", HeaderSent: sent, Body: &models.Patch{},
	})
	if err != nil || got.Body != "yes" || !bytes.Equal(got.HeaderOut, []byte{251, 255}) || !got.HeaderDate.Equal(sent.Time) { t.Fatalf("%+v %v", got, err) }
}`,
        ),
      );
    },
    240000,
  );
});

describe("Go package files and mocks", () => {
  it("writes READMEs only with package-files", async () => {
    const spec = "@service namespace S; @get op read(): string;";
    const on = { features: { "package-files": true } };
    expect(Object.keys((await emit(spec, "go-nethttp-server")).outputs).filter((path) => path.endsWith(".md"))).toEqual(
      [],
    );
    const { outputs } = await emit(spec, "go-nethttp-server", on, on, on);
    expect(
      Object.keys(outputs)
        .filter((path) => path.endsWith(".md"))
        .toSorted(),
    ).toEqual(["client/README.md", "models/README.md", "server/README.md"]);
    expect(outputs["client/README.md"]).toContain("go get example.com/lib/client");
  });

  it.each(
    servers.flatMap((server) => [
      [server, "request-object"],
      [server, "params"],
    ]),
  )(
    "serves valid samples with mocks (%s, %s)",
    async (server, shape) => {
      const { outputs, diagnostics } = await emit(
        `@service @useAuth(BearerAuth) namespace S;
      enum Kind { a, b }
      @discriminator("kind") model Pet { name: string; kind: string; }
      model Cat extends Pet { kind: "cat"; lives: int32; }
      model Node { child?: Node; @minItems(2) tags: string[]; }
      @discriminated union Shape { circle: { r: float64 }, square: { s: float64 } }
      model Sample {
        @pattern("^[A-Z]{3}-[0-9]{2,4}$") code: string; @minLength(10) long: string; @minValue(5) @maxValue(6) n: int8;
        ratio: float64; at: utcDateTime; day: plainDate; every: duration;
        raw: bytes; kind: Kind; pet: Pet; node: Node; shape: Shape; map: Record<int64>; maybe: string | null; big: decimal; any: unknown; choice: string | int32;
        @encode(string) text: int64; @encode("unixTimestamp", int64) unix: utcDateTime;
      }
      @route("/s") interface Ops {
        @get sample(@query q?: string): Sample;
        @route("/list") @get list(): Sample[];
        @route("/text") @get text(): { @header contentType: "text/plain"; @body text: string };
        @route("/headers") @get headers(): { @header etag: string; @header count: int32; @body sample: Node };
        @route("/empty") @delete empty(): void;
        @route("/file") @get file(): File;
      }
    `,
        server,
        {},
        { "handler-shape": shape, features: { mocks: true } },
      );
      expect(diagnostics).toEqual([]);
      expect(outputs["server/cmd/mockserver/main.go"]).toContain("server.NewHandler(server.MockService{},");
      runGo(
        outputs,
        test(
          "client/mock_test.go",
          "context net/http net/http/httptest example.com/lib/client example.com/lib/server",
          `
func TestMocks(t *testing.T) {
	httpServer := httptest.NewServer(server.NewHandler(server.MockService{}, server.WithBearerAuth(func(*http.Request, string) (context.Context, error) { return nil, nil })))
	defer httpServer.Close()
	ctx, api := context.Background(), client.NewClient(httpServer.URL)
	api.BearerAuth = client.StaticToken("x")
	sample, err := api.OpsSample(ctx, client.OpsSampleRequest{})
	if err != nil || sample.N != 5 || len(sample.Long) < 10 { t.Fatalf("%+v %v", sample, err) }
	if list, err := api.OpsList(ctx, client.OpsListRequest{}); err != nil || len(list) != 1 { t.Fatal(list, err) }
	if text, err := api.OpsText(ctx, client.OpsTextRequest{}); err != nil || text == "" { t.Fatal(text, err) }
	if got, err := api.OpsHeaders(ctx, client.OpsHeadersRequest{}); err != nil || got.HeaderCount != 1 || len(got.Body.Tags) != 2 { t.Fatal(got, err) }
	if err := api.OpsEmpty(ctx, client.OpsEmptyRequest{}); err != nil { t.Fatal(err) }
	if file, err := api.OpsFile(ctx, client.OpsFileRequest{}); err != nil || string(file.Contents) != "sample" { t.Fatal(file, err) }
}`,
        ),
      );
    },
    240000,
  );

  it("answers 501 and warns when no sample matches", async () => {
    const { outputs, diagnostics } = await emit(
      '@service namespace S; model A { @pattern("^(?=x)y$") a: string; } @get op read(): A;',
      "go-nethttp-server",
      {},
      { features: { mocks: true } },
    );
    expect(diagnostics.map((d) => [d.code, d.severity])).toEqual([
      ["@abhigyakrishna/tspgen-go/mock-sample", "warning"],
    ]);
    expect(outputs["server/mocks.go"]).toContain("http.StatusNotImplemented");
  });
});

describe("Go unsupported operations and model shapes", () => {
  it("skips unsupported operations with a warning and keeps the others", async () => {
    const { outputs, diagnostics } = await emit(
      `@service namespace S;
      @route("/a") @get op bad(@query q: string | null): string;
      @route("/b") @get op good(): string;
    `,
      "go-nethttp-server",
    );
    expect(diagnostics.map((d) => [d.code, d.severity])).toEqual([
      ["@abhigyakrishna/tspgen-go/unsupported-operation", "warning"],
    ]);
    expect(outputs["client/client.go"]).toContain("SGood(");
    expect(outputs["server/server.go"]).not.toContain("SBad");
  });

  it("drops only typed errors it cannot represent", async () => {
    const { outputs, diagnostics } = await emit(
      `@service namespace S;
      @error model Plain { @statusCode _: 400; @header contentType: "text/plain"; @body text: string; }
      @get op read(): string | Plain;
    `,
      undefined,
      { errors: "typed" },
    );
    expect(diagnostics.map((d) => [d.code, d.severity])).toEqual([
      ["@abhigyakrishna/tspgen-go/unsupported-error", "warning"],
    ]);
    expect(outputs["client/client.go"]).toContain("SRead(");
  });

  it("names groups of one interface name apart and accepts degenerate unions", async () => {
    const { outputs, diagnostics } = await emit(
      `@service namespace S;
      namespace One { @route("/one") interface Group { @get get(): string; } }
      namespace Two { @route("/two") interface Group { @get get(): string; } }
      model UD { name: string; }
      model Holder { both: UD | UD; fish: Fish; }
      @discriminator("kind") model Fish { age: int32; }
      @route("/holder") @get op holder(): Holder;
    `,
      "go-nethttp-server",
    );
    expect(diagnostics).toEqual([]);
    expect(outputs["client/client.go"].match(/^func \(c \*Client\) [A-Z]\w*Get\(/gm)).toHaveLength(2);
    runGo(outputs, {});
  }, 240000);
});
