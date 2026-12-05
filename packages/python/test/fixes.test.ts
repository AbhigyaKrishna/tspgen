import { describe, expect, it } from "vitest";
import { pythonInterpreter, runPython } from "./python.js";
import { app } from "./tester.js";

const SPEC = `
  @service @useAuth(Headers) namespace S;
  model Headers is ApiKeyAuth<ApiKeyLocation.header, "X-Key">;
  model G { v: string; }
  namespace V1 { @route("/v1/pets") interface Pets { @get list(): G; } }
  namespace V2 { @route("/v2/pets") interface Pets { @get list(): G; @post create(): G; } }
  model When { at: utcDateTime; off: offsetDateTime; d: duration; }
  model Shadow { str?: string; list?: string[]; int: int32; float?: float64; bool?: boolean; dict?: Record<string>; }
  union Json { string, int32, boolean, Json[], Record<Json> }
  union A { int32, B[] }
  union B { string, A[] }
  model Holder { j: Json; a?: A; }
  model Enc { @encode("string") a: int8; @encode("string") b: uint32; c: int8; @encode("string") @minValue(1) d: int32; }
  @discriminator("sub") model Fish { sub: string; }
  model Shark extends Fish { sub: "shark"; }
  model Tuna extends Fish { sub: "tuna"; }
  model Bird { wings: int32; }
  @discriminated(#{ envelope: "none" }) union U { fish: Fish, bird: Bird }
  model Clash { fooBar: string; foo_bar?: string; }
  @route("/things") op things(@body body: When): Holder | Shadow | Enc | U | Clash;
`;

describe("Python emitter fixes", () => {
  it("keeps names unique and maps scalars, recursive unions and wrapper bases", async () => {
    const { outputs } = await app("fastapi").compile(SPEC);
    const models = outputs["app/models/models.py"];
    const client = outputs["app/client/client.py"];
    expect(client).toContain("class PetsOperations:");
    expect(client).toContain("class Pets2Operations:");
    expect(client).toContain("self.pets2 = Pets2Operations(self._transport)");
    expect(client).toMatch(/headers2: /);
    expect(outputs["app/server/routes.py"]).toContain("from .service import SService, PetsService, Pets2Service");
    expect(models).toContain("    off: _p.AwareDatetime");
    expect(models).toContain('    str_: str | None = _p.Field(default=None, alias="str")');
    expect(models).toContain("import typing_extensions as _te");
    expect(models).toContain(
      'Json = _te.TypeAliasType("Json", _t.Union[str, _rt.Int32, bool, list["Json"], dict[str, "Json"]])',
    );
    expect(models).toContain("    a: _t.Annotated[_rt.IntString, _at.Ge(-(2**7)), _at.Le(2**7 - 1)]");
    expect(models).toContain("class UFish(Fish):");
    expect(models).toContain('    foo_bar2: str = _p.Field(alias="fooBar")');
    expect(models).toContain("    foo_bar: str | None = None");
  });

  it.skipIf(!pythonInterpreter())(
    "generated code imports and behaves",
    async () => {
      const { outputs } = await app("fastapi").compile(SPEC);
      expect(runPython(outputs, "fixes_check.py")).toContain("PASS");
      const django = await app("django").compile(SPEC);
      expect(django.outputs["app/server/urls.py"] ?? Object.values(django.outputs).join("")).toContain("Pets2Service");
    },
    180000,
  );
});
