import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FEATURES_SPEC, pythonInterpreter, runPython } from "./python.js";
import { emitter, HEADER, source, Tester } from "./tester.js";

const features = source(readFileSync(FEATURES_SPEC, "utf8"));

describe("Python models", () => {
  it("emits pydantic models, the runtime, the HTTP layer and operations", async () => {
    const { outputs } = await emitter({ package: "petstore.models" }).compile(features);
    const models = outputs["petstore/models/models.py"];
    expect(models.startsWith(HEADER)).toBe(true);
    expect(models).toContain("class Species(str, _enum.Enum):");
    expect(models).toContain('    BIRD = "parrot"');
    expect(models).toContain("class Pet(_rt.Model):");
    expect(models).toContain("    id: _t.Annotated[_rt.Int64, _at.Ge(1)]");
    expect(models).toContain("    price: _rt.JsonDecimal | None = _p.Field(default=1.25, validate_default=True)");
    expect(models).toContain('    kind: _t.Literal["ball"] = "ball"');
    expect(models).toContain('AnyToy = _t.Annotated[_t.Union[Ball, Kite], _p.Discriminator("kind")]');
    expect(models).toContain("class Page(_rt.Model, _t.Generic[T]):");
    expect(models).toContain("    __pydantic_extra__: dict[str, str] = _p.Field(init=False)");
    expect(models).toContain('Sort = _t.Union[_t.Literal["newest"], _rt.Int32]');
    expect(outputs["petstore/models/operations.py"]).toContain("PETS_READ = _api.OperationSpec(");
    expect(outputs["petstore/models/api.py"]).toContain("class OperationSpec:");
    expect(outputs["petstore/models/_runtime.py"]).toContain("class Model(_p.BaseModel):");
    expect(outputs["petstore/models/py.typed"]).toBe("");
    expect(outputs["petstore/__init__.py"]).toBeUndefined();
  });

  it("maps encodings, aliases, keywords and docs", async () => {
    const { outputs } = await emitter().compile(`
      @service namespace S;
      /** A thing. */
      model Thing {
        /** The class. */
        @encodedName("application/json", "class") klass: string;
        from: string;
        @encode(DateTimeKnownEncoding.rfc7231) seen: utcDateTime;
        @encode(DateTimeKnownEncoding.unixTimestamp, int64) stamp: utcDateTime;
        @encode("seconds", int32) ttl: duration;
        @encode(string) big: int64;
        data: bytes;
        @encode(BytesKnownEncoding.base64url) url: bytes;
        @pattern("^[a-z]+$") slug?: string;
        point: [float64, float64];
        maybe?: string | null;
        #deprecated "use klass"
        old?: string;
      }
    `);
    const models = outputs["models/models.py"];
    expect(models).toContain('    """A thing."""');
    expect(models).toContain('    klass: str = _p.Field(alias="class", description="The class.")');
    expect(models).toContain('    from_: str = _p.Field(alias="from")');
    expect(models).toContain("    seen: _rt.HttpDate");
    expect(models).toContain("    stamp: _rt.UnixTimestamp");
    expect(models).toContain("    ttl: _rt.DurationSecondsInt");
    expect(models).toContain("    big: _t.Annotated[_rt.IntString, _at.Ge(-(2**63)), _at.Le(2**63 - 1)]");
    expect(models).toContain("    data: _rt.Base64Bytes");
    expect(models).toContain("    url: _rt.Base64UrlBytes");
    expect(models).toContain('_rt.pattern("^[a-z]+$")');
    expect(models).toContain("ThingPoint = tuple[float, float]");
    expect(models).toContain('{"slug": False, "maybe": True, "old": False}');
    expect(models).toContain('deprecated="use klass"');
  });

  it("honours features.docs, enum-unknown and @meta overrides", async () => {
    const { outputs } = await emitter({ features: { docs: false, "enum-unknown": true } }).compile(`
      @service namespace S;
      /** Hidden. */ enum Color { red, green }
      @TspGen.meta("python", #{ features: #{ docs: true } }) /** Shown. */ model Shown { c: Color; }
    `);
    const models = outputs["models/models.py"];
    expect(models).not.toContain("Hidden.");
    expect(models).toContain("Shown.");
    expect(models).toContain("return _rt.unknown_member(cls, value)");
  });

  it("dispatches nested discriminator hierarchies level by level", async () => {
    const { outputs } = await emitter().compile(`
      @service namespace S;
      @discriminator("kind") model Toy { kind: string; }
      @discriminator("size") model Ball extends Toy { kind: "ball"; size: string; }
      model Small extends Ball { size: "small"; }
      model Big extends Ball { size: "big"; }
      model Kite extends Toy { kind: "kite"; }
    `);
    const models = outputs["models/models.py"];
    expect(models).toContain('AnyBall = _t.Annotated[_t.Union[Small, Big], _p.Discriminator("size")]');
    expect(models).toContain('AnyToy = _t.Annotated[_t.Union[AnyBall, Kite], _p.Discriminator("kind")]');
  });

  it("reports invalid packages and skips unsupported operations", async () => {
    const [, invalid] = await emitter({ package: "bad-name" }).compileAndDiagnose(
      "@service namespace S; model A { a: string; }",
    );
    expect(invalid.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-python/invalid-package");
    const [{ outputs }, diagnostics] = await emitter().compileAndDiagnose(`
      @service namespace S;
      model A { a: string; }
      @route("/a") op read(@query data: unknown): A;
      @route("/b") op ok(): A;
    `);
    expect(diagnostics.map((d) => d.code)).toContain("@abhigyakrishna/tspgen-python/unsupported-operation");
    expect(outputs["models/operations.py"]).toContain("OK = _api.OperationSpec(");
    expect(outputs["models/operations.py"]).not.toContain("READ = ");
  });

  it("writes models into dotted packages without parent __init__ files", async () => {
    const { outputs } = await emitter({ package: "acme.pets.models", features: { "py-typed": false } }).compile(
      "@service namespace S; model A { a: string; }",
    );
    expect(outputs["acme/pets/models/__init__.py"]).toContain("from .models import *");
    expect(outputs["acme/__init__.py"]).toBeUndefined();
    expect(outputs["acme/pets/models/py.typed"]).toBeUndefined();
  });

  it.skipIf(!pythonInterpreter())(
    "generated models validate and serialize with pydantic",
    async () => {
      const { outputs } = await emitter({ package: "app.models" }).compile(features);
      expect(runPython(outputs, "models_check.py")).toContain("PASS");
    },
    180000,
  );

  it.skipIf(!pythonInterpreter())(
    "generated runtime rejects hostile input cleanly",
    async () => {
      const { outputs } = await Tester.import("@typespec/http/streams").emit("@abhigyakrishna/tspgen-python", {
        package: "app.models",
      }).compile(`
      @service namespace Aud;
      model Thing {
        name: string;
        @encode(DateTimeKnownEncoding.unixTimestamp, int64) ts?: utcDateTime;
        @encode("seconds", int64) dur?: duration;
        @encode("base64url") raw?: bytes;
      }
      @route("/t") interface Things {
        @post create(@body body: Thing): Thing;
        @get @route("/q") query(@query d: decimal): void;
        @get @route("/p/{id}") byId(@path id: string): Thing;
        @post @route("/ingest") ingest(...Http.Streams.JsonlStream<Thing>): void;
      }
    `);
      expect(runPython(outputs, "runtime_hardening.py")).toContain("PASS");
    },
    180000,
  );
});
