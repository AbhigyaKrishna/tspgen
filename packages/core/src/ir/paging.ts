import {
  getPagingOperation,
  getTypeName,
  isArrayModelType,
  isList,
  resolveEncodedName,
  type ModelProperty,
  type PagingProperty,
  type Program,
} from "@typespec/compiler";
import { getHeaderFieldName, isBody, isBodyRoot, isHeader, isStatusCode, type HttpOperation } from "@typespec/http";
import { reportDiagnostic } from "../lib.js";
import type { TypeCollector } from "./type-collector.js";
import type { PagingFieldIR, PagingIR, PagingParamIR, PagingSegmentIR } from "./types.js";

/** How a client follows pages: by next link, continuation token, offset or page index. */
export type PagingStrategy = "link" | "token" | "offset" | "pageIndex";

/** The strategy a client follows `paging` with (in that order of preference); undefined when it has none. */
export function pagingStrategy(paging: {
  nextLink?: unknown;
  continuationToken?: unknown;
  offset?: unknown;
  pageIndex?: unknown;
}): PagingStrategy | undefined {
  return paging.nextLink
    ? "link"
    : paging.continuationToken
      ? "token"
      : paging.offset
        ? "offset"
        : paging.pageIndex
          ? "pageIndex"
          : undefined;
}

/**
 * The paging description of a `@list` operation (`getPagingOperation`), or undefined: not a `@list` operation, the
 * compiler rejected it (it reports why), or its shape is one clients cannot follow (reported as `unsupported-paging`).
 */
export function buildPaging(
  program: Program,
  collector: TypeCollector,
  op: HttpOperation,
  base: string,
): PagingIR | undefined {
  if (!isList(program, op.operation)) return undefined;
  const [paging] = getPagingOperation(program, op.operation);
  if (!paging) return undefined;
  const unsupported = (reason: string): undefined => {
    reportDiagnostic(program, {
      code: "unsupported-paging",
      format: { operation: getTypeName(op.operation), reason },
      target: op.operation,
    });
    return undefined;
  };
  const segments = (path: readonly ModelProperty[]): PagingSegmentIR[] =>
    path.map((prop) => {
      const model = prop.model ? collector.knownId(prop.model) : undefined;
      return {
        name: prop.name,
        wireName: resolveEncodedName(program, prop, "application/json"),
        ...(model ? { model } : {}),
      };
    });
  const output = (kind: string, found: PagingProperty | undefined): PagingFieldIR | string | undefined => {
    if (!found) return undefined;
    const [first, ...rest] = found.path;
    if (isStatusCode(program, first)) return `marks a status code as its @${kind}`;
    if (isHeader(program, first)) {
      if (rest.length > 0) return `declares its @${kind} inside a header`;
      return { location: "header", path: segments([first]), header: getHeaderFieldName(program, first) };
    }
    const path = isBody(program, first) || isBodyRoot(program, first) ? rest : found.path;
    if (path.length === 0) return `declares the whole response body as its @${kind}`;
    return { location: "body", path: segments(path) };
  };
  const input = (kind: string, found: PagingProperty | undefined): PagingParamIR | string | undefined => {
    if (!found) return undefined;
    const [first, ...rest] = found.path;
    const param = op.parameters.parameters.find((p) => p.param === first);
    if (param) {
      if (rest.length > 0) return `declares its @${kind} inside a ${param.type} parameter`;
      return { location: param.type, name: param.param.name, wireName: param.name };
    }
    const body = op.parameters.body;
    if (body?.bodyKind !== "single") return `declares its @${kind} outside its parameters and JSON body`;
    const path = body.property === first ? rest : found.path;
    if (path.length !== 1)
      return `declares its @${kind} nested in the request body (only a top-level body property is supported)`;
    const [segment] = segments(path);
    return { location: "body", name: segment.name, wireName: segment.wireName, path: [segment] };
  };
  const items = output("pageItems", paging.output.pageItems);
  if (typeof items !== "object") return unsupported(items ?? "has no @pageItems");
  if (items.location !== "body") return unsupported("declares its @pageItems in a header");
  const itemsType = paging.output.pageItems.property.type;
  const element = itemsType.kind === "Model" && isArrayModelType(itemsType) ? itemsType.indexer.value : undefined;
  if (!element) return unsupported("declares @pageItems on a property that is not an array");
  const ir: PagingIR = { items, itemType: collector.ref(element, `${base}Item`) };
  for (const kind of ["nextLink", "prevLink", "firstLink", "lastLink"] as const) {
    const field = output(kind, paging.output[kind]);
    if (typeof field === "string") return unsupported(field);
    if (field) ir[kind] = field;
  }
  const tokenOut = output("continuationToken", paging.output.continuationToken);
  const tokenIn = input("continuationToken", paging.input.continuationToken);
  if (typeof tokenOut === "string") return unsupported(tokenOut);
  if (typeof tokenIn === "string") return unsupported(tokenIn);
  if (tokenOut && !tokenIn)
    return unsupported("returns a @continuationToken but has no @continuationToken parameter to send it back");
  if (tokenIn && !tokenOut && !ir.nextLink)
    return unsupported("takes a @continuationToken parameter but its response has no @continuationToken");
  if (tokenOut && tokenIn) ir.continuationToken = { response: tokenOut, request: tokenIn };
  for (const kind of ["offset", "pageIndex", "pageSize"] as const) {
    const param = input(kind, paging.input[kind]);
    if (typeof param === "string") return unsupported(param);
    if (param) ir[kind] = param;
  }
  return ir;
}
