import { NoTarget, type Program } from "@typespec/compiler";
import type { FileSpec } from "@tspgen/core";
import { reportDiagnostic } from "./lib.js";
import { NoSample, Samples } from "./samples.js";
import { groupsOf } from "./server.js";
import type { RustIR, RustOperation } from "./transform/index.js";

export interface MockOpPlan {
  op: RustOperation;
  expr?: string;
  unsupportedReason?: string;
}

/** Generates `mocks.rs` containing `Mock<Group>Service` structs and `MockAuthenticator`. */
export function mockFiles(
  ir: RustIR,
  mod: { name: string; dir: string; modelsPath: string },
  program: Program,
  wsSocketType?: string,
): FileSpec[] {
  const samples = new Samples(ir, mod.modelsPath);
  const groups = groupsOf(ir).map((group) => {
    const ops: MockOpPlan[] = group.operations.map((op) => {
      if (op.webSocket || op.stream) {
        return { op };
      }
      try {
        const expr = samples.expr(op.successType);
        return { op, expr };
      } catch (error) {
        const reason = error instanceof NoSample ? error.message : String(error);
        reportDiagnostic(program, {
          code: "unsupported-mock",
          format: { id: op.id, reason },
          target: NoTarget,
        });
        return { op, unsupportedReason: reason };
      }
    });
    return { group, ops };
  });

  return [
    {
      path: `${mod.dir}/mocks.rs`,
      template: "rust/server/mocks",
      data: {
        ir,
        modelsPath: mod.modelsPath,
        groups,
        wsSocketType,
      },
    },
  ];
}
