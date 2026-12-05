import { describe, expect, it } from "vitest";
import { nextjs } from "./tester.js";
import { typecheck } from "./typecheck.js";

const spec = `
  /** The shop. */
  @service namespace Shop;
  enum Kind {
    /** A small one. */
    small,
    #deprecated "use small"
    tiny,
  }
  union Payload {
    /** Plain text. */
    text: string,
    #deprecated "use text"
    count: int32,
  }
  model Item { kind: Kind; payload: Payload }
  @route("/items") interface Items {
    /** Reads an item. */
    #deprecated "use find"
    @get read(
      /** The item id. */ @path id: string,
      #deprecated "unused"
      @query verbose?: boolean,
      /** Trace id. */ @header("x-trace") trace?: string,
    ): Item;
  }
`;

describe("documentation and deprecation metadata", () => {
  it("documents enum members, union variants, parameters, hooks and clients (grouped)", async () => {
    const { outputs } = await nextjs({}, { features: { zod: true } }).compile(spec);
    expect(outputs["models/Kind.ts"]).toMatch(/@deprecated use small\s+\*\/\s+Tiny: "tiny"/);
    expect(outputs["models/Payload.ts"]).toContain("- `text`: Plain text.");
    expect(outputs["models/Payload.ts"]).toContain("- `count`: (deprecated: use text)");
    const group = outputs["client/items.ts"];
    expect(group).toMatch(/The item id\.\s+\*\/\s+id: string;/);
    expect(group).toMatch(/@deprecated unused\s+\*\/\s+verbose\?: boolean;/);
    expect(outputs["client/react-query/hooks.ts"]).toMatch(
      /@deprecated use find\s+\*\/\s+export function useItemsReadQuery/,
    );
    expect(outputs["client/index.ts"]).toContain("/**\n * The shop.\n */\nexport class ShopApiClient");
    expect(typecheck(outputs, { types: ["node"] })).toBe("");
  });

  it("adds @param lines to flat methods", async () => {
    const { outputs } = await nextjs({ "client-style": "flat" }).compile(spec);
    const client = outputs["client.ts"];
    expect(client).toContain("@param id The item id.");
    expect(client).toContain("@param query.verbose (deprecated: unused)");
    expect(client).toContain("@param headers.x-trace Trace id.");
    expect(client).toContain("/**\n * The shop.\n */\nexport class ShopClient");
  });
});
