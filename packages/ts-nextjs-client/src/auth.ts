import type { Program } from "@typespec/compiler";
import {
  authDocs,
  authHeaderConflicts,
  authKind,
  authQueryConflicts,
  operationTarget,
  authSchemeTarget,
  reportDiagnostic,
  type AuthIR,
  type AuthKind,
} from "@abhigyakrishna/tspgen-core";
import { propertyKey, type TsOperation, type TsService } from "@abhigyakrishna/tspgen-typescript";

export type { AuthKind };

/** One member of the generated `<Service>Auth` type. */
export interface AuthMember {
  /** Property key: the scheme id, quoted when not an identifier. */
  key: string;
  kind: AuthKind;
  docs: string;
}

/** A service's generated client auth: the `<Service>Auth` members and each operation's descriptor. */
export interface ClientAuth {
  members: AuthMember[];
  /** Ids of schemes the client cannot send itself: alternatives needing them go through the `customAuth` hook. */
  custom: string[];
  /** Whether a member takes basic credentials (`{ username, password }`). */
  basic: boolean;
  /**
   * The operation's `RequestSpec.auth` expression: alternatives (in declared order) of schemes the client can
   * send, custom ones (`kind: "custom"`, sent by `customAuth`) included; absent when it has none (no `@useAuth`,
   * NoAuth only).
   */
  descriptor(op: TsOperation): string | undefined;
}

const str = (value: string) => JSON.stringify(value);

function schemeExpr(auth: AuthIR, kind: AuthKind | "custom"): string {
  const location = kind === "apiKey" ? `, in: ${str(auth.in ?? "header")}, name: ${str(auth.name ?? "")}` : "";
  return `{ id: ${str(auth.id)}, kind: ${str(kind)}${location} }`;
}

/**
 * Warns (core's `auth-header-conflict`), per operation and header, when one alternative sends several credentials as
 * the same header, and per query parameter an API key in the query replaces.
 */
function checkHeaderConflicts(
  program: Program,
  service: TsService,
  supported: Map<string, { auth: AuthIR; kind: AuthKind }>,
  target: string,
): void {
  for (const op of service.groups.flatMap((g) => g.operations)) {
    for (const { header, ids } of authHeaderConflicts(op.auth?.options ?? [], supported)) {
      reportDiagnostic(program, {
        code: "auth-header-conflict",
        messageId: "default",
        format: { operation: op.id, schemes: ids.join(", "), header, target },
        target: operationTarget(program, op.id),
      });
    }
    const query = op.params.filter((p) => p.location === "query").map((p) => p.wireName);
    for (const { name, id } of authQueryConflicts(op.auth?.options ?? [], supported, query)) {
      reportDiagnostic(program, {
        code: "auth-header-conflict",
        messageId: "parameter",
        format: { operation: op.id, header: name, location: "query", scheme: id, target },
        target: operationTarget(program, op.id),
      });
    }
  }
}

/**
 * Client auth of a service, or undefined when it uses no auth scheme. Schemes the client cannot send itself (http
 * schemes other than Bearer/Basic) warn once per service; alternatives needing them are kept as `custom` schemes,
 * sent only through the `customAuth` hook. An alternative sending two credentials as the same header warns
 * `auth-header-conflict`.
 */
export function clientAuth(program: Program, service: TsService, target: string): ClientAuth | undefined {
  const supported = new Map<string, { auth: AuthIR; kind: AuthKind }>();
  const custom = new Map<string, AuthIR>();
  for (const auth of service.auth) {
    if (auth.type === "noAuth") continue;
    const kind = authKind(auth);
    if (kind) {
      supported.set(auth.id, { auth, kind });
      continue;
    }
    custom.set(auth.id, auth);
    reportDiagnostic(program, {
      code: "unsupported-auth-scheme",
      messageId: "hook",
      format: {
        scheme: auth.id,
        kind: auth.type === "http" ? `http ${auth.scheme ?? ""}`.trim() : auth.type,
        target,
        hook: "the `customAuth` hook of the client config",
      },
      target: authSchemeTarget(program, service.id, auth),
    });
  }
  if (supported.size === 0 && custom.size === 0) return undefined;
  checkHeaderConflicts(program, service, supported, target);
  const members = [...supported.values()].map(({ auth, kind }) => ({
    key: propertyKey(auth.id),
    kind,
    docs: authDocs(auth, kind),
  }));
  const scheme = (id: string): string => {
    const found = supported.get(id);
    return found ? schemeExpr(found.auth, found.kind) : schemeExpr(custom.get(id)!, "custom");
  };
  return {
    members,
    custom: [...custom.keys()],
    basic: members.some((m) => m.kind === "basic"),
    descriptor(op) {
      // An empty (NoAuth) alternative sends nothing; it is what remains when no other one is satisfied.
      const alternatives = (op.auth?.options ?? []).filter(
        (o) => o.length > 0 && o.every((id) => supported.has(id) || custom.has(id)),
      );
      if (alternatives.length === 0) return undefined;
      const rendered = alternatives.map((o) => `[${[...new Set(o)].map(scheme).join(", ")}]`);
      return `[${rendered.join(", ")}]`;
    },
  };
}

/**
 * Type of a `<Service>Auth` member: a static credential or a provider called per request. Grouped clients use core's
 * `AuthCredential`, the flat client spells it out.
 */
export function memberType(kind: AuthKind, style: "grouped" | "flat"): string {
  if (style === "grouped") return kind === "basic" ? "AuthCredential<BasicCredentials>" : "AuthCredential<string>";
  const credential = kind === "basic" ? "{ username: string; password: string }" : "string";
  return `${credential} | (() => ${credential} | undefined | Promise<${credential} | undefined>)`;
}
