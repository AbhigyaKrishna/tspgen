import { describe, expect, it } from "vitest";
import { fromPattern } from "../src/samples.js";
import { pythonInterpreter, runPython } from "./python.js";
import { app, emitter, TARGETS } from "./tester.js";

const BYTES = `
  @service namespace S;
  @encode(BytesKnownEncoding.base64url) scalar url64 extends bytes;
  model Patch { a?: string; b?: int32; inner?: Patch; }
  @get @route("/q") op q(@query value: bytes, @query @encode(BytesKnownEncoding.base64url) url: bytes, @query(#{ explode: true }) many?: url64[]): string[];
  @get @route("/h") op h(@header value: bytes, @header list: url64[], @header since: utcDateTime, @header @encode(DateTimeKnownEncoding.rfc3339) iso: utcDateTime): string[];
  @get @route("/p/{value}") op p(@path @encode(BytesKnownEncoding.base64url) value: bytes): string;
  @patch @route("/m") op m(@header contentType: "application/merge-patch+json", @body body: Patch): string;
`;

const BYTES_CHECK = `
import datetime, json, sys
import httpx
from harness import sync_client
from app.client import Client
from app.models import Patch

RAW = bytes([0xfb, 0xff, 1])
WHEN = datetime.datetime(2022, 11, 15, 12, 45, 26, tzinfo=datetime.timezone.utc)

class S:
    def q(self, ctx, value, url, many=None): return [value.hex(), url.hex()] + [m.hex() for m in many or []]
    def h(self, ctx, value, list, since, iso):
        assert since == WHEN and iso == WHEN
        return [value.hex()] + [m.hex() for m in list]
    def p(self, ctx, value): return value.hex()
    def m(self, ctx, body): return ",".join(sorted(body.model_fields_set))

sent = []
def record(request):
    sent.append(request)
    return httpx.Response(200, json="x" if request.url.path.startswith(("/p", "/m")) else [])
with Client("http://t", http_client=httpx.Client(transport=httpx.MockTransport(record))) as c:
    c.s.q(RAW, RAW, many=[RAW, b"a"])
    c.s.h(RAW, [RAW, b"a"], WHEN, WHEN)
    c.s.p(RAW)
    c.s.m(Patch(a=None, inner=Patch(b=None)))
assert list(sent[0].url.params.multi_items()) == [("value", "+/8B"), ("url", "-_8B"), ("many", "-_8B"), ("many", "YQ")], sent[0].url
assert sent[1].headers["value"] == "+/8B" and sent[1].headers["list"] == "-_8B,YQ", sent[1].headers
assert sent[1].headers["since"] == "Tue, 15 Nov 2022 12:45:26 GMT" and sent[1].headers["iso"] == "2022-11-15T12:45:26Z", sent[1].headers
assert sent[2].url.path == "/p/-_8B"
assert sent[3].headers["content-type"] == "application/merge-patch+json"
assert json.loads(sent[3].content) == {"a": None, "inner": {"b": None}}, sent[3].content
http = sync_client(sys.argv[1], "app.server", {"s": S()})
with Client("http://t", http_client=http) as c:
    assert c.s.q(RAW, RAW, many=[RAW, b"a"]) == ["fbff01", "fbff01", "fbff01", "61"]
    assert c.s.h(RAW, [RAW, b"a"], WHEN, WHEN) == ["fbff01", "fbff01", "61"]
    assert c.s.p(RAW) == "fbff01"
    assert c.s.m(Patch(a=None)) == "a"
assert http.get("http://t/q?value=%21&url=YQ").status_code == 400
print("PASS")
`;

describe("parameters and packaging", () => {
  it("maps bytes parameters, header dates and merge patches", async () => {
    const { outputs } = await app("fastapi").compile(BYTES);
    const ops = outputs["app/models/operations.py"];
    expect(ops).toContain("lambda: _rt.Base64Bytes");
    expect(ops).toContain("lambda: list[_rt.Base64UrlBytes]");
    expect(ops).toContain("lambda: _rt.HttpDate");
    expect(outputs["app/models/_runtime.py"]).toContain("MERGE_PATCH");
    const plain = await app("fastapi").compile("@service namespace S; model A { a?: string; } op read(): A;");
    expect(plain.outputs["app/models/_runtime.py"]).not.toContain("MERGE_PATCH");
  });

  for (const server of ["fastapi", "django"] as const) {
    it.skipIf(!pythonInterpreter())(
      `sends and receives them (${server})`,
      async () => {
        const { outputs } = await app(server).compile(BYTES);
        expect(runPython({ ...outputs, "bytes_check.py": BYTES_CHECK }, "bytes_check.py", [server])).toContain("PASS");
      },
      180000,
    );
  }

  it("emits package files on request only", async () => {
    const spec = '@service(#{ title: "Pet Shop" }) namespace S; model A { a: string; } op read(): A;';
    const options = {
      package: "shop.models",
      targets: [
        { [TARGETS.client]: { package: "shop.client", features: { http2: true } } },
        { [TARGETS.fastapi]: { package: "shop_server" } },
      ],
    };
    const off = await emitter(options).compile(spec);
    expect(off.outputs["pyproject.toml"]).toBeUndefined();
    const { outputs } = await emitter({
      ...options,
      features: { "package-files": true },
      "package-name": "pet-shop",
      "package-version": "1.2.0",
    }).compile(spec);
    const toml = outputs["pyproject.toml"];
    for (const line of [
      'name = "pet-shop"',
      'version = "1.2.0"',
      'description = "Pet Shop"',
      '"httpx[http2]>=0.28"',
      '"fastapi>=0.115"',
      'include = ["shop", "shop.*", "shop_server", "shop_server.*"]',
    ])
      expect(toml).toContain(line);
    expect(toml).not.toContain("django");
    expect(outputs["README.md"]).toContain("pip install pet-shop");
    const [, diagnostics] = await emitter({ ...options, "package-name": "bad name" }).compileAndDiagnose(spec);
    expect(diagnostics.length).toBeGreaterThan(0);
  });

  it.skipIf(!pythonInterpreter())(
    "writes a valid pyproject.toml",
    async () => {
      const { outputs } = await emitter({ features: { "package-files": true } }).compile(
        '@service(#{ title: "A \\"quoted\\" title" }) namespace S; op read(): void;',
      );
      const check =
        'import tomllib; d = tomllib.load(open("pyproject.toml", "rb")); assert d["project"]["name"] == "models" and d["project"]["version"] == "0.1.0", d; print("PASS")';
      expect(runPython({ ...outputs, "toml_check.py": check }, "toml_check.py")).toContain("PASS");
    },
    180000,
  );

  it("makes strings matching patterns", () => {
    for (const p of [
      "^[a-z]+$",
      "^\\d{3}-\\d{4}$",
      "^(foo|bar)+x?$",
      "^[^a-z]{2,4}$",
      "^[A-Z]{2}[0-9]*\\.(?:png|gif)$",
      "^a\\w\\s.$",
    ]) {
      expect(fromPattern(p, 0)).toMatch(new RegExp(p));
    }
    expect(() => fromPattern("(?=x)", 0)).toThrow();
  });
});
