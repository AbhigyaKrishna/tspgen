import { resolve } from "node:path";
import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { runGo } from "./helpers.js";

const Tester = createTester(resolvePath(import.meta.dirname, "../../../e2e/conformance"), {
  libraries: ["@typespec/http", "@typespec/versioning", "@abhigyakrishna/tspgen-core", "@abhigyakrishna/tspgen-go"],
})
  .importLibraries()
  .using("Http")
  .using("Versioning");

const target = (name: string) => resolve(import.meta.dirname, `../../${name}/dist/index.js`);
const servers = ["go-nethttp-server", "go-gin-server"];

async function emit(
  spec: string,
  options: { server?: string; client?: object; serverOptions?: object; models?: object } = {},
) {
  const [{ outputs }, diagnostics] = await Tester.emit("@abhigyakrishna/tspgen-go", {
    module: "example.com/lib/models",
    "go-version": "1.25",
    ...options.models,
    targets: [
      { [target("go-nethttp-client")]: { module: "example.com/lib/client", ...options.client } },
      ...(options.server
        ? [{ [target(options.server)]: { module: "example.com/lib/server", ...options.serverOptions } }]
        : []),
    ],
  }).compileAndDiagnose(spec);
  return { outputs, diagnostics: diagnostics.filter((d) => d.code.includes("tspgen")) };
}

const failure = (result: Awaited<ReturnType<typeof emit>>) =>
  result.diagnostics.map((d) => `${d.code} ${d.message}`).join();

const goTest = (name: string, imports: string, body: string, packageName = name.split("/")[0]) => ({
  [name]: `package ${packageName}_test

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

describe("Go swagger-ui", () => {
  const spec =
    '@service(#{ title: "Pets & <Co>" }) namespace S; @get @route("/pets/{id}") op read(@path id: string): string;';

  it.each(servers)(
    "serves the page and only the configured file on the %s",
    async (server) => {
      const { outputs, diagnostics } = await emit(spec, {
        server,
        serverOptions: {
          features: { "swagger-ui": true },
          "openapi-path": "spec/openapi.yaml",
          "docs-route": "/ui/docs",
        },
      });
      expect(diagnostics).toEqual([]);
      expect(outputs["server/server.go"]).toMatch(
        /cdn\.jsdelivr\.net\/npm\/swagger-ui-dist@5\.36\.0\/swagger-ui-bundle\.js\\" integrity=\\"sha384-fUpRgC19\S+\\" crossorigin/,
      );
      expect(outputs["server/server.go"]).toContain("sha384-z/AtSaOH");
      runGo(outputs, {
        "server/spec/openapi.yaml": "openapi: 3.1.0\n",
        ...goTest(
          "server/docs_test.go",
          "context net/http net/http/httptest os strings example.com/lib/server",
          `
type service struct{}

func (service) SRead(context.Context, server.SReadRequest) (string, error) { return "", nil }

func get(t *testing.T, path string) (int, string, string) {
	t.Helper()
	recorder := httptest.NewRecorder()
	server.NewHandler(service{}).ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
	return recorder.Code, recorder.Header().Get("Content-Type"), recorder.Body.String()
}

func TestDocs(t *testing.T) {
	status, contentType, page := get(t, "/ui/docs")
	if status != 200 || !strings.HasPrefix(contentType, "text/html") { t.Fatal(status, contentType) }
	if !strings.Contains(page, "Pets &#38; &#60;Co&#62;") || !strings.Contains(page, \`url: "../openapi"\`) { t.Fatal(page) }
	if status, contentType, body := get(t, "/openapi"); status != 200 || contentType != "application/yaml" || body != "openapi: 3.1.0\\n" { t.Fatal(status, contentType, body) }
	for _, path := range []string{"/openapi/../docs_test.go", "/openapi/openapi.yaml", "/openapi%2f..%2fgo.mod"} {
		if _, _, body := get(t, path); strings.Contains(body, "package") || strings.Contains(body, "module ") { t.Fatal(path, body) }
	}
	if err := os.Remove("spec/openapi.yaml"); err != nil { t.Fatal(err) }
	if status, _, _ := get(t, "/openapi"); status != 404 { t.Fatal(status) }
}`,
        ),
      });
    },
    240000,
  );

  it.each(servers)(
    "redirects to a document URL on the %s",
    async (server) => {
      const { outputs } = await emit(spec, {
        server,
        serverOptions: {
          features: { "swagger-ui": true, handler: false },
          "openapi-path": 'https://example.com/a?b="c"',
          "openapi-route": "/spec.json",
        },
      });
      expect(outputs["server/server.go"]).not.toContain("os.ReadFile");
      expect(outputs["server/server.go"]).toContain('"https://example.com/a?b=\\"c\\""');
      expect(outputs["server/server.go"]).toContain("func RegisterDocs(");
      runGo(outputs, {});
    },
    240000,
  );

  it("is off by default, needs a document and reports conflicting routes", async () => {
    const { outputs } = await emit(spec, { server: servers[0] });
    expect(outputs["server/server.go"]).not.toMatch(/swagger|RegisterDocs/i);
    await expect(
      emit(spec, { server: servers[0], serverOptions: { features: { "swagger-ui": true } } }).then(failure),
    ).resolves.toContain("openapi-path");
    for (const server of servers) {
      await expect(
        emit('@service namespace S; @get @route("/docs") op docs(): string;', {
          server,
          serverOptions: { features: { "swagger-ui": true }, "openapi-path": "a.json" },
        }).then(failure),
      ).resolves.toContain("conflicts with");
    }
  });
});

