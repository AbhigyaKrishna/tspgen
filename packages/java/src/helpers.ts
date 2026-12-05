import { lineComments } from "@abhigyakrishna/tspgen-core";
import { conditionParams, isHeadBoolean, repeatabilityParams } from "./client.js";
import { javaString, javadoc, javaTypeName, javaFieldName, javaConstName } from "./naming.js";
import { javaNullableStringArray, paramsAt, routeRegex, serviceMethodParams, serviceMethodReturn } from "./server.js";
import type { JavaIR, JavaOperation, JavaResponse } from "./transform/index.js";

/** Status-matching Java expression (`status == 200`, `status >= 400 && status <= 499`, `true`). */
export function statusMatchExpr(r: JavaResponse, statusVar = "status"): string {
  const s = r.statusCodes;
  if (s === "default") return "true";
  if (typeof s === "number") return `${statusVar} == ${s}`;
  return `${statusVar} >= ${s.start} && ${statusVar} <= ${s.end}`;
}

export function statusRangeArgs(r: JavaResponse): string {
  const s = r.statusCodes;
  if (s === "default") return "-1, -1";
  if (typeof s === "number") return `${s}, ${s}`;
  return `${s.start}, ${s.end}`;
}

export const javaHelpers = {
  comment: (text: string) => lineComments(text, "//"),
  str: javaString,
  javadoc,
  typeName: javaTypeName,
  fieldName: javaFieldName,
  constName: javaConstName,
  statusMatchExpr,
  statusRangeArgs,
  nullableStringArray: javaNullableStringArray,
  isJava17: (ir: JavaIR) => ir.javaVersion === "17" || ir.javaVersion === "21",
  isJava21: (ir: JavaIR) => ir.javaVersion === "21",
  isJackson: (ir: JavaIR) => ir.serializer === "jackson",
  isGson: (ir: JavaIR) => ir.serializer === "gson",
};

export const javaServerHelpers = {
  serviceMethodParams,
  serviceMethodReturn,
  paramsAt,
  routeRegex,
  nullableStringArray: javaNullableStringArray,
  paramSignature: (op: JavaOperation, ir: JavaIR, wsSessionType = "java.lang.Object") =>
    serviceMethodParams(op, ir, wsSessionType)
      .map((p) => `${p.type} ${p.name}`)
      .join(", "),
  paramNames: (op: JavaOperation, ir: JavaIR, wsSessionType = "java.lang.Object") =>
    serviceMethodParams(op, ir, wsSessionType)
      .map((p) => p.name)
      .join(", "),
};

export const javaClientHelpers = {
  isHeadBoolean,
  conditionParams,
  repeatabilityParams,
};
