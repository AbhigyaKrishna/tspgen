import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TARGETS } from "./tester.js";

const XmlTester = createTester(resolvePath(resolve(import.meta.dirname, "../../../e2e/conformance")), {
  libraries: ["@typespec/http", "@typespec/xml", "@abhigyakrishna/tspgen-core", "@abhigyakrishna/tspgen-java"],
})
  .importLibraries()
  .using("Http");

describe("Java XML support", () => {
  it("emits XmlCodec with @Xml.name, @Xml.attribute, @Xml.unwrapped, @Xml.ns and root array XML bodies", async () => {
    const [{ outputs }, diagnostics] = await XmlTester.emit("@abhigyakrishna/tspgen-java", {
      package: "com.acme.xml.models",
      targets: [
        { [TARGETS.httpclient]: { package: "com.acme.xml.client" } },
        { [TARGETS.spring]: { package: "com.acme.xml.spring" } },
      ],
    }).compileAndDiagnose(`
      @service
      namespace Library;

      @Xml.name("XmlBook")
      @Xml.ns("http://example.com/books", "bk")
      model Book {
        @Xml.attribute id: int32;
        title: string;
        @Xml.unwrapped @Xml.name("Author") authors: string[];
      }

      @route("/books")
      interface Books {
        @get read(@path id: int32): { @header contentType: "application/xml"; @body book: Book };
        @post create(@header contentType: "application/xml", @body book: Book): { @header contentType: "application/xml"; @body book: Book };
        @get @route("/all") listAll(): { @header contentType: "application/xml"; @body books: Book[] };
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const codec = outputs["com/acme/xml/models/runtime/XmlCodec.java"]!;
    expect(codec).toContain('"http://example.com/books"');
    expect(codec).toContain('"bk"');
    expect(codec).toContain('"XmlBook"');
    expect(codec).toContain('"Author"');
    expect(codec).toContain("toXmlList");
    expect(codec).toContain("fromXmlList");

    const client = outputs["com/acme/xml/client/BooksClient.java"]!;
    expect(client).toContain("XmlCodec.fromXml(");
    expect(client).toContain("XmlCodec.toXml(");
    expect(client).toContain("XmlCodec.fromXmlList(");

    const dispatcher = outputs["com/acme/xml/spring/ApiDispatcher.java"]!;
    expect(dispatcher).toContain("XmlCodec.fromXml(");
    expect(dispatcher).toContain("XmlCodec.toXmlList(");
  });

  it("warns unsupported-operation on unsupported XML shapes (unions of models, tuples)", async () => {
    const [, diagnostics] = await XmlTester.emit("@abhigyakrishna/tspgen-java", {
      package: "com.acme.badxml.models",
    }).compileAndDiagnose(`
      @service
      namespace BadXml;
      model A { a: string; }
      model B { b: string; }
      model Bad { pair: [string, int32]; }
      @route("/bad")
      interface BadOps {
        @get read(): { @header contentType: "application/xml"; @body body: Bad };
      }
    `);

    expect(diagnostics.some((d) => d.code === "@abhigyakrishna/tspgen-java/unsupported-operation")).toBe(true);
  });
});