describe("Go version: all", () => {
  it("generates every version into modules usable together", async () => {
    const spec = `
      @service @versioned(Versions) namespace S;
      enum Versions { v1, v2, \`2024-01-01\` }
      model Item { name: string; @added(Versions.v2) size?: int32; }
      @post @route("/items") op create(@body item: Item): Item;
    `;
    const { outputs } = await emit(spec, {
      server: servers[0],
      models: { version: "all", features: { "package-files": true } },
      serverOptions: { features: { mocks: true, "package-files": true } },
      client: { features: { "package-files": true } },
    });
    const modules = Object.entries(outputs)
      .filter(([path]) => path.endsWith("go.mod"))
      .map(([, text]) => /^module (.*)$/m.exec(text)![1])
      .toSorted();
    expect(modules).toEqual([
      "example.com/lib/client/client_2024_01_01",
      "example.com/lib/client/clientv1",
      "example.com/lib/client/clientv2",
      "example.com/lib/models/models_2024_01_01",
      "example.com/lib/models/modelsv1",
      "example.com/lib/models/modelsv2",
      "example.com/lib/server/server_2024_01_01",
      "example.com/lib/server/serverv1",
      "example.com/lib/server/serverv2",
    ]);
    expect(outputs["v1/models/models.go"]).toContain("package modelsv1");
    expect(outputs["v1/models/models.go"]).not.toContain("Size");
    expect(outputs["v2/models/models.go"]).toContain("Size");
    expect(outputs["v1/client/README.md"]).toContain("example.com/lib/client/clientv1");
    runGo(
      outputs,
      goTest(
        "v1/client/versions_test.go",
        [
          "context net/http/httptest",
          "example.com/lib/client/clientv1 example.com/lib/client/clientv2 example.com/lib/models/modelsv1 example.com/lib/models/modelsv2 example.com/lib/server/serverv1 example.com/lib/server/serverv2",
        ].join(" "),
        `
type first struct{}
type second struct{}

func (first) SCreate(_ context.Context, r serverv1.SCreateRequest) (*modelsv1.Item, error) { return r.Item(), nil }
func (second) SCreate(_ context.Context, r serverv2.SCreateRequest) (*modelsv2.Item, error) { return r.Item(), nil }

func TestVersions(t *testing.T) {
	a, b := httptest.NewServer(serverv1.NewHandler(first{})), httptest.NewServer(serverv2.NewHandler(second{}))
	defer a.Close()
	defer b.Close()
	one, err := clientv1.NewClient(a.URL).SCreate(context.Background(), clientv1.SCreateRequest{Body: &modelsv1.Item{Name: "x"}})
	if err != nil || one.Name != "x" { t.Fatal(one, err) }
	size := int32(3)
	two, err := clientv2.NewClient(b.URL).SCreate(context.Background(), clientv2.SCreateRequest{Body: &modelsv2.Item{Name: "x", Size: &size}})
	if err != nil || *two.Size != 3 { t.Fatal(two, err) }
}`.replaceAll("r.Item()", "r.Body"),
        "clientv1",
      ),
    );
  }, 240000);

  it("leaves one version's names unqualified", async () => {
    const spec = "@service @versioned(V) namespace S; enum V { v1, v2 } model A { a: string } @get op read(): A;";
    const { outputs } = await emit(spec, { models: { version: "v1" } });
    expect(outputs["models/go.mod"]).toContain("module example.com/lib/models\n");
    expect(outputs["models/models.go"]).toContain("package models\n");
  });
});

