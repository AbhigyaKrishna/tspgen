import { describe, expect, it } from "vitest";
import { pythonInterpreter, runPython } from "./python.js";
import { emitter, TARGETS } from "./tester.js";

const SPEC = `
  using TypeSpec.Versioning;
  @service @versioned(Versions) namespace S;
  enum Versions { v1, \`2024-01\`: "2024-01" }
  model Pet { id: int32; @added(Versions.\`2024-01\`) name: string; }
  @get @route("/pet") op pet(): Pet;
  @added(Versions.\`2024-01\`) @get @route("/new") op fresh(): Pet;
`;

const TARGET_LIST = [
  { [TARGETS.client]: { package: "app.client" } },
  { [TARGETS.fastapi]: { package: "app.fast", features: { mocks: true } } },
  { [TARGETS.django]: { package: "app.dj", features: { mocks: true } } },
];

const CHECK = `
import importlib, sys
sys.path[:0] = ["v1", "2024-01"]
import httpx
from fastapi.testclient import TestClient
import django
from django.conf import settings
settings.configure(ROOT_URLCONF="both_urls", ALLOWED_HOSTS=["*"], SECRET_KEY="x", MIDDLEWARE=[])
django.setup()
from django.urls import include, path
from app import models_v1, models_v2024_01, client_v1, client_v2024_01
assert list(models_v1.Pet.model_fields) == ["id"] and list(models_v2024_01.Pet.model_fields) == ["id", "name"]
both = type(sys)("both_urls")
both.urlpatterns = []
for version in ("v1", "v2024_01"):
    mocks = importlib.import_module(f"app.dj_{version}.mocks")
    urls = importlib.import_module(f"app.dj_{version}.urls")
    both.urlpatterns.append(path(version + "/", include((urls.urlpatterns(**mocks.mock_services()), version))))
sys.modules["both_urls"] = both
from django.core.wsgi import get_wsgi_application
wsgi = httpx.Client(transport=httpx.WSGITransport(app=get_wsgi_application()))
for version, models, client in (("v1", models_v1, client_v1), ("v2024_01", models_v2024_01, client_v2024_01)):
    app = importlib.import_module(f"app.fast_{version}.__main__").app
    for base, http in (("http://t", TestClient(app)), ("http://t/" + version, wsgi)):
        c = client.Client(base, http_client=http)
        assert isinstance(c.s.pet(), models.Pet)
        assert hasattr(c.s, "fresh") == (version != "v1")
print("PASS")
`;

describe("every version at once", () => {
  it("names packages after their version only when every version is generated", async () => {
    const all = (
      await emitter({
        package: "app.models",
        version: "all",
        features: { "package-files": true },
        "package-name": "pets",
        targets: TARGET_LIST,
      }).compile(SPEC)
    ).outputs;
    expect(Object.keys(all)).toEqual(
      expect.arrayContaining([
        "v1/app/models_v1/models.py",
        "2024-01/app/models_v2024_01/models.py",
        "v1/app/client_v1/client.py",
        "2024-01/app/fast_v2024_01/routes.py",
        "v1/app/dj_v1/urls.py",
      ]),
    );
    expect(all["v1/pyproject.toml"]).toContain('name = "pets-v1"');
    expect(all["2024-01/README.md"]).toContain("app.client_v2024_01");
    const one = (await emitter({ package: "app.models", version: "v1", targets: TARGET_LIST }).compile(SPEC)).outputs;
    expect(one["app/models/models.py"]).toBeDefined();
    expect(Object.keys(one).some((p) => p.includes("_v1"))).toBe(false);
  });

  it.skipIf(!pythonInterpreter())(
    "imports and serves two versions in one process",
    async () => {
      const { outputs } = await emitter({ package: "app.models", version: "all", targets: TARGET_LIST }).compile(SPEC);
      expect(runPython({ ...outputs, "versions_check.py": CHECK }, "versions_check.py")).toContain("PASS");
    },
    180000,
  );
});

describe("version names", () => {
  const spec = (...names: string[]) => `
    using TypeSpec.Versioning;
    @service @versioned(Versions) namespace S;
    enum Versions { ${names.map((n, i) => `\`${n}\`: "${i}"`).join(", ")} }
    op ping(): void;
  `;
  const diagnose = async (version: string, ...names: string[]) =>
    (await emitter({ version, targets: TARGET_LIST }).compileAndDiagnose(spec(...names)))[1].filter((d) =>
      d.code.endsWith("/duplicate-version"),
    );

  it("reports two versions with one Python name", async () => {
    for (const [first, second, name] of [
      ["1.0", "v1.0", "v1_0"],
      ["fooBar", "foo-bar", "foo_bar"],
    ] as const) {
      const found = await diagnose("all", first, second);
      expect(found.map((d) => [d.severity, d.message])).toEqual([
        [
          "error",
          `Versions '${first}' and '${second}' both become '${name}' in Python package names; rename one, or generate a single version.`,
        ],
      ]);
    }
  });

  it("accepts distinct names, and any names when one version is generated", async () => {
    expect(await diagnose("all", "1.0", "2.0")).toEqual([]);
    expect(await diagnose("1.0", "1.0", "v1.0")).toEqual([]);
  });
});

describe("same-named types", () => {
  const SAME = `
    @service namespace S;
    namespace A { model Cat { a: string; } @discriminated(#{ envelope: "none" }) union Pet { cat: Cat, other: Alone } }
    namespace B { model Cat { b: string; } @discriminated(#{ envelope: "none" }) union Pet { cat: Cat, other: Alone } }
    model Alone { x: string; }
    @get @route("/a") op a(): A.Pet;
    @get @route("/b") op b(): B.Pet;
    @get @route("/c") op c(): A.Cat;
  `;

  it("qualifies only the colliding names", async () => {
    const { outputs } = await emitter().compile(SAME);
    const models = outputs["models/models.py"];
    for (const name of ["ACat", "BCat", "APetCat", "BPetCat", "Alone"]) expect(models).toContain(`class ${name}(`);
    for (const name of ["APet", "BPet"]) expect(models).toMatch(new RegExp(`^${name}\\b`, "m"));
    expect(models).not.toMatch(/class Cat\(|SAlone/);
  });

  it.skipIf(!pythonInterpreter())(
    "keeps them apart at runtime",
    async () => {
      const { outputs } = await emitter().compile(SAME);
      const check =
        'import pydantic, models\nfrom models import operations as o\nv = pydantic.TypeAdapter(models.BPet).validate_python({"kind": "cat", "b": "x"})\nassert isinstance(v, models.BCat) and not isinstance(v, models.ACat), v\nprint("PASS")';
      expect(runPython({ ...outputs, "same_check.py": check }, "same_check.py")).toContain("PASS");
    },
    180000,
  );

  it("still reports names no namespace tells apart", async () => {
    const [, diagnostics] = await emitter().compileAndDiagnose(
      '@service namespace S; model Cat { a: string; } model cat { b: string; } op a(): Cat; @route("/b") op b(): cat;',
    );
    expect(diagnostics.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-python/duplicate-name");
  });
});
