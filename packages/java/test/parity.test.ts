import { describe, expect, it } from "vitest";
import { emitter, TARGETS } from "./tester.js";

describe("Java feature parity", () => {
  it("supports extra: allow, uniqueGroups, generic ObjectMapper/Gson codecs, and strict RequestConditions", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      package: "com.acme.parity.models",
      extra: "allow",
      serializer: "jackson",
      features: { "package-files": true },
      targets: [
        { [TARGETS.httpclient]: { package: "com.acme.parity.client", features: { "request-helpers": true } } },
        { [TARGETS.okhttp]: { package: "com.acme.parity.okhttp" } },
        { [TARGETS.spring]: { package: "com.acme.parity.spring", features: { mocks: true } } },
        { [TARGETS.jaxrs]: { package: "com.acme.parity.jaxrs", features: { mocks: true } } },
      ],
    }).compileAndDiagnose(`
      @service(#{ title: "Parity" })
      namespace Parity {
        model Page<T> { items: T[]; }
        model Entry { id: string; }
        namespace Cats {
          @route("/cats") interface Api {
            @get list(): Page<Entry>;
          }
        }
        namespace Dogs {
          @route("/dogs") interface Api {
            @put @route("/{id}") update(@path id: string, @header("If-Match") ifMatch?: string, @body body: Entry): Entry;
          }
        }
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);

    // extra: allow retains unknown fields
    const entry = outputs["com/acme/parity/models/Entry.java"]!;
    expect(entry).toContain("getExtraProperties()");
    expect(entry).toContain("putExtraProperty(");

    // uniqueGroups disambiguates Cats.Api and Dogs.Api
    expect(outputs["com/acme/parity/client/CatsApiClient.java"]).toBeDefined();
    expect(outputs["com/acme/parity/client/DogsApiClient.java"]).toBeDefined();

    // strict RequestConditions rejects undeclared condition headers
    const dogsClient = outputs["com/acme/parity/client/DogsApiClient.java"]!;
    expect(dogsClient).toContain("does not declare header 'If-None-Match'");
    expect(dogsClient).toContain("does not declare header 'If-Modified-Since'");

    // Generic Jackson serializer/deserializer support
    const mj = outputs["com/acme/parity/models/runtime/ModelJson.java"]!;
    expect(mj).toContain("TspGenJavaGenerics");
    expect(mj).toContain("genericCodecFor");

    // Runnable MockServer emitted for both Spring and JAX-RS
    expect(outputs["com/acme/parity/spring/ParityMockServer.java"]).toContain("public static void main(");
    expect(outputs["com/acme/parity/jaxrs/ParityMockServer.java"]).toContain("public static void main(");

    // package-files covers all 4 targets
    const gradle = outputs["build.gradle.kts"]!;
    expect(gradle).toContain("jackson-databind");
    expect(gradle).toContain("okhttp");
    expect(gradle).toContain("spring-webmvc");
    expect(gradle).toContain("jakarta.ws.rs-api");
  });

  it("emits lifecycle payload projections when features.lifecycle-models is enabled", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      package: "com.acme.lc.models",
      features: { "lifecycle-models": true },
    }).compileAndDiagnose(`
      @service
      namespace Users {
        model User {
          @visibility(Lifecycle.Read) id: int64;
          @visibility(Lifecycle.Create) password: string;
          name: string;
        }
        @route("/users")
        interface UsersOps {
          @post create(@body user: User): User;
        }
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const files = Object.keys(outputs);
    expect(files.some((f) => f.endsWith("UserCreate.java"))).toBe(true);
    expect(outputs["com/acme/lc/models/UserCreate.java"]).toContain("password");
    expect(outputs["com/acme/lc/models/UserCreate.java"]).not.toContain("getId()");
  });

  it("registers Gson TypeAdapterFactory for generic models", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      package: "com.acme.gsong.models",
      serializer: "gson",
    }).compileAndDiagnose(`
      model Box<T> { value: T; }
      model Thing { name: string; }
      @route("/box") op getBox(): Box<Thing>;
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const mj = outputs["com/acme/gsong/models/runtime/ModelJson.java"]!;
    expect(mj).toContain("registerTypeAdapterFactory");
    expect(mj).toContain("genericCodecFor");
  });
});