describe("Go request-helpers", () => {
  const spec = `
    @service namespace S;
    model Pet { name?: string; nickname?: string; address?: Address; }
    model Address { city?: string; zip?: string; }
    scalar eTag extends string;
    @get @route("/cond") op cond(
      @header("If-Match") ifMatch?: string, @header("If-None-Match") ifNoneMatch?: eTag[],
      @header("If-Modified-Since") since?: utcDateTime,
      @header("If-Unmodified-Since") @encode(DateTimeKnownEncoding.rfc3339) until?: utcDateTime,
    ): void;
    @post @route("/repeat") op repeat(
      @header("Repeatability-Request-ID") id?: string, @header("Repeatability-First-Sent") first: utcDateTime,
    ): void;
    @patch(#{ implicitOptionality: false }) @route("/pet") op update(@header contentType: "application/merge-patch+json", @body pet: Pet): void;
    @patch(#{ implicitOptionality: false }) @route("/maybe") op maybe(@header contentType: "application/merge-patch+json", @body pet?: Pet): void;
  `;

  it.each([undefined, "1.22"])(
    "sets conditions, repeatability headers and null properties (aliases, go %s)",
    async (go) => {
      const { outputs, diagnostics } = await emit(spec, {
        client: { features: { "request-helpers": true, retry: true, validate: true } },
        models: go ? { "go-version": go } : { "scalar-style": "alias" },
      });
      expect(diagnostics).toEqual([]);
      runGo(
        outputs,
        goTest(
          "client/helpers_test.go",
          "context io net/http net/http/httptest regexp time example.com/lib/client example.com/lib/models",
          `
func TestHelpers(t *testing.T) {
	var headers []http.Header
	var bodies []string
	failures := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		headers, bodies = append(headers, r.Header), append(bodies, string(body))
		if failures > 0 { failures--; w.WriteHeader(503); return }
		w.WriteHeader(204)
	}))
	defer server.Close()
	api := client.NewClient(server.URL)
	api.Retry.InitialDelay = time.Millisecond
	ctx := context.Background()
	date := time.Date(2024, 1, 2, 3, 4, 5, 0, time.UTC)
	base := client.SCondRequest{}
	request := base.WithIfMatch("\\"a\\"").WithIfNoneMatch("\\"b\\"", "\\"c\\"").WithIfModifiedSince(date).WithIfUnmodifiedSince(date)
	if base.HeaderIfMatch != nil { t.Fatal("changed the original") }
	other := request.WithIfMatch("*")
	if *request.HeaderIfMatch != "\\"a\\"" || *other.HeaderIfMatch != "*" { t.Fatal("shared value") }
	if err := api.SCond(ctx, request); err != nil { t.Fatal(err) }
	for name, want := range map[string]string{
		"If-Match": "\\"a\\"", "If-None-Match": "\\"b\\",\\"c\\"", "If-Modified-Since": "Tue, 02 Jan 2024 03:04:05 GMT", "If-Unmodified-Since": "2024-01-02T03:04:05Z",
	} {
		if got := headers[0].Get(name); got != want { t.Fatalf("%s: %q", name, got) }
	}
	failures = 1
	if err := api.SRepeat(ctx, client.SRepeatRequest{}); err != nil { t.Fatal(err) }
	first, again := headers[1], headers[2]
	id := first.Get("Repeatability-Request-ID")
	if !regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$").MatchString(id) { t.Fatal(id) }
	sent, err := http.ParseTime(first.Get("Repeatability-First-Sent"))
	if err != nil || time.Since(sent) > time.Minute { t.Fatal(sent, err) }
	if again.Get("Repeatability-Request-ID") != id || again.Get("Repeatability-First-Sent") != first.Get("Repeatability-First-Sent") { t.Fatal("changed on retry") }
	own := "mine"
	if err := api.SRepeat(ctx, client.SRepeatRequest{HeaderId: &own}); err != nil || headers[3].Get("Repeatability-Request-ID") != "mine" { t.Fatal(err, headers[3]) }
	name, city := "n", "c"
	pet := &models.Pet{Name: &name, Address: &models.Address{City: &city}}
	if err := api.SUpdate(ctx, client.SUpdateRequest{Body: pet, NullProperties: []string{"/nickname", "/address/zip"}}); err != nil { t.Fatal(err) }
	if want := "{\\"address\\":{\\"city\\":\\"c\\",\\"zip\\":null},\\"name\\":\\"n\\",\\"nickname\\":null}"; bodies[4] != want { t.Fatal(bodies[4]) }
	if err := api.SUpdate(ctx, client.SUpdateRequest{Body: pet}); err != nil || bodies[5] != "{\\"name\\":\\"n\\",\\"address\\":{\\"city\\":\\"c\\"}}" { t.Fatal(err, bodies[5]) }
	if err := api.SMaybe(ctx, client.SMaybeRequest{NullProperties: []string{"/a~1b"}}); err != nil || bodies[6] != "{\\"a/b\\":null}" { t.Fatal(err, bodies[6]) }
	if err := api.SMaybe(ctx, client.SMaybeRequest{}); err != nil || bodies[7] != "" { t.Fatal(err, bodies[7]) }
	if err := api.SUpdate(ctx, client.SUpdateRequest{Body: pet, NullProperties: []string{"name"}}); err == nil { t.Fatal("accepted an invalid pointer") }
	if err := api.SUpdate(ctx, client.SUpdateRequest{Body: pet, NullProperties: []string{"/name/x"}}); err == nil { t.Fatal("went through a string") }
}`,
        ),
      );
    },
    240000,
  );

  it("is off by default", async () => {
    const { outputs } = await emit(spec);
    expect(outputs["client/client.go"]).not.toMatch(/WithIf|NullProperties|newRepeatabilityID|mergePatchNulls/);
  });
});

