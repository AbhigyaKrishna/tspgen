import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expectDiagnostics } from "@typespec/compiler/testing";
import { afterAll, describe, expect, it } from "vitest";
import { emitter } from "./tester.js";

const spec = `
  @service namespace Directory;
  @format("uuid") scalar uuid extends string;
  @format("email") scalar email extends string;
  @minLength(8) scalar shortEmail extends email;
  model Member {
    id: uuid;
    email: email;
    manager?: uuid | null;
    aliases?: email[];
    home?: url;
    contact?: shortEmail;
    plain: string;
  }
  @route("/members/{id}") op read(@path id: uuid): Member;
`;

const UUID = "6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70";
const valid = { id: UUID, email: "ada@example.com", plain: "x" };

// Inside this package so the generated zod / effect imports resolve from its node_modules.
const dir = mkdtempSync(join(resolve(import.meta.dirname, ".."), ".tmp-run-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("features.format-checks", () => {
  it("is off by default: uuid, email and url stay plain strings", async () => {
    const { outputs } = await emitter({ features: { zod: true, effect: true }, layout: "single-file" }).compile(spec);
    const types = outputs["types.ts"];
    expect(types).not.toContain("z.uuid()");
    expect(types).not.toContain("Schema.isUUID");
    expect(types).toContain("id: z.string(),");
  });

  it("checks uuid / email / url in zod and Effect schemas; TypeScript types stay string", async () => {
    const { outputs } = await emitter({
      features: { zod: true, effect: true, "format-checks": true },
      layout: "single-file",
    }).compile(spec);
    const types = outputs["types.ts"];
    expect(types).toContain("id: string;");
    expect(types).toContain("id: z.string().check(z.uuid()),");
    expect(types).toContain("email: z.string().check(z.email()),");
    expect(types).toContain("manager: z.string().check(z.uuid()).nullable().exactOptional(),");
    expect(types).toContain("aliases: z.array(z.string().check(z.email())).exactOptional(),");
    expect(types).toContain("home: z.string().check(z.url()).exactOptional(),");
    // Constraints still refine a checked string.
    expect(types).toContain("contact: z.string().check(z.email()).min(8).exactOptional(),");
    expect(types).toContain("plain: z.string(),");
    expect(types).toContain("id: Schema.mutableKey(Schema.String.check(Schema.isUUID())),");
    expect(types).toContain("Schema.String.check(Schema.isPattern(");
    expect(types).toContain('{ expected: "a URL" }');
  });

  it("rejects malformed values at runtime (zod and Effect)", async () => {
    const { outputs } = await emitter({
      features: { zod: true, effect: true, "format-checks": true },
      layout: "single-file",
    }).compile(spec);
    writeFileSync(join(dir, "types.ts"), outputs["types.ts"]);
    const { MemberSchema, MemberEffectSchema } = await import(pathToFileURL(join(dir, "types.ts")).href);
    const { Schema } = await import("effect");
    const effectOk = (value: unknown) => Schema.is(MemberEffectSchema)(value);
    const cases: [unknown, boolean][] = [
      [valid, true],
      [
        {
          ...valid,
          manager: null,
          aliases: ["b@example.org"],
          home: "https://example.com/a",
          contact: "abc@example.com",
        },
        true,
      ],
      [{ ...valid, id: "not-a-uuid" }, false],
      [{ ...valid, email: "nope" }, false],
      [{ ...valid, aliases: ["ok@example.com", "bad"] }, false],
      [{ ...valid, home: "not a url" }, false],
      [{ ...valid, contact: "a@b.io" }, false],
    ];
    for (const [value, ok] of cases) {
      expect(MemberSchema.safeParse(value).success, JSON.stringify(value)).toBe(ok);
      expect(effectOk(value), JSON.stringify(value)).toBe(ok);
    }
  });

  it("warns when neither zod nor Effect schemas are generated", async () => {
    const [, diagnostics] = await emitter({ features: { "format-checks": true } }).compileAndDiagnose(spec);
    expectDiagnostics(diagnostics, {
      code: "@abhigyakrishna/tspgen-core/unsupported-feature",
      message: "`features.format-checks` has no effect with features.zod and features.effect off.",
    });
  });
});
