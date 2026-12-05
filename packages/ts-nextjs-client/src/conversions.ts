import type { TsImport, TsOperation } from "@abhigyakrishna/tspgen-typescript";
import { partConverts } from "./helpers.js";

const responseParts = (op: TsOperation) =>
  op.result.kind === "single" ? (op.result.parts ?? []) : op.result.decl.variants.flatMap((v) => v.parts ?? []);

/** Which of multipart parts and JSON Lines items schemas convert (dates, exact numbers). */
export function conversions(
  ops: readonly TsOperation[],
  encode: boolean,
  zod: boolean,
): { partEncode: boolean; partDecode: boolean; itemEncode: boolean } {
  return {
    partEncode: zod && encode && ops.some((op) => (op.body?.parts ?? []).some((p) => partConverts(p, "encode"))),
    partDecode: zod && ops.some((op) => responseParts(op).some((p) => partConverts(p, "decode"))),
    itemEncode: zod && encode && ops.some((op) => op.body?.jsonLines?.codec === true),
  };
}

/** The schemas (and types) those conversions use. */
export function convertedImports(op: TsOperation, encode: boolean, z: TsImport): TsImport[] {
  const types = [
    ...(encode ? (op.body?.parts ?? []).filter((p) => partConverts(p, "encode")).map((p) => p.type) : []),
    ...responseParts(op)
      .filter((p) => partConverts(p, "decode"))
      .map((p) => p.type),
    ...(encode && op.body?.jsonLines?.codec ? [op.body.jsonLines] : []),
  ];
  return types.length > 0 ? [z, ...types.flatMap((t) => [...t.imports, ...t.schemaImports])] : [];
}
