import { NoTarget, type Program } from "@typespec/compiler";
import { resolveMeta } from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic, type TsOperation } from "@abhigyakrishna/tspgen-typescript";

/**
 * Marks operations with `@meta("typescript:ts-nextjs-client", #{ webSocket: true })` (operation, interface or
 * namespace) as WebSocket handshakes: GET operations without a request body, success body or success headers.
 * Invalid ones are reported and stay HTTP methods.
 */
export function markWebSockets(program: Program, ops: readonly TsOperation[]): void {
  for (const op of ops) {
    const value = resolveMeta(op.meta, "typescript", "ts-nextjs-client").webSocket;
    if (value === undefined || value === false) continue;
    const success =
      op.result.kind === "union"
        ? op.result.decl.variants.some((v) => Boolean(v.body) || v.headers.length > 0)
        : op.result.type.text !== "void";
    const reason =
      value !== true
        ? "webSocket metadata must be a boolean"
        : op.verb !== "get"
          ? "it must be a GET operation"
          : op.body
            ? "it has a request body"
            : success
              ? "it has a success body or success headers"
              : undefined;
    if (reason) {
      reportDiagnostic(program, { code: "invalid-websocket", format: { operation: op.id, reason }, target: NoTarget });
      continue;
    }
    op.webSocket = true;
  }
}
