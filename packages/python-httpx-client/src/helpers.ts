import {
  identifier,
  NameScope,
  pyString,
  snake,
  type PyOperation,
  type PyService,
} from "@abhigyakrishna/tspgen-python";

/** Client class names: `Client`/`AsyncClient`, prefixed by the service name when there are several services. */
export function clientNames(service: PyService, count: number): { sync: string; async: string } {
  const stem = count > 1 ? service.name : "";
  return { sync: `${stem}Client`, async: `Async${stem}Client` };
}

function bodyAnnotation(op: PyOperation, isAsync: boolean): string {
  const body = op.body!;
  if (body.kind === "jsonl" || body.kind === "raw-bytes" || body.kind === "raw-text") {
    return isAsync
      ? `_t.Iterable[${body.annotation}] | _t.AsyncIterable[${body.annotation}]`
      : `_t.Iterable[${body.annotation}]`;
  }
  return body.annotation;
}

/** An operation whose conditional and repeatability headers `_helpers.prepare` fills in. */
export type HelpedOperation = PyOperation & { helped?: { conditions?: string } };

const CONDITIONS = /^if-(match|none-match|modified-since|unmodified-since)$/i;
const REPEATABILITY = /^repeatability-(request-id|first-sent)$/i;

function filled(p: PyOperation["params"][number]): boolean {
  return p.location === "header" && (CONDITIONS.test(p.wireName) || REPEATABILITY.test(p.wireName));
}

/** `features.request-helpers`: marks the operations declaring headers the helpers fill in. */
export function withHelpers(service: PyService): PyService {
  return {
    ...service,
    groups: service.groups.map((g) => ({
      ...g,
      operations: g.operations.map((op): HelpedOperation => {
        if (!op.params.some(filled)) return op;
        const scope = new NameScope([
          ...op.params.map((p) => p.name),
          ...(op.body ? [op.body.name] : []),
          pageArgument(op),
          "options",
        ]);
        return {
          ...op,
          helped: op.params.some((p) => filled(p) && CONDITIONS.test(p.wireName))
            ? { conditions: scope.claim("conditions") }
            : {},
        };
      }),
    })),
  };
}

/** Whether an operation of these services declares a repeatability header. */
export function repeatable(services: PyService[]): boolean {
  return services.some((s) =>
    s.groups.some((g) => g.operations.some((op) => op.params.some((p) => filled(p) && REPEATABILITY.test(p.wireName)))),
  );
}

/** Method parameters: required ones (`first`, then declaration order, body last) then keyword-only optional ones. */
export function methodParameters(
  op: HelpedOperation,
  isAsync = false,
  extra: string[] = [],
  first: string[] = [],
): string[] {
  const required: string[] = [];
  const optional: string[] = [];
  for (const p of op.params) {
    if (p.optional || (op.helped && filled(p))) optional.push(`${p.name}: ${p.annotation} | None = None`);
    else required.push(`${p.name}: ${p.annotation}`);
  }
  if (op.body) {
    if (op.body.optional) optional.push(`${op.body.name}: ${bodyAnnotation(op, isAsync)} | None = None`);
    else required.push(`${op.body.name}: ${bodyAnnotation(op, isAsync)}`);
  }
  if (op.helped?.conditions) optional.push(`${op.helped.conditions}: _helpers.RequestConditions | None = None`);
  return ["self", ...first, ...required, ...(optional.length ? ["*", ...optional] : []), ...extra];
}

/** `{"name": name, ...}` of every argument. */
export function argumentDict(op: HelpedOperation): string {
  const names = [...op.params.map((p) => p.name), ...(op.body ? [op.body.name] : [])];
  const args = `{${names.map((n) => `${JSON.stringify(n)}: ${n}`).join(", ")}}`;
  return op.helped
    ? `_helpers.prepare(_ops.${op.spec}, ${args}${op.helped.conditions ? `, ${op.helped.conditions}` : ""})`
    : args;
}

export function returnAnnotation(op: PyOperation, isAsync = false): string {
  if (op.webSocket) return "_t.Any";
  if (op.stream) return `_api.${isAsync ? "AsyncStream" : "Stream"}[${op.successAnnotation}]`;
  return op.reply ? `_api.Reply[${op.successAnnotation}]` : op.successAnnotation;
}

/** Name of the page argument of page link helpers, free of the operation's own arguments. */
export function pageArgument(op: PyOperation): string {
  const taken = new Set([...op.params.map((p) => p.name), ...(op.body ? [op.body.name] : [])]);
  let name = "page";
  while (taken.has(name)) name = `current_${name}`;
  return name;
}

export interface ServerVariable {
  /** The `{name}` in the server URL. */
  name: string;
  argument: string;
  annotation: string;
  values: string[];
  docs?: string;
}

/** Constructor arguments a service adds: its first server's variables and the retry policy. */
export function constructorArguments(
  service: PyService,
  apiVersion = false,
): { variables: ServerVariable[]; retry: string } {
  const scope = new NameScope([
    "self",
    "base_url",
    "headers",
    "timeout",
    "http_client",
    "on_unauthorized",
    "custom_auth",
    "sse_reconnect",
    ...(apiVersion ? ["api_version"] : []),
    ...service.auth.map((a) => a.attr),
  ]);
  const retry = scope.claim("retry");
  const variables = (service.servers[0]?.variables ?? []).map((v) => {
    const values = v.values ?? [];
    const type = values.length ? `_t.Literal[${values.map(pyString).join(", ")}]` : "str";
    return {
      name: v.name,
      argument: scope.claim(identifier(snake(v.name))),
      annotation: v.default === undefined ? `${type} | None = None` : `${type} = ${pyString(v.default)}`,
      values,
      ...(v.docs ? { docs: v.docs } : {}),
    };
  });
  return { variables, retry };
}

/** Default base URL: the first server URL without parameters. */
export function defaultBaseUrl(service: PyService): string | undefined {
  const server = service.servers[0];
  return server?.parameters.length === 0 && !server.url.includes("{") ? server.url : undefined;
}

export function credentialAnnotation(kind: string): string {
  if (kind === "custom") return "_t.Any | None";
  return kind === "basic"
    ? "tuple[str, str] | _t.Callable[[], tuple[str, str]] | None"
    : "str | _t.Callable[[], str] | None";
}

export const clientHelpers = {
  methodParameters,
  argumentDict,
  returnAnnotation,
  defaultBaseUrl,
  credentialAnnotation,
  pageArgument,
};
