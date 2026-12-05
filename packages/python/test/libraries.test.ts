import { describe, expect, it } from "vitest";
import { emitter, TARGETS } from "./tester.js";

const spec = `
  @service namespace S;
  @format("uuid") scalar uuid extends string;
  @format("email") scalar email extends string;
  model Member { id: uuid; email: email; aliases?: email[]; team: uuid = "6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70"; }
  @get @route("/members/{id}") op read(@path id: uuid): Member;
`;

const allTargets = (features: Record<string, unknown> = {}) => [
  { [TARGETS.client]: { features } },
  { [TARGETS.fastapi]: { package: "fastapi_server", features } },
  { [TARGETS.django]: { package: "django_server", features } },
];

describe("optional libraries", () => {
  it("keeps uuid and email scalars as str by default", async () => {
    const { outputs } = await emitter({ targets: allTargets() }).compile(spec);
    const models = outputs["models/models.py"];
    expect(models).toContain("    id: str\n");
    expect(models).toContain("    email: str\n");
    expect(models).not.toContain("_p.EmailStr");
    expect(outputs["client/_transport.py"]).not.toContain("opentelemetry");
    expect(outputs["client/_transport.py"]).toContain("_default_client(httpx.Client(timeout=timeout))");
    expect(outputs["fastapi_server/routes.py"]).not.toContain("opentelemetry");
    expect(outputs["django_server/_views.py"]).not.toContain("opentelemetry");
  });

  it("maps uuid to uuid.UUID and email to pydantic.EmailStr", async () => {
    const { outputs } = await emitter({ uuid: "uuid", email: "email-validator", targets: allTargets() }).compile(spec);
    const models = outputs["models/models.py"];
    expect(models).toContain("import uuid as _uuid");
    expect(models).toContain("    id: _uuid.UUID\n");
    expect(models).toContain("    email: _p.EmailStr\n");
    expect(models).toContain("    aliases: list[_p.EmailStr] | None = None");
    expect(models).toContain(
      'team: _uuid.UUID = _p.Field(default="6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70", validate_default=True)',
    );
    expect(outputs["models/operations.py"]).toContain("import uuid as _uuid");
    expect(outputs["client/client.py"]).toContain("def read(self, id: _uuid.UUID) -> _m.Member:");
    expect(outputs["fastapi_server/service.py"]).toContain("id: _uuid.UUID");
  });

  it("rejects unknown library choices", async () => {
    const [, diagnostics] = await emitter({ uuid: "google" }).compileAndDiagnose(spec);
    expect(diagnostics.length).toBeGreaterThan(0);
  });

  it("instruments clients and servers with OpenTelemetry and enables HTTP/2 on request", async () => {
    const { outputs } = await emitter({
      targets: [
        { [TARGETS.client]: { features: { opentelemetry: true, http2: true } } },
        { [TARGETS.fastapi]: { package: "fastapi_server", features: { opentelemetry: true } } },
        { [TARGETS.django]: { package: "django_server", features: { opentelemetry: true } } },
      ],
    }).compile(spec);
    const transport = outputs["client/_transport.py"];
    expect(transport).toContain("from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor");
    expect(transport).toContain("    HTTPXClientInstrumentor.instrument_client(client)");
    expect(transport).toContain("_default_client(httpx.Client(timeout=timeout, http2=True))");
    expect(transport).toContain("_default_client(httpx.AsyncClient(timeout=timeout, http2=True))");
    const routes = outputs["fastapi_server/routes.py"];
    expect(routes).toContain("from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor");
    expect(routes).toContain("    FastAPIInstrumentor.instrument_app(app)");
    const views = outputs["django_server/_views.py"];
    expect(views).toContain("from opentelemetry import trace as _trace");
    expect(views).toContain("return csrf_exempt(_traced(route, methods, handle))");
  });

  it("rejects unknown target features", async () => {
    const [, diagnostics] = await emitter({
      targets: [{ [TARGETS.fastapi]: { features: { http2: true } } }],
    }).compileAndDiagnose(spec);
    expect(diagnostics.length).toBeGreaterThan(0);
  });
});
