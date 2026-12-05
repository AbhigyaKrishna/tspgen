import { describe, expect, it } from "vitest";
import { express, petSpec } from "./tester.js";
import { typecheck } from "./typecheck.js";

describe("features.opentelemetry", () => {
  it("is off by default: routes are registered as before, no @opentelemetry/api import", async () => {
    const { outputs } = await express({}, { features: { zod: true } }).compile(petSpec);
    const all = Object.values(outputs).join("\n");
    expect(all).not.toContain("@opentelemetry/api");
    expect(all).not.toContain("serverSpan");
    expect(outputs["server/petStore.ts"]).toContain('router.get("/pets/:petId", async (req, res) => {');
  });

  it("starts a SERVER span before body parsing and runs each handler in its context", async () => {
    const { outputs } = await express({ features: { opentelemetry: true } }, { features: { zod: true } }).compile(
      petSpec,
    );
    const service = outputs["server/petStore.ts"];
    expect(service).toContain('router.get("/pets/:petId", serverSpan("/pets/{petId}"), inSpan(async (req, res) => {');
    expect(service).toContain('router.post("/pets", serverSpan("/pets"), parsers.json, inSpan(async (req, res) => {');
    expect(service).toContain("}));");
    const runtime = outputs["server/runtime.ts"];
    expect(runtime).toContain('from "@opentelemetry/api";');
    expect(runtime).toContain("export function serverSpan(route: string): RequestHandler {");
    expect(runtime).toContain("propagation.extract(context.active(), req.headers)");
    expect(runtime).toContain("kind: SpanKind.SERVER");
    expect(runtime).toContain('"http.route": route');
    expect(runtime).toContain("failSpan(res, error);");
    expect(typecheck(outputs)).toBe("");
  });

  it("type-checks with Effect schemas and without validation", async () => {
    for (const emitter of [{ features: { effect: true } }, {}]) {
      const { outputs } = await express({ features: { opentelemetry: true } }, emitter).compile(petSpec);
      expect(typecheck(outputs)).toBe("");
    }
  });
});
