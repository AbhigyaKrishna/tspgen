import { apiVersionOptionSchema, declaresApiVersionParam, type ApiVersionOption, type AuthIR } from "@abhigyakrishna/tspgen-core";
import { goName } from "../naming.js";
import { GO_LIBRARIES } from "../libraries.js";
import type { GoIR, GoOperation } from "../transform/model.js";

export type GoAuthKind = "bearer" | "basic" | "apiKey" | "custom";

export interface GoAuthScheme {
  id: string;
  /** Exported identifier derived from the scheme id (client credential field, server option suffix). */
  field: string;
  kind: GoAuthKind;
  in?: "header" | "query" | "cookie";
  name?: string;
  /** HTTP scheme name of a custom http scheme (e.g. "Signature"). */
  scheme?: string;
  description: string;
}

export function authKind(scheme: AuthIR): GoAuthKind | undefined {
  switch (scheme.type) {
    case "http": {
      const name = scheme.scheme?.toLowerCase();
      return name === "bearer" ? "bearer" : name === "basic" ? "basic" : "custom";
    }
    case "oauth2":
    case "openIdConnect": return "bearer";
    case "apiKey": return "apiKey";
    default: return undefined;
  }
}

/** The auth schemes the operations use, in service declaration order. */
export function authSchemes(ir: GoIR, operations: GoOperation[], reserved: string[] = []): GoAuthScheme[] {
  const used = new Set(operations.flatMap((op) => op.auth?.options.flat() ?? []));
  const taken = new Set(reserved);
  const result: GoAuthScheme[] = [];
  const seen = new Set<string>();
  for (const scheme of ir.api.services.flatMap((service) => service.auth)) {
    if (!used.has(scheme.id) || seen.has(scheme.id)) continue;
    seen.add(scheme.id);
    const kind = authKind(scheme);
    if (!kind) continue;
    let field = goName(scheme.id, ir.options.naming);
    while (taken.has(field)) field = `${field}Credentials`;
    taken.add(field);
    const description = kind === "bearer" ? "bearer token" : kind === "basic" ? "HTTP Basic"
      : kind === "apiKey" ? `API key (${scheme.in} ${scheme.name})` : `${scheme.scheme} scheme`;
    result.push({
      id: scheme.id, field, kind, description,
      ...(scheme.in ? { in: scheme.in } : {}),
      ...(scheme.name ? { name: scheme.name } : {}),
      ...(scheme.scheme ? { scheme: scheme.scheme } : {}),
    });
  }
  return result;
}

/** The api-version option's version for one operation's service, when it applies. */
export function operationApiVersion(op: GoOperation, ir: GoIR, option: ApiVersionOption | undefined): (ApiVersionOption & { value: string }) | undefined {
  if (!option) return undefined;
  const value = ir.api.services.find((service) => service.id === op.serviceId)?.version?.value;
  if (value === undefined || declaresApiVersionParam(op.params, option)) return undefined;
  return { ...option, value };
}

export { apiVersionOptionSchema };

/** The WebSocket library generated WebSocket operations use, and the Go release it needs. */
export const WEBSOCKET_MODULE = GO_LIBRARIES["github.com/coder/websocket"]!;
export const WEBSOCKET_GO_VERSION = "1.23";
