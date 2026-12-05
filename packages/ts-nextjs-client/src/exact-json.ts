import { NoTarget } from "@typespec/compiler";
import { reportDiagnostic as reportCoreDiagnostic, type TargetContext } from "@abhigyakrishna/tspgen-core";
import type { TsImport, TsIR } from "@abhigyakrishna/tspgen-typescript";

/** `big-numbers`: JSON goes through the codecs file's lossless parseJson/stringifyJson (needs zod or Effect client schemas). */
export function exactJson(ir: TsIR, effectClient = false): boolean {
  return ir.exactJson === true && (ir.zod || (effectClient && ir.effect === true)) && ir.codecsFile !== undefined;
}

/** Codec JSON bodies are encoded by their schema before they are sent: exact numbers, and dates JSON.stringify would write as ISO. */
export function encodesBodies(ir: TsIR, effectClient = false): boolean {
  return (
    ir.zod &&
    (exactJson(ir, effectClient) || (ir.codecs ?? []).some((c) => c === "httpDateCodec" || c === "unixTimestampCodec"))
  );
}

/** parseJson/stringifyJson imports from the codecs file. */
export function exactJsonImports(ir: TsIR, effectClient = false): TsImport[] {
  return exactJson(ir, effectClient)
    ? ["parseJson", "stringifyJson"].map((name) => ({
        name,
        from: ir.codecsFile!,
        typeOnly: false,
        root: "models" as const,
      }))
    : [];
}

/** Warns that `big-numbers` needs zod (or Effect client with Effect schemas) in the Next.js client. */
export function checkExactJson(ctx: TargetContext, ir: TsIR, effectClient = false): void {
  if (ir.exactJson === true && !ir.zod && !(effectClient && ir.effect)) {
    reportCoreDiagnostic(ctx.program, {
      code: "unsupported-feature",
      messageId: "option",
      format: {
        key: `big-numbers: ${ir.bigNumbers}`,
        reason: "in the Next.js client without features.zod; responses are not decoded to exact values",
      },
      target: NoTarget,
    });
  }
}