describe("Go names shared by namespaces", () => {
  const spec = `
    @service namespace S;
    namespace Pets { model Item { pet: string; kind: Kind; } enum Kind { cat } model Only { a: string } }
    namespace Toys { model Item { toy: string; kind: Kind; } enum Kind { ball } }
    @get @route("/pets") op pets(): Pets.Item[];
    @get @route("/toys") op toys(): Toys.Item[];
    @get @route("/only") op only(): Pets.Only;
  `;

  it("qualifies only the names that collide", async () => {
    const { outputs, diagnostics } = await emit(spec, {
      server: servers[0],
      serverOptions: { features: { mocks: true } },
    });
    expect(diagnostics).toEqual([]);
    for (const name of ["PetsItem struct", "ToysItem struct", "PetsKind string", "ToysKind string", "Only struct"])
      expect(outputs["models/models.go"]).toContain(`type ${name}`);
    expect(outputs["models/models.go"]).not.toMatch(/type (Item|Kind) /);
    runGo(outputs, {});
  }, 240000);

  it("keeps type-names overrides and qualifies what still collides", async () => {
    const byId = await emit(spec, { models: { "type-names": { "S.Pets.Item": "PetThing", "S.Toys.Kind": "Kind2" } } });
    expect(byId.diagnostics).toEqual([]);
    for (const name of ["PetThing", "Item", "Kind", "Kind2"])
      expect(byId.outputs["models/models.go"]).toContain(`type ${name} `);
    const byName = await emit(spec, { models: { "type-names": { Item: "Thing" } } });
    expect(byName.diagnostics).toEqual([]);
    expect(byName.outputs["models/models.go"]).toContain("type ToysThing struct");
  });

  it("uses longer prefixes when the last namespaces match, and still reports real duplicates", async () => {
    const deep = await emit(
      '@service namespace S; namespace A.X { model M { a: string } } namespace B.X { model M { b: string } } @get @route("/a") op a(): A.X.M; @get @route("/b") op b(): B.X.M;',
    );
    expect(deep.diagnostics).toEqual([]);
    expect(deep.outputs["models/models.go"]).toMatch(/type AXM struct[\s\S]*type BXM struct/);
    await expect(
      emit("@service namespace S; model `a-b` { a: string } model `a.b` { b: string }").then(failure),
    ).resolves.toContain("duplicate-name");
  });
});

