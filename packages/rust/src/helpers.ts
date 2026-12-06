import { lineComments } from "@tspgen/core";
import { conditionParams, isHeadBoolean, repeatabilityParams } from "./client.js";
import { rustConstName, rustFieldName, rustString, rustTypeName, rustdoc, stripRaw } from "./naming.js";
import {
  paramsAt,
  routeSegmentsExpr,
  rustNullableStrSlice,
  rustStrSlice,
  serviceMethodParams,
  serviceMethodReturn,
} from "./server.js";
import {
  qualifySelf,
  type RustOperation,
  type RustPagingField,
  type RustPagingStep,
  type RustResponse,
} from "./transform/index.js";

/** Rust `Option<String>` expression reading a `RustPagingField` (supporting nested optional structs like `page.links?.next`). */
export function pagingLinkExpr(field: RustPagingField, pageVar: string, isReply: boolean): string {
  if (field.kind === "header") {
    return `${pageVar}.header(${rustString(field.header)}).map(|s| s.to_string())`;
  }
  const root = isReply ? `&${pageVar}.body` : `&${pageVar}`;
  let cur = `::std::option::Option::Some(${root})`;
  for (const step of field.steps) {
    cur = step.optional ? `${cur}.and_then(|x| x.${step.field}.as_ref())` : `${cur}.map(|x| &x.${step.field})`;
  }
  return `${cur}.cloned()`;
}

/** Rust `Vec<Item>` expression reading `@pageItems` along `steps` (cloned). */
export function pagingItemsExpr(steps: RustPagingStep[], pageVar: string, isReply: boolean): string {
  const root = isReply ? `&${pageVar}.body` : `&${pageVar}`;
  let cur = `::std::option::Option::Some(${root})`;
  for (const step of steps) {
    cur = step.optional ? `${cur}.and_then(|x| x.${step.field}.as_ref())` : `${cur}.map(|x| &x.${step.field})`;
  }
  return `${cur}.cloned().unwrap_or_default()`;
}

/** Status-matching Rust expression (`status == 200`, `(400..=499).contains(&status)`, `true`). */
export function statusMatchExpr(r: RustResponse, statusVar = "status"): string {
  const s = r.statusCodes;
  if (s === "default") return "true";
  if (typeof s === "number") return `${statusVar} == ${s}`;
  return `(${s.start}..=${s.end}).contains(&${statusVar})`;
}

export const rustHelpers = {
  comment: (text: string) => lineComments(text, "//"),
  str: rustString,
  rustdoc,
  typeName: rustTypeName,
  fieldName: rustFieldName,
  constName: rustConstName,
  stripRaw,
  qualify: qualifySelf,
  statusMatchExpr,
  nullableStrSlice: rustNullableStrSlice,
  strSlice: rustStrSlice,
};

export const rustServerHelpers = {
  serviceMethodParams,
  serviceMethodReturn,
  paramsAt,
  routeSegmentsExpr,
  nullableStrSlice: rustNullableStrSlice,
  strSlice: rustStrSlice,
  paramSignature: (op: RustOperation, modelsPath: string, wsSocketType?: string) =>
    serviceMethodParams(op, modelsPath, wsSocketType)
      .map((p) => `${p.name}: ${p.type}`)
      .join(", "),
  paramNames: (op: RustOperation, modelsPath: string, wsSocketType?: string) =>
    serviceMethodParams(op, modelsPath, wsSocketType)
      .map((p) => p.name)
      .join(", "),
};

export const rustClientHelpers = {
  isHeadBoolean,
  conditionParams,
  repeatabilityParams,
  pagingLinkExpr,
  pagingItemsExpr,
};
