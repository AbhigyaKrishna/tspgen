import { describe, expect, it } from "vitest";
import { client } from "./tester.js";

describe("Ktor client URI-template paths", () => {
  it("expands optional, reserved, label and matrix expressions and keeps plain paths", async () => {
    const { outputs } = await client().compile(`
      @service namespace S;
      @route("/items") interface Items {
        @get @route("/opt/{id}") simple(@path id?: string): void;
        @get @route("/files/{+path}") reserved(@path path: string): void;
        @get @route("/doc{.ext}") label(@path ext: string): void;
        @get @route("/m{;color}") matrix(@path color?: string): void;
        @get @route("/plain/{a}") plain(@path a: string): void;
      }
    `);
    const source = Object.entries(outputs).find(([k]) => k.endsWith("ItemsClient.kt"))![1];
    expect(source).toContain('listOf(*buildList<String> { add("items"); add("opt"); add(id ?: "") }.toTypedArray())');
    expect(source).toContain('addAll(path.split("/"))');
    expect(source).toContain('add("doc" + "." + ext)');
    expect(source).toContain('add("m" + (color?.let { ";color=" + it } ?: ""))');
    expect(source).toContain('listOf("items", "plain", a)');
  });
});
