import type { Diagnostic } from "@typespec/compiler";
import { expectDiagnostics } from "@typespec/compiler/testing";
import { describe, expect, it } from "vitest";
import { buildApiIR, type OperationIR } from "../../src/index.js";
import { Tester } from "../tester.js";

async function operations(code: string): Promise<{ ops: OperationIR[]; diagnostics: readonly Diagnostic[] }> {
  const [{ program }, diagnostics] = await Tester.compileAndDiagnose(code);
  const ir = buildApiIR(program);
  return {
    ops: ir.services[0].groups.flatMap((g) => g.operations),
    diagnostics: [...diagnostics, ...program.diagnostics.filter((d) => !diagnostics.includes(d))],
  };
}

describe("paging", { timeout: 120_000 }, () => {
  it("describes a continuation-token operation", async () => {
    const { ops } = await operations(`
      @service namespace S;
      model Pet { name: string }
      model PetPage {
        @pageItems pets: Pet[];
        @continuationToken @encodedName("application/json", "next_token") nextToken?: string;
      }
      @list @route("/pets") op listPets(@query @continuationToken token?: string, @query @pageSize maxPageSize?: int32): PetPage;
      @route("/ping") op ping(): void;
    `);
    const [list, ping] = ops;
    expect(ping.paging).toBeUndefined();
    expect(list.paging).toEqual({
      items: { location: "body", path: [{ name: "pets", wireName: "pets", model: "S.PetPage" }] },
      itemType: { kind: "named", id: "S.Pet" },
      continuationToken: {
        response: { location: "body", path: [{ name: "nextToken", wireName: "next_token", model: "S.PetPage" }] },
        request: { location: "query", name: "token", wireName: "token" },
      },
      pageSize: { location: "query", name: "maxPageSize", wireName: "maxPageSize" },
    });
  });

  it("describes next links, nested items and generic pages", async () => {
    const { ops } = await operations(`
      @service namespace S;
      model Pet { name: string }
      model Links { @nextLink next?: url; @prevLink prev?: url; @firstLink first?: url; @lastLink last?: url }
      model Page<T> { @pageItems value: T[]; links: Links }
      @list @route("/pets") op listPets(@header("x-tenant") tenant?: string): Page<Pet> | NotFoundResponse;
    `);
    const paging = ops[0].paging!;
    expect(paging.items.path).toEqual([{ name: "value", wireName: "value", model: "S.Page<T>" }]);
    expect(paging.itemType).toEqual({ kind: "named", id: "S.Pet" });
    expect(paging.nextLink).toEqual({
      location: "body",
      path: [
        { name: "links", wireName: "links", model: "S.Page<T>" },
        { name: "next", wireName: "next", model: "S.Links" },
      ],
    });
    expect(paging.prevLink?.path.map((s) => s.name)).toEqual(["links", "prev"]);
    expect(paging.firstLink?.path.map((s) => s.name)).toEqual(["links", "first"]);
    expect(paging.lastLink?.path.map((s) => s.name)).toEqual(["links", "last"]);
    expect(paging.continuationToken).toBeUndefined();
  });

  it("describes offset and page-index operations and header/body locations", async () => {
    const { ops } = await operations(`
      @service namespace S;
      model Pet { name: string }
      @list @route("/a") op byOffset(@query @offset offset?: int32, @query @pageSize limit?: int32): { @pageItems items: Pet[] };
      @list @route("/b") op byIndex(@header("page") @pageIndex page?: int64): { @pageItems items: Pet[] };
      @list @route("/c") @post op byBody(@continuationToken token?: string, filter?: string): {
        @header("x-next") @continuationToken next?: string;
        @body body: { @pageItems items: Pet[] };
      };
    `);
    const [offset, index, body] = ops.map((o) => o.paging!);
    expect(offset.offset).toEqual({ location: "query", name: "offset", wireName: "offset" });
    expect(offset.pageSize).toEqual({ location: "query", name: "limit", wireName: "limit" });
    expect(offset.items.path.map((s) => s.wireName)).toEqual(["items"]);
    expect(index.pageIndex).toEqual({ location: "header", name: "page", wireName: "page" });
    expect(body.items.path.map((s) => s.name)).toEqual(["items"]);
    expect(body.continuationToken).toEqual({
      response: { location: "header", header: "x-next", path: [{ name: "next", wireName: "next" }] },
      request: { location: "body", name: "token", wireName: "token", path: [{ name: "token", wireName: "token" }] },
    });
  });

  it("reports shapes clients cannot follow", async () => {
    const [{ program }] = await Tester.compileAndDiagnose(`
      @service namespace S;
      model Pet { name: string }
      @list @route("/a") op noRequestToken(): { @pageItems items: Pet[]; @continuationToken next?: string };
    `);
    const ir = buildApiIR(program);
    expect(ir.services[0].groups[0].operations[0].paging).toBeUndefined();
    expectDiagnostics(
      program.diagnostics.filter((d) => d.code.endsWith("unsupported-paging")),
      {
        code: "@abhigyakrishna/tspgen-core/unsupported-paging",
        message: /noRequestToken.*no @continuationToken parameter/,
        severity: "warning",
      },
    );
  });
});
