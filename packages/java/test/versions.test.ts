import { describe, expect, it } from "vitest";
import { emitter, TARGETS } from "./tester.js";

const VERSIONED_SPEC = `
  using Versioning;

  @service(#{ title: "Catalog" })
  @versioned(Versions)
  namespace Catalog {
    enum Versions {
      v1: "2024-01-01",
      v2: "2024-06-01",
    }
    model Item {
      id: int64;
      @renamedFrom(Versions.v2, "label") title: string;
      @added(Versions.v2) tag?: string;
    }
    @route("/items")
    interface Items {
      @get list(): Item[];
    }
  }
`;

describe("Java versioning", () => {
  it("generates version: all into separate versioned directories and Java packages", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      package: "com.acme.catalog.models",
      version: "all",
      targets: [
        {
          [TARGETS.httpclient]: {
            package: "com.acme.catalog.client",
            "api-version": { in: "header", name: "X-Api-Version" },
          },
        },
        {
          [TARGETS.spring]: {
            package: "com.acme.catalog.spring",
            "api-version": { in: "header", name: "X-Api-Version" },
          },
        },
      ],
    }).compileAndDiagnose(VERSIONED_SPEC);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const files = Object.keys(outputs);
    expect(files).toContain("v1/com/acme/catalog/models/v1/Item.java");
    expect(files).toContain("v2/com/acme/catalog/models/v2/Item.java");
    expect(files).toContain("v1/com/acme/catalog/models/v1/ApiVersion.java");
    expect(files).toContain("v2/com/acme/catalog/models/v2/ApiVersion.java");
    expect(files).toContain("v1/com/acme/catalog/client/v1/CatalogClient.java");
    expect(files).toContain("v2/com/acme/catalog/client/v2/CatalogClient.java");
    expect(files).toContain("v1/com/acme/catalog/spring/v1/ApiDispatcher.java");
    expect(files).toContain("v2/com/acme/catalog/spring/v2/ApiDispatcher.java");

    expect(outputs["v1/com/acme/catalog/models/v1/Item.java"]).toContain("getLabel()");
    expect(outputs["v2/com/acme/catalog/models/v2/Item.java"]).toContain("getTitle()");
    expect(outputs["v2/com/acme/catalog/models/v2/Item.java"]).toContain("getTag()");
    expect(outputs["v1/com/acme/catalog/models/v1/ApiVersion.java"]).toContain('"2024-01-01"');
    expect(outputs["v2/com/acme/catalog/models/v2/ApiVersion.java"]).toContain('"2024-06-01"');
  });

  it("supports query-based api-version option", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      package: "com.acme.qver.models",
      version: "2024-06-01",
      targets: [
        { [TARGETS.okhttp]: { package: "com.acme.qver.okhttp", "api-version": { in: "query", name: "api-version" } } },
        { [TARGETS.jaxrs]: { package: "com.acme.qver.jaxrs", "api-version": { in: "query", name: "api-version" } } },
      ],
    }).compileAndDiagnose(VERSIONED_SPEC);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(outputs["com/acme/qver/okhttp/ItemsClient.java"]).toContain('"api-version", client.apiVersion');
    expect(outputs["com/acme/qver/jaxrs/ApiDispatcher.java"]).toContain('query.containsKey("api-version")');
  });
});
