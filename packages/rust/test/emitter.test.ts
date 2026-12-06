import { describe, expect, it } from "vitest";
import { emitter, HEADER, TARGETS } from "./tester.js";

describe("@tspgen/rust", () => {
  it("emits structs, enums, open enums, unions, tuples, generics, and runtime", async () => {
    const [{ outputs }, diagnostics] = await emitter({ module: "pets::models" }).compileAndDiagnose(`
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
    expect(files).toContain("pets/models/mod.rs");
    expect(files).toContain("pets/models/types.rs");
    expect(files).toContain("pets/models/runtime/mod.rs");
    expect(files).toContain("pets/models/runtime/error.rs");
    expect(files).toContain("pets/models/runtime/numbers.rs");
    expect(files).toContain("pets/models/runtime/http.rs");
    expect(files).toContain("pets/models/runtime/optional.rs");

    const typesRs = outputs["pets/models/types.rs"];
    expect(typesRs).toContain(HEADER);
    expect(typesRs).toContain("pub enum Species");
    expect(typesRs).toContain("pub enum Priority");
    expect(typesRs).toContain("pub struct Color(pub ::std::string::String)");
    expect(typesRs).toContain("pub struct Page<T>");
    expect(typesRs).toContain("pub enum Animal");
    expect(typesRs).toContain("pub struct Dog");
    expect(typesRs).toContain("pub struct Cat");
    expect(typesRs).toContain("pub enum EventPayload");
    expect(typesRs).toContain("pub enum IdOrName");
    expect(typesRs).toContain("pub struct Pet");
    expect(typesRs).toContain('"display_name"');
    expect(typesRs).toContain("additional_properties");
    expect(typesRs).toContain("length must be >= 1");
  });

  it("boxes direct recursive and mutually recursive struct fields to avoid infinite size", async () => {
    const [{ outputs }, diagnostics] = await emitter().compileAndDiagnose(`
      model Node {
        value: string;
        next?: Node;
        children: Node[];
      }
      model Left { right?: Right; }
      model Right { left?: Left; }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const typesRs = outputs["models/types.rs"];
    expect(typesRs).toContain("pub next: ::std::option::Option<::std::boxed::Box<self::Node>>");
    // Vec<Node> is already heap-allocated so it must NOT be boxed
    expect(typesRs).toContain("pub children: ::std::vec::Vec<self::Node>");
    expect(typesRs).toContain("pub right: ::std::option::Option<::std::boxed::Box<self::Right>>");
    expect(typesRs).toContain("pub left: ::std::option::Option<::std::boxed::Box<self::Left>>");
  });

  it("supports @Rust decorators, exact numbers, wire encodings, optional-presence, and enum-unknown", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      extra: "forbid",
      uuid: "uuid",
      "date-time": "chrono",
      features: { "enum-unknown": true, "optional-presence": true, "package-files": true },
      "crate-name": "acme_models",
      edition: "2024",
    }).compileAndDiagnose(`
      @format("uuid") scalar Uuid extends string;

      @Rust.derive("Eq")
      @Rust.attr("#[allow(clippy::all)]")
      enum Status { active: "active", inactive: "inactive" }

      @Rust.name("CustomRecord")
      model RawRecord {
        id: Uuid;
        createdAt: utcDateTime;
        @encode(string) big: int64;
        exactInt: integer;
        exactDec: decimal;
        @encode("base64url") token: bytes;
        note?: string | null;
        @Rust.name("kind_field")
        type: string;
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const typesRs = outputs["models/types.rs"];
    expect(typesRs).toContain("Unknown(::std::string::String)");
    expect(typesRs).toContain("pub struct CustomRecord");
    expect(typesRs).toContain("::uuid::Uuid");
    expect(typesRs).toContain("::chrono::DateTime<::chrono::Utc>");
    expect(typesRs).toContain("self::runtime::BigInt");
    expect(typesRs).toContain("self::runtime::Decimal");
    expect(typesRs).toContain("Base64UrlSer");
    expect(typesRs).toContain("self::runtime::OptionalValue<::std::string::String>");
    expect(typesRs).toContain("pub kind_field: ::std::string::String");
    expect(typesRs).toContain("unknown field");

    expect(outputs["Cargo.toml"]).toContain('name = "acme_models"');
    expect(outputs["Cargo.toml"]).toContain('edition = "2024"');
    expect(outputs["Cargo.toml"]).toContain("uuid =");
    expect(outputs["Cargo.toml"]).toContain("chrono =");
    expect(outputs["README.md"]).toContain("# acme_models");
  });

  it("emits zero-dependency XML runtime when XML bodies are declared", async () => {
    const [{ outputs }, diagnostics] = await emitter().compileAndDiagnose(`
      @service namespace Books {
        model Book {
          title: string;
          pages: int32;
        }
        @route("/books")
        interface BooksApi {
          @post create(@header contentType: "application/xml", @body book: Book): {
            @header contentType: "application/xml";
            @body book: Book;
          };
        }
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(outputs["models/runtime/xml.rs"]).toBeDefined();
    expect(outputs["models/runtime/xml.rs"]).toContain("XML DTD/ENTITY declarations are forbidden");
    expect(outputs["models/runtime/xml.rs"]).toContain("pub fn encode_xml");
    expect(outputs["models/runtime/xml.rs"]).toContain("pub fn decode_xml");
  });

  it("supports @versioned and version: all across models and targets", async () => {
    const [{ outputs }, diagnostics] = await emitter({
      version: "all",
      targets: [
        { [TARGETS.reqwest]: { "api-version": { in: "header", name: "X-Api-Version" } } },
        { [TARGETS.axum]: { "api-version": { in: "header", name: "X-Api-Version" } } },
      ],
    }).compileAndDiagnose(`
      using TypeSpec.Versioning;

      @service
      @versioned(Versions)
      namespace Versioned {
        enum Versions { v1: "2024-01-01", v2: "2025-01-01" }
        model Item {
          id: string;
          @added(Versions.v2) label?: string;
        }
        @route("/items")
        interface Items {
          @get list(): Item[];
        }
      }
    `);

    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const files = Object.keys(outputs);
    expect(files.some((f) => f.includes("v1/") && f.endsWith("api_version.rs"))).toBe(true);
    expect(files.some((f) => f.includes("v2/") && f.endsWith("api_version.rs"))).toBe(true);
  });

  it("reports invalid-module error for invalid Rust module paths", async () => {
    const [, diagnostics] = await emitter({ module: "123::fn" }).compileAndDiagnose(`
      model Pet { id: string; }
    `);
    expect(diagnostics.some((d) => d.code === "@tspgen/rust/invalid-module")).toBe(true);
  });
});
