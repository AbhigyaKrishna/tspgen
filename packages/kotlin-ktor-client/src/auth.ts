import type { Program } from "@typespec/compiler";
import {
  authDocs,
  authHeader,
  authHeaderConflicts,
  authQueryConflicts,
  operationTarget,
  authKind,
  authSchemeTarget,
  reportDiagnostic,
  type AuthIR,
  type AuthKind,
} from "@abhigyakrishna/tspgen-core";
import {
  camel,
  identifier,
  kotlinString as str,
  type KtOperation,
  type KtService,
} from "@abhigyakrishna/tspgen-kotlin";

const TARGET = "the Ktor client";

type Supported = Map<string, { auth: AuthIR; kind: AuthKind }>;

/** One property of the generated `<Service>Auth` class. */
export interface AuthMember {
  property: string;
  type: string;
  docs: string;
}

/** A service's generated client auth. */
export interface ServiceAuth {
  className: string;
  members: AuthMember[];
  /** Some scheme is http Basic: `BasicCredentials` and the BASIC placement are emitted. */
  basic: boolean;
  /** Some scheme is one the client cannot send itself: the CUSTOM placement (sent by `customAuth`) is emitted. */
  custom: boolean;
  /**
   * The `val <variable> = AuthCall(<alternatives>, <customAuth>, <onUnauthorized>)` of an operation in
   * `<groupClass>`; undefined when it sends no credentials (no `@useAuth`, NoAuth only). `onUnauthorized` is `null`
   * for streamed request bodies, which cannot be sent twice.
   */
  op(
    op: KtOperation,
    groupClass: string,
  ): { variable: string; alternatives: string; customAuth: string; onUnauthorized: string } | undefined;
}

function placement(auth: AuthIR, kind: AuthKind): string {
  if (kind === "bearer") return "BEARER";
  if (kind === "basic") return "BASIC";
  return auth.in === "query" ? "QUERY" : auth.in === "cookie" ? "COOKIE" : "HEADER";
}

/** Warns about credentials colliding on one header (within an alternative, or with a header parameter) or query parameter. */
function checkConflicts(program: Program, op: KtOperation, supported: Supported): void {
  for (const { header, ids } of authHeaderConflicts(op.auth?.options ?? [], supported)) {
    reportDiagnostic(program, {
      code: "auth-header-conflict",
      messageId: "default",
      format: { operation: op.id, schemes: ids.join(", "), header, target: TARGET },
      target: operationTarget(program, op.id),
    });
  }
  const params = new Set(op.params.filter((p) => p.location === "header").map((p) => p.wireName.toLowerCase()));
  const reported = new Set<string>();
  for (const option of op.auth?.options ?? []) {
    if (!option.every((id) => supported.has(id))) continue;
    for (const id of new Set(option)) {
      const { auth, kind } = supported.get(id)!;
      const header = authHeader(auth, kind);
      if (!header || !params.has(header) || reported.has(header)) continue;
      reported.add(header);
      reportDiagnostic(program, {
        code: "auth-header-conflict",
        messageId: "parameter",
        format: { operation: op.id, header, location: "header", scheme: id, target: TARGET },
        target: operationTarget(program, op.id),
      });
    }
  }
  const query = op.params.filter((p) => p.location === "query").map((p) => p.wireName);
  for (const { name, id } of authQueryConflicts(op.auth?.options ?? [], supported, query)) {
    reportDiagnostic(program, {
      code: "auth-header-conflict",
      messageId: "parameter",
      format: { operation: op.id, header: name, location: "query", scheme: id, target: TARGET },
      target: operationTarget(program, op.id),
    });
  }
}

/**
 * Client auth of a service, or undefined when it uses no auth scheme. Schemes the client cannot send itself warn
 * `unsupported-auth-scheme` (once per service); alternatives needing them are sent only through `customAuth`, as in
 * ts-nextjs-client.
 */
