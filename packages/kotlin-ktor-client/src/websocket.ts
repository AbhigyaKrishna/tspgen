import { isWebSocketOperation, type KtOperation } from "@abhigyakrishna/tspgen-kotlin";

/** A WebSocket handshake has no HTTP body; frame serialization belongs to the scoped session. */
export function webSocketOperation(op: KtOperation): boolean {
  return isWebSocketOperation(op, "ktor-client");
}
