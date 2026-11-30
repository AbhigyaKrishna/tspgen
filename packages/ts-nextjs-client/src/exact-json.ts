import { reportDiagnostic as reportCoreDiagnostic, type TargetContext } from "@abhigyakrishna/tspgen-core";
import type { TsImport, TsIR } from "@abhigyakrishna/tspgen-typescript";
import { NoTarget } from "@typespec/compiler";

/** `big-numbers`: JSON goes through the codecs file's lossless parseJson/stringifyJson (needs zod schemas to decode). */
export function exactJson(ir: TsIR): boolean {
  return ir.exactJson === true && ir.zod && ir.codecsFile !== undefined;
}

/** parseJson/stringifyJson imports from the codecs file. */
export function exactJsonImports(ir: TsIR): TsImport[] {
  return exactJson(ir) ? ["parseJson", "stringifyJson"].map((name) => ({ name, from: ir.codecsFile!, typeOnly: false, root: "models" as const })) : [];
}

/** Warns that `big-numbers` needs zod in the Next.js client (it decodes responses with the zod schemas). */
export function checkExactJson(ctx: TargetContext, ir: TsIR): void {
  if (ir.exactJson === true && !ir.zod) {
    reportCoreDiagnostic(ctx.program, {
      code: "unsupported-feature",
      messageId: "option",
      format: { key: `big-numbers: ${ir.bigNumbers}`, reason: "in the Next.js client without features.zod; responses are not decoded to exact values" },
      target: NoTarget,
    });
  }
}