describe("Go server path segments", () => {
  const spec = `
    @service namespace S;
    @get @route("/label/value{.ext}") op label(@path ext: string): string;
    @get @route("/label/items{.items}") op labels(@path items: string[]): string;
    @get @route("/label/many{.items*}") op manyLabels(@path items: int32[]): string;
    @get @route("/label/record{.record*}") op labelRecord(@path record: Record<int32>): string;
    @get @route("/matrix/value{;color}") op matrix(@path color?: string): string;
    @get @route("/matrix/items{;items*}") op matrixItems(@path items: string[]): string;
    @get @route("/matrix/record{;record}") op matrixRecord(@path record: Record<int32>): string;
    @get @route("/files/{name}") op plain(@path name: string): string;
    @get @route("/files/report{id}.json") op report(@path id: int32): string;
    @get @route("/files/{name}{.format}") op formatted(@path name: string, @path format: "xml"): string;
    @get @route("/files/{name}:cancel") op cancel(@path name: string): string;
    @get @route("/simple/record{record}") op simpleRecord(@path record: Record<int32>): string;
    @get @route("/simple/items{items}/x") op simpleItems(@path items: string[]): string;
    @get @route("/amb/a{x}") op ambiguousFirst(@path x: string): string;
    @get @route("/amb/{x}b") op ambiguousSecond(@path x: string): string;
    @get @route("/fragment{#x}") op fragment(@path x: string): string;
    @post @route("/files/report{id}.json") @sharedRoute op text(@path id: int32, @header contentType: "text/plain", @body body: string): string;
    @post @route("/files/report{id}.json") @sharedRoute op json(@path id: int32, @header contentType: "application/json", @body body: { a: string }): string;
  `;

  it.each(servers)(
    "matches label, matrix and mixed segments on the %s",
    async (server) => {
      const { outputs, diagnostics } = await emit(spec, { server });
      const messages = diagnostics.map((d) => d.message);
      expect(messages.filter((message) => /S\.(formatted|ambiguousSecond|fragment)/.test(message))).toHaveLength(
        messages.length,
      );
      expect(messages.some((message) => message.includes("S.ambiguousSecond") && message.includes("ambiguous"))).toBe(
        true,
      );
      const formatted = messages.some((message) => message.includes("S.formatted"));
      runGo(
        outputs,
        goTest(
          "server/segments_test.go",
          "context fmt io net/http net/http/httptest strings example.com/lib/client example.com/lib/server",
          `
type service struct{}

func (service) SLabel(_ context.Context, r server.SLabelRequest) (string, error) { return "label " + r.PathExt, nil }
func (service) SLabels(_ context.Context, r server.SLabelsRequest) (string, error) { return fmt.Sprintf("labels %q", r.PathItems), nil }
func (service) SManyLabels(_ context.Context, r server.SManyLabelsRequest) (string, error) { return fmt.Sprint("many ", r.PathItems), nil }
func (service) SLabelRecord(_ context.Context, r server.SLabelRecordRequest) (string, error) { return fmt.Sprint("record ", r.PathRecord), nil }
func (service) SMatrix(_ context.Context, r server.SMatrixRequest) (string, error) {
	if r.PathColor == nil { return "matrix none", nil }
	return "matrix " + *r.PathColor, nil
}
func (service) SMatrixItems(_ context.Context, r server.SMatrixItemsRequest) (string, error) { return fmt.Sprintf("matrix %q", r.PathItems), nil }
func (service) SMatrixRecord(_ context.Context, r server.SMatrixRecordRequest) (string, error) { return fmt.Sprint("matrix ", r.PathRecord), nil }
func (service) SPlain(_ context.Context, r server.SPlainRequest) (string, error) { return "plain " + r.PathName, nil }
func (service) SReport(_ context.Context, r server.SReportRequest) (string, error) { return fmt.Sprint("report ", r.PathId), nil }
${formatted ? "" : 'func (service) SFormatted(_ context.Context, r server.SFormattedRequest) (string, error) { return "formatted " + r.PathName, nil }'}
func (service) SCancel(_ context.Context, r server.SCancelRequest) (string, error) { return "cancel " + r.PathName, nil }
func (service) SSimpleRecord(_ context.Context, r server.SSimpleRecordRequest) (string, error) { return fmt.Sprint("simple ", r.PathRecord), nil }
func (service) SSimpleItems(_ context.Context, r server.SSimpleItemsRequest) (string, error) { return fmt.Sprintf("simple %q", r.PathItems), nil }
func (service) SAmbiguousFirst(_ context.Context, r server.SAmbiguousFirstRequest) (string, error) { return "first " + r.PathX, nil }
func (service) SText(_ context.Context, r server.STextRequest) (string, error) { return "text " + r.Body, nil }
func (service) SJson(_ context.Context, r server.SJsonRequest) (string, error) { return "json " + r.Body.A, nil }

func TestSegments(t *testing.T) {
	http1 := httptest.NewServer(server.NewHandler(service{}))
	defer http1.Close()
	for path, want := range map[string]string{
		"/label/value.a%2Eb": "label a.b",
		"/label/itemsX": "404",
		"/label/items.a,b%20c": "labels [\\"a\\" \\"b c\\"]",
		"/label/many.1.2": "many [1 2]",
		"/label/many.x": "400",
		"/label/record.a=1.b=2": "record map[a:1 b:2]",
		"/matrix/value;color=blue%3B": "matrix blue;",
		"/matrix/value": "matrix none",
		"/matrix/value;size=1": "404",
		"/matrix/items;items=a;items=b": "matrix [\\"a\\" \\"b\\"]",
		"/matrix/items;items=a,b": "matrix [\\"a\\" \\"b\\"]",
		"/matrix/record;a=1;b=2": "matrix map[a:1 b:2]",
		"/matrix/record;record=a,1,b,2": "matrix map[a:1 b:2]",
		"/files/some%2Fname": "plain some/name",
		"/files/report7.json": "report 7",
		"/files/reportx.json": "400",
		"/files/job:cancel": "cancel job",
		"/files/job%3Acancel": "cancel job",
		"/simple/recorda,1,b,2": "simple map[a:1 b:2]",
		"/simple/itemsa,b/x": "simple [\\"a\\" \\"b\\"]",
		"/amb/ax": "first x",
		"/amb/x": "404",
	} {
		resp, err := http.Get(http1.URL + path)
		if err != nil { t.Fatal(err) }
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		got := strings.Trim(strings.ReplaceAll(strings.TrimSpace(string(body)), "\\\\\\"", "\\""), "\\"")
		if resp.StatusCode != 200 { got = fmt.Sprint(resp.StatusCode) }
		if got != want { t.Errorf("%s: got %q, want %q", path, got, want) }
	}
	api := client.NewClient(http1.URL)
	ctx := context.Background()
	if got, err := api.SLabelRecord(ctx, client.SLabelRecordRequest{PathRecord: map[string]int32{"a": 1}}); err != nil || got != "record map[a:1]" { t.Error(got, err) }
	if got, err := api.SManyLabels(ctx, client.SManyLabelsRequest{PathItems: []int32{1, 2}}); err != nil || got != "many [1 2]" { t.Error(got, err) }
	if got, err := api.SMatrixItems(ctx, client.SMatrixItemsRequest{PathItems: []string{"a", "b"}}); err != nil || got != "matrix [\\"a\\" \\"b\\"]" { t.Error(got, err) }
	if got, err := api.SText(ctx, client.STextRequest{PathId: 1, Body: "x"}); err != nil || got != "text x" { t.Error(got, err) }
}`,
        ),
      );
    },
    240000,
  );
});

