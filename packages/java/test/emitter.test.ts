import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { emitter, HEADER, TARGETS } from "./tester.js";

function javacMajorVersion(): number | undefined {
  try {
    const out = execFileSync("javac", ["-version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const match = /javac\s+(\d+)/.exec(out);
    return match ? Number(match[1]) : undefined;
  } catch {
    return undefined;
  }
}

function findCachedJar(groupDir: string, jarPrefix: string): string | undefined {
  const base = join(homedir(), ".gradle/caches/modules-2/files-2.1", groupDir);
  if (!existsSync(base)) return undefined;
  const walk = (dir: string): string | undefined => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        const hit = walk(full);
        if (hit) return hit;
      } else if (
        entry.name.startsWith(jarPrefix) &&
        entry.name.endsWith(".jar") &&
        !entry.name.endsWith("-sources.jar") &&
        !entry.name.endsWith("-javadoc.jar")
      ) {
        return full;
      }
    }
    return undefined;
  };
  return walk(base);
}

describe("@abhigyakrishna/tspgen-java", () => {
  it("emits models, enums, open enums, unions, tuples, generics and Jackson runtime by default", async () => {
    const [{ outputs }, diagnostics] = await emitter({ package: "com.acme.pets.models" }).compileAndDiagnose(`
      @service(#{ title: "Pets" })
      namespace PetStore {
        enum Species { dog: "dog", cat: "cat" }
        enum Priority { low: 1, high: 2 }
        union Color { red: "red", blue: "blue", string }
        model Page<T> { items: T[]; total: int64; }
        @discriminator("kind")
        model Animal { kind: string; name: string; }
        model Dog extends Animal { kind: "dog"; bark: boolean = true; }
        model Cat extends Animal { kind: "cat"; lives: int32 = 9; }
        @discriminated
        union EventPayload { created: Dog, removed: Cat }
        union IdOrName { string, int64 }
        model Pet {
          id: int64;
          @encodedName("application/json", "display_name")
          @minLength(1) @maxLength(64)
          name: string;
          species: Species;
          priority?: Priority;
          color?: Color;
          coords?: [float64, float64];
          idOrName?: IdOrName;
          ...Record<string>;
        }
        @route("/pets")
        interface Pets {
          @get list(): Page<Pet>;
          @post create(@body pet: Pet): { @statusCode _: 201; @body pet: Pet };
        }
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const files = Object.keys(outputs);
    expect(files).toContain("com/acme/pets/models/Pet.java");
    expect(files).toContain("com/acme/pets/models/Species.java");
    expect(files).toContain("com/acme/pets/models/Priority.java");
    expect(files).toContain("com/acme/pets/models/Color.java");
    expect(files).toContain("com/acme/pets/models/Page.java");
    expect(files).toContain("com/acme/pets/models/Animal.java");
    expect(files).toContain("com/acme/pets/models/Dog.java");
    expect(files).toContain("com/acme/pets/models/EventPayload.java");
    expect(files).toContain("com/acme/pets/models/IdOrName.java");
    expect(files).toContain("com/acme/pets/models/runtime/ModelJson.java");
    expect(files).toContain("com/acme/pets/models/runtime/ApiHttp.java");

    expect(outputs["com/acme/pets/models/Pet.java"]).toContain(HEADER);
    expect(outputs["com/acme/pets/models/Pet.java"]).toContain('"display_name"');
    expect(outputs["com/acme/pets/models/Pet.java"]).toContain("checkMinLength");
    expect(outputs["com/acme/pets/models/Pet.java"]).toContain("additionalProperties");
    expect(outputs["com/acme/pets/models/Animal.java"]).toContain("public sealed interface Animal permits");
    expect(outputs["com/acme/pets/models/Dog.java"]).toContain(
      "public final class Dog implements com.acme.pets.models.Animal",
    );
    expect(outputs["com/acme/pets/models/EventPayload.java"]).toContain("public sealed interface EventPayload permits");
    expect(outputs["com/acme/pets/models/runtime/ModelJson.java"]).toContain(
      "com.fasterxml.jackson.databind.ObjectMapper",
    );
  });

  it("supports opt-in java-version (11, 17, 21) and serializer (jackson, gson)", async () => {
    const spec = `
      @discriminator("kind")
      model Shape { kind: string; }
      model Circle extends Shape { kind: "circle"; radius: float64; }
      model Pair { items: [string, int32]; }
    `;
    const [r11, d11] = await emitter({
      package: "app.v11",
      "java-version": "11",
      serializer: "gson",
    }).compileAndDiagnose(spec);
    expect(d11.filter((d) => d.severity === "error")).toEqual([]);
    expect(r11.outputs["app/v11/Shape.java"]).not.toContain("sealed ");
    expect(r11.outputs["app/v11/Shape.java"]).toContain("public interface Shape");
    expect(r11.outputs["app/v11/runtime/SseEvent.java"]).toContain("public final class SseEvent");
    expect(r11.outputs["app/v11/runtime/ModelJson.java"]).toContain("com.google.gson.Gson");
    expect(r11.outputs["app/v11/runtime/ModelJson.java"]).not.toContain("fasterxml");

    const [r21, d21] = await emitter({
      package: "app.v21",
      "java-version": "21",
      serializer: "jackson",
      features: { "package-files": true },
    }).compileAndDiagnose(spec);
    expect(d21.filter((d) => d.severity === "error")).toEqual([]);
    expect(r21.outputs["app/v21/Shape.java"]).toContain("public sealed interface Shape permits");
    expect(r21.outputs["app/v21/runtime/SseEvent.java"]).toContain("public record SseEvent");
    expect(r21.outputs["build.gradle.kts"]).toContain("JavaLanguageVersion.of(21)");
    expect(r21.outputs["build.gradle.kts"]).toContain("jackson-databind");
  });

  it("supports @Java decorators, optional-presence, enum-unknown, uuid: java, extra: forbid and XML", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      package: "com.acme.custom",
      uuid: "java",
      extra: "forbid",
      features: { "optional-presence": true, "enum-unknown": true },
    }).compileAndDiagnose(`
      @format("uuid") scalar uuid extends string;
      enum Mode { fast: "fast", slow: "slow" }
      @Java.name("CustomItem")
      @Java.annotate("@java.lang.SuppressWarnings(\\"unused\\")")
      model Item {
        id: uuid;
        mode: Mode;
        note?: string | null;
      }
      @encodedName("application/xml", "XmlBook")
      model Book {
        id: int32;
        title: string;
        authors: string[];
      }
      @route("/books")
      interface Books {
        @get read(): { @header contentType: "application/xml"; @body book: Book };
      }
    `);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const item = outputs["com/acme/custom/CustomItem.java"];
    expect(item).toContain('@java.lang.SuppressWarnings("unused")');
    expect(item).toContain("private java.util.UUID id;");
    expect(item).toContain("OptionalValue<java.lang.String> note");
    expect(item).toContain("Unknown property");
    expect(outputs["com/acme/custom/Mode.java"]).toContain("public boolean isUnknown()");
    expect(outputs["com/acme/custom/runtime/XmlCodec.java"]).toContain('"XmlBook"');
  });

  it("handles java.lang-colliding model names and namespace disambiguation", async () => {
    const [{ outputs }, diagnostics] = await emitter({ package: "com.acme.clash" }).compileAndDiagnose(`
      namespace MyApi {
        model Error { message: string; }
        model Record { id: string; }
        namespace Cats { model Info { meow: boolean; } }
        namespace Dogs { model Info { bark: boolean; } }
      }
    `);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(Object.keys(outputs)).toContain("com/acme/clash/Error.java");
    expect(Object.keys(outputs)).toContain("com/acme/clash/Record.java");
    expect(Object.keys(outputs)).toContain("com/acme/clash/CatsInfo.java");
    expect(Object.keys(outputs)).toContain("com/acme/clash/DogsInfo.java");
  });

  it("reports invalid-package and unsupported-encoding diagnostics", async () => {
    const [, badPkgDiag] = await emitter({ package: "com.123.class" }).compileAndDiagnose(`model A { x: string; }`);
    expect(badPkgDiag.some((d) => d.code === "@abhigyakrishna/tspgen-java/invalid-package")).toBe(true);

    const [, badEncDiag] = await emitter({ package: "com.acme.enc" }).compileAndDiagnose(`
      model Enc { @encode("customMagic", string) v: utcDateTime; }
    `);
    expect(badEncDiag.some((d) => d.code.endsWith("/unsupported-encoding"))).toBe(true);
  });

  it("compiles generated Gson models + JDK HttpClient with real javac on Java 11, 17, and 21", async () => {
    const gsonJar = findCachedJar("com.google.code.gson", "gson-");
    if (!gsonJar) return;

    const spec = `
      @service(#{ title: "CompileCheck" })
      namespace Check {
        enum Kind { a: "a", b: "b" }
        union OpenKind { a: "a", string }
        @discriminator("type")
        model Base { type: string; id: int64; }
        model Leaf extends Base { type: "leaf"; label: string; }
        model Page<T> { items: T[]; nextLink?: string; }
        model Error { code: int32; message: string; }
        model Widget {
          id: int64;
          @encode(string) bigId: int64;
          price: decimal;
          createdAt: utcDateTime;
          tags: string[];
          meta?: Record<int32>;
          pair?: [string, int32];
          kind: Kind;
          openKind: OpenKind;
          base?: Base;
        }
        @route("/widgets")
        interface Widgets {
          @get list(@query limit?: int32): Page<Widget>;
          @post create(@body w: Widget): Widget | Error;
        }
      }
    `;

    const hostJdk = javacMajorVersion();
    for (const ver of ["11", "17", "21"] as const) {
      const [{ outputs }, diagnostics] = await emitter({
        package: `com.acme.v${ver}.models`,
        "java-version": ver,
        serializer: "gson",
        targets: [
          {
            [TARGETS.httpclient]: {
              package: `com.acme.v${ver}.client`,
              features: { retry: true, "head-as-boolean": true },
            },
          },
        ],
      }).compileAndDiagnose(spec);
      expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      if (hostJdk === undefined || Number(ver) > hostJdk) continue;

      const dir = mkdtempSync(join(tmpdir(), `tspgen-java-v${ver}-`));
      try {
        const srcDir = join(dir, "src");
        const outDir = join(dir, "classes");
        mkdirSync(outDir, { recursive: true });
        const javaFiles: string[] = [];
        for (const [rel, content] of Object.entries(outputs)) {
          if (!rel.endsWith(".java")) continue;
          const full = join(srcDir, rel);
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, content, "utf8");
          javaFiles.push(full);
        }
        execFileSync("javac", ["--release", ver, "-cp", gsonJar, "-d", outDir, ...javaFiles], { stdio: "pipe" });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});