export function serviceAuth(program: Program, service: KtService): ServiceAuth | undefined {
  const supported: Supported = new Map();
  const custom = new Set<string>();
  for (const auth of service.auth) {
    if (auth.type === "noAuth") continue;
    const kind = authKind(auth);
    if (kind) {
      supported.set(auth.id, { auth, kind });
      continue;
    }
    custom.add(auth.id);
    reportDiagnostic(program, {
      code: "unsupported-auth-scheme",
      messageId: "hook",
      format: {
        scheme: auth.id,
        kind: auth.type === "http" ? `http ${auth.scheme ?? ""}`.trim() : auth.type,
        target: TARGET,
        hook: `the \`customAuth\` hook of ${service.name}Auth`,
      },
      target: authSchemeTarget(program, service.id, auth),
    });
  }
  if (supported.size === 0 && custom.size === 0) return undefined;
  for (const op of service.groups.flatMap((g) => g.operations)) checkConflicts(program, op, supported);
  // camel-cased scheme ids; ids differing only in `_` suffixes (ApiKeyAuth, ApiKeyAuth_) get a number.
  const taken = new Set<string>();
  const property = new Map<string, string>();
  for (const id of supported.keys()) {
    const base = camel(id);
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
    taken.add(name);
    property.set(id, identifier(name));
  }
  // The hooks come after the providers; a provider already named like one keeps its name.
  const hook = (base: string): string => {
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
    taken.add(name);
    return name;
  };
  const customHook = hook("customAuth");
  const unauthorizedHook = hook("onUnauthorized");
  const members = [
    ...[...supported].map(([id, { auth, kind }]) => ({
      property: property.get(id)!,
      type: kind === "basic" ? "(suspend () -> BasicCredentials?)?" : "(suspend () -> String?)?",
      docs: authDocs(auth, kind),
    })),
    {
      property: customHook,
      type: "(suspend (scheme: String) -> (HttpRequestBuilder.() -> Unit)?)?",
      docs: "Credentials of schemes the client cannot send itself (e.g. http Digest), by scheme id: returns what to apply to the request (headers, query parameters), or null when it has none.",
    },
    {
      property: unauthorizedHook,
      type: "(suspend (schemes: List<String>, response: HttpResponse) -> Boolean)?",
      docs: "Called once per request answered 401 (`schemes`: the ids sent), e.g. to refresh a token; true sends it once more with credentials resolved again. Streamed request bodies and WebSockets are not retried.",
    },
  ];
  return {
    className: `${service.name}Auth`,
    members,
    basic: [...supported.values()].some((s) => s.kind === "basic"),
    custom: custom.size > 0,
    op(op, groupClass) {
      // An empty (NoAuth) alternative sends nothing; it is what remains when no other one is satisfied.
      const alternatives = (op.auth?.options ?? []).filter(
        (o) => o.length > 0 && o.every((id) => supported.has(id) || custom.has(id)),
      );
      if (alternatives.length === 0) return undefined;
      const names = new Set([
        ...op.params.map((p) => p.name.replaceAll("`", "")),
        ...(op.body ? [op.body.name.replaceAll("`", "")] : []),
      ]);
      const receiver = names.has("auth") ? `this@${groupClass}.auth` : "auth";
      const scheme = (id: string): string => {
        const found = supported.get(id);
        if (!found) return `AuthScheme(${str(id)}, AuthPlacement.CUSTOM, ${str(id)}, null)`;
        const { auth, kind } = found;
        const name = kind === "apiKey" ? (auth.name ?? auth.id) : "Authorization";
        return `AuthScheme(${str(id)}, AuthPlacement.${placement(auth, kind)}, ${str(name)}, ${receiver}?.${property.get(id)})`;
      };
      const list = alternatives.map((o) => `listOf(${[...new Set(o)].map(scheme).join(", ")})`);
      const streamed = op.body?.jsonLines !== undefined || op.body?.rawStream !== undefined;
      return {
        variable: names.has("credentials") ? "authCredentials" : "credentials",
        alternatives: `listOf(${list.join(", ")})`,
        customAuth: `${receiver}?.${customHook}`,
        onUnauthorized: streamed ? "null" : `${receiver}?.${unauthorizedHook}`,
      };
    },
  };
}
