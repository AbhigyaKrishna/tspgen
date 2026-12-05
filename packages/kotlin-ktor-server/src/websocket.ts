import { isWebSocketOperation } from "@abhigyakrishna/tspgen-kotlin";
import type { ServerOperation } from "./context.js";

/** The native Ktor session owns frame handling and stays inside the generated service call. */
export function withWebSocket(operation: ServerOperation): ServerOperation {
  if (!isWebSocketOperation(operation, "ktor-server")) return operation;
  const taken = new Set([
    ...operation.params.map((parameter) => parameter.name),
    ...operation.context.map((parameter) => parameter.name),
  ]);
  let name = "session";
  while (taken.has(name)) name += "Socket";
  return {
    ...operation,
    webSocket: true,
    context: [
      ...operation.context,
      {
        name,
        expr: "this",
        type: { text: "io.ktor.server.websocket.DefaultWebSocketServerSession", imports: [], nullable: false },
      },
    ],
  };
}