describe("Go Gin catch-all routes", () => {
  it("reports a catch-all that shares its place with another route", async () => {
    const { diagnostics } = await emit(
      '@service namespace S; @get @route("/a/{+path}") op all(@path path: string): string; @get @route("/a/b") op one(): string;',
      { server: servers[1] },
    );
    expect(diagnostics.map((d) => d.message).join()).toContain("conflicts with");
  });
});

describe("Go path lists and records", () => {
  // [operation, route, kind, expected expansion], as Microsoft's routes spec expects.
  const cases = [
    ["simpleArray", "/simple/array{param}", "array", "a,b"],
    ["simpleRecord", "/simple/record{param}", "record", "a,1,b,2"],
    ["simpleExplodeArray", "/simplex/array{param*}", "array", "a,b"],
    ["simpleExplodeRecord", "/simplex/record{param*}", "record", "a=1,b=2"],
    ["pathArray", "/path/array{/param}", "array", "/a,b"],
    ["pathRecord", "/path/record{/param}", "record", "/a,1,b,2"],
    ["pathExplodeArray", "/pathx/array{/param*}", "array", "/a/b"],
    ["pathExplodeRecord", "/pathx/record{/param*}", "record", "/a=1/b=2"],
    ["labelArray", "/label/array{.param}", "array", ".a,b"],
    ["labelRecord", "/label/record{.param}", "record", ".a,1,b,2"],
    ["labelExplodeArray", "/labelx/array{.param*}", "array", ".a.b"],
    ["labelExplodeRecord", "/labelx/record{.param*}", "record", ".a=1.b=2"],
    ["matrixArray", "/matrix/array{;param}", "array", ";param=a,b"],
    ["matrixRecord", "/matrix/record{;param}", "record", ";param=a,1,b,2"],
    ["matrixExplodeArray", "/matrixx/array{;param*}", "array", ";param=a;param=b"],
    ["matrixExplodeRecord", "/matrixx/record{;param*}", "record", ";a=1;b=2"],
  ] as const;
  const spec = `@service namespace S;
    ${cases.map(([name, route, kind]) => `@get @route("${route}") op ${name}(@path param: ${kind === "array" ? "string[]" : "Record<int32>"}): string;`).join("\n")}
    @get @route("/whole/{items}/{record*}") op whole(@path items: string[], @path record: Record<string>): string;
    @get @route("/maybe{/items*}") op maybe(@path items?: string[]): string;`;

  it.each(servers)(
    "expands them per RFC 6570, and the %s decodes these and older forms",
    async (server) => {
      const { outputs, diagnostics } = await emit(spec, { server });
      expect(diagnostics).toEqual([]);
      const go = (name: string) => `S${name[0].toUpperCase()}${name.slice(1)}`;
      const handlers = cases.map(
        ([name]) =>
          `func (service) ${go(name)}(_ context.Context, r server.${go(name)}Request) (string, error) { return fmt.Sprint(r.PathParam), nil }`,
      );
      const calls = cases.map(
        ([name, route, kind, want]) => `
	got, err = api.${go(name)}(ctx, client.${go(name)}Request{PathParam: ${kind === "array" ? "list" : "record"}})
	check("${name}", got, err, "${kind === "array" ? "[a b]" : "map[a:1 b:2]"}", "${route.replace(/\{.*/, "")}${want}")`,
      );
      runGo(
        outputs,
        goTest(
          "server/expansion_test.go",
          "context fmt io net/http net/http/httptest example.com/lib/client example.com/lib/server",
          `
type service struct{}

${handlers.join("\n")}
func (service) SWhole(_ context.Context, r server.SWholeRequest) (string, error) { return fmt.Sprint(r.PathItems, r.PathRecord), nil }
func (service) SMaybe(_ context.Context, r server.SMaybeRequest) (string, error) {
	if r.PathItems == nil { return "none", nil }
	return fmt.Sprintf("%q", *r.PathItems), nil
}

func TestExpansion(t *testing.T) {
	last := ""
	handler := server.NewHandler(service{})
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		last = r.RequestURI
		handler.ServeHTTP(w, r)
	}))
	defer web.Close()
	api, ctx := client.NewClient(web.URL), context.Background()
	list, record := []string{"a", "b"}, map[string]int32{"b": 2, "a": 1}
	check := func(name, got string, err error, want, path string) {
		t.Helper()
		if err != nil || got != want || last != path { t.Errorf("%s: got %q at %s (%v), want %q at %s", name, got, last, err, want, path) }
	}
	var got string
	var err error
${calls.join("")}
	got, err = api.SWhole(ctx, client.SWholeRequest{PathItems: list, PathRecord: map[string]string{"k=": "v/,"}})
	check("whole", got, err, "[a b] map[k=:v/,]", "/whole/a,b/k%3D=v%2F%2C")
	got, err = api.SMaybe(ctx, client.SMaybeRequest{})
	check("absent", got, err, "none", "/maybe")
	items := []string{"a b", "c/d"}
	got, err = api.SMaybe(ctx, client.SMaybeRequest{PathItems: &items})
	check("escaped", got, err, "[\\"a b\\" \\"c/d\\"]", "/maybe/a%20b/c%2Fd")
	items = []string{"..", "secret"}
	if _, err = api.SMaybe(ctx, client.SMaybeRequest{PathItems: &items}); err == nil { t.Error("sent a dot segment") }
	for path, want := range map[string]string{
		"/simple/arraya%2Cb": "[a b]", "/path/array/a%2Cb": "[a b]", "/pathx/array/a%2Cb": "[a b]", "/labelx/array.a%2Cb": "[a b]",
		"/simple/record%7B%22a%22:1%7D": "map[a:1]", "/path/record/%7B%22a%22:1%7D": "map[a:1]", "/matrix/record;param=%7B%22a%22:1%7D": "map[a:1]",
	} {
		resp, err := http.Get(web.URL + path)
		if err != nil { t.Fatal(err) }
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if text := string(body); text != want && text != "\\""+want+"\\"" { t.Errorf("%s: %d %s", path, resp.StatusCode, text) }
	}
}`,
        ),
      );
    },
    240000,
  );
});
