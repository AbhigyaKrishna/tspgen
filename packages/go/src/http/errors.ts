import { NoTarget } from "@typespec/compiler";
import {
  isDefaultStatus,
  isFixedStatus,
  isXmlBody,
  type ResponseIR,
  type TargetContext,
  type TypeRef,
} from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic } from "../lib.js";
import type { GoIR, GoOperation } from "../transform/model.js";
import { goType, typeUse } from "../transform/type-map.js";
import { xmlRoot } from "../transform/xml.js";

export interface TypedHTTPError {
  name: string;
  response: ResponseIR;
  body?: TypeRef;
  xmlRoot?: string;
}

export function typedErrors(op: GoOperation, ir: GoIR, ctx: TargetContext): TypedHTTPError[] {
  return op.errors.flatMap((response): TypedHTTPError[] => {
    const code = response.statusCodes;
    const suffix = errorStatusSuffix(code);
    const skip = (reason: string): TypedHTTPError[] => {
      reportDiagnostic(ctx.program, {
        code: "unsupported-error",
        format: { id: op.id, status: suffix, reason },
        target: NoTarget,
      });
      return [];
    };
    if (response.headers.length || response.body?.stream)
      return skip("typed errors cannot represent response headers or streams");
    if (response.body) {
      if (isXmlBody(response.body.contentTypes)) {
        const xml = xmlRoot(response.body.type, ir);
        if (typeof xml !== "string")
          return [{ name: `${op.name}${suffix}Error`, response, body: response.body.type, xmlRoot: xml.root }];
        return skip(xml);
      }
      if (!response.body.contentTypes.some((contentType) => contentType.includes("json"))) {
        return skip("typed errors need a JSON or XML body");
      }
      goType(response.body.type, ir.api, "models.", ctx.program, `${op.id} error`, ir.options);
    }
    return [{ name: `${op.name}${suffix}Error`, response, ...(response.body ? { body: response.body.type } : {}) }];
  });
}

/** The status a typed error reports when its StatusCode is unset: the declared code, or the start of its range. */
function fallbackStatus(code: ResponseIR["statusCodes"]): number {
  if (isFixedStatus(code)) return code;
  if (isDefaultStatus(code)) return 500;
  return code.start;
}

export function typedErrorPlan(error: TypedHTTPError, ir: GoIR, role: "client" | "server") {
  return {
    name: error.name,
    fallbackStatus: fallbackStatus(error.response.statusCodes),
    bodyType: error.body ? typeUse(error.body, ir).text : undefined,
    client: role === "client",
  };
}

export function matchesStatus(error: TypedHTTPError, field: string): string {
  const code = error.response.statusCodes;
  if (isFixedStatus(code)) return `${field} == ${code}`;
  if (isDefaultStatus(code)) return "true";
  return `${field} >= ${code.start} && ${field} <= ${code.end}`;
}

function errorStatusSuffix(code: ResponseIR["statusCodes"]): string {
  if (isFixedStatus(code)) return String(code);
  if (isDefaultStatus(code)) return "Default";
  return `${code.start}To${code.end}`;
}
