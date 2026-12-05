import { goName } from "../naming.js";
import type { GoIR, GoOperation, GoType } from "../transform/model.js";
import type { GoHTTPOptions } from "./options.js";

export function optionalType(type: GoType, optional: boolean): string {
  return optional && !type.pointer && type.text !== "any" ? `*${type.text}` : type.text;
}

export function parameterField(param: GoOperation["params"][number], ir: GoIR): string {
  return goName(`${param.location} ${param.name}`, ir.options.naming);
}

export function requestName(op: GoOperation, options: GoHTTPOptions): string {
  return `${op.name}${options["request-suffix"] ?? "Request"}`;
}
