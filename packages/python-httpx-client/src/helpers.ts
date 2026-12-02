import type { PyOperation, PyService } from "@abhigyakrishna/tspgen-python";

/** Client class names: `Client`/`AsyncClient`, prefixed by the service name when there are several services. */
export function clientNames(service: PyService, count: number): { sync: string; async: string } {
  const stem = count > 1 ? service.name : "";
  return { sync: `${stem}Client`, async: `Async${stem}Client` };
}

function bodyAnnotation(op: PyOperation, isAsync: boolean): string {
  const body = op.body!;
  if (body.kind === "jsonl" || body.kind === "raw-bytes" || body.kind === "raw-text") {
    return isAsync ? `_t.Iterable[${body.annotation}] | _t.AsyncIterable[${body.annotation}]` : `_t.Iterable[${body.annotation}]`;
  }
  return body.annotation;
}

/** Method parameters: required ones (declaration order, body last) then keyword-only optional ones. */
export function methodParameters(op: PyOperation, isAsync = false, extra: string[] = []): string[] {
  const required: string[] = [];
  const optional: string[] = [];
  for (const p of op.params) {
    if (p.optional) optional.push(`${p.name}: ${p.annotation} | None = None`);
    else required.push(`${p.name}: ${p.annotation}`);
  }
  if (op.body) {
    if (op.body.optional) optional.push(`${op.body.name}: ${bodyAnnotation(op, isAsync)} | None = None`);
    else required.push(`${op.body.name}: ${bodyAnnotation(op, isAsync)}`);
  }
  return ["self", ...required, ...(optional.length ? ["*", ...optional] : []), ...extra];
}

/** `{"name": name, ...}` of every argument. */
export function argumentDict(op: PyOperation): string {
  const names = [...op.params.map((p) => p.name), ...(op.body ? [op.body.name] : [])];
  return `{${names.map((n) => `${JSON.stringify(n)}: ${n}`).join(", ")}}`;
}

export function returnAnnotation(op: PyOperation, isAsync = false): string {
  if (op.webSocket) return "_t.Any";
  if (op.stream) return `_api.${isAsync ? "AsyncStream" : "Stream"}[${op.successAnnotation}]`;
  return op.reply ? `_api.Reply[${op.successAnnotation}]` : op.successAnnotation;
}

/** Default base URL: the first server URL without parameters. */
export function defaultBaseUrl(service: PyService): string | undefined {
  const server = service.servers[0];
  return server && server.parameters.length === 0 && !server.url.includes("{") ? server.url : undefined;
}

export function credentialAnnotation(kind: string): string {
  if (kind === "custom") return "_t.Any | None";
  return kind === "basic" ? "tuple[str, str] | _t.Callable[[], tuple[str, str]] | None" : "str | _t.Callable[[], str] | None";
}

export const clientHelpers = { methodParameters, argumentDict, returnAnnotation, defaultBaseUrl, credentialAnnotation };
