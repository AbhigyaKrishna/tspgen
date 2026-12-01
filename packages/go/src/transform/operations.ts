import {
  declarationScopes, isFixedStatus, mergeScopes, metaScopes, resolveMeta, statusRank,
  type BodyIR, type OperationGroupIR, type OperationIR, type ResponseIR, type TypeRef,
} from "@abhigyakrishna/tspgen-core";
import { NoTarget, type Program } from "@typespec/compiler";
import { reportDiagnostic } from "../lib.js";
import { goDocs } from "../docs.js";
import { goName } from "../naming.js";
import type { GoBody, GoBodyKind, GoIR, GoOperation, GoResponse } from "./model.js";
import { goType, typeIndex } from "./type-map.js";

/** Types checked through the models type mapping (files and streams carry their own Go types). */
function checkedTypes(op: GoOperation): { ref: TypeRef; where: string }[] {
  const refs: { ref: TypeRef; where: string }[] = op.params.map((param) => ({ ref: param.type, where: `${op.id}.${param.name}` }));
  if (op.body) {
    if (op.body.item) refs.push({ ref: op.body.item, where: `${op.id} body` });
    else if (["json", "text"].includes(op.body.kind)) refs.push({ ref: op.body.type, where: `${op.id} body` });
    for (const part of op.body.parts ?? []) if (part.kind !== "file") refs.push({ ref: part.type, where: `${op.id} part ${part.name}` });
  }
  for (const success of op.successes) {
    for (const header of success.response.headers) refs.push({ ref: header.type, where: `${op.id} header ${header.name}` });
    const body = success.body;
    if (!body) continue;
    if (body.item) refs.push({ ref: body.item, where: `${op.id} response` });
    else if (["json", "text"].includes(body.kind)) refs.push({ ref: body.type, where: `${op.id} response` });
    for (const part of body.parts ?? []) if (part.kind !== "file") refs.push({ ref: part.type, where: `${op.id} response part ${part.name}` });
    for (const event of success.response.body?.stream?.events ?? []) refs.push({ ref: event.payload, where: `${op.id} event ${event.name}` });
  }
  return refs;
}

function validateOperationTypes(op: GoOperation, program: Program, ir: GoIR): void {
  for (const { ref, where } of checkedTypes(op)) goType(ref, ir.api, "", program, where, ir.options);
  const fields = new Set<string>();
  for (const param of op.params) {
    const field = goName(`${param.location} ${param.name}`, ir.options.naming);
    if (fields.has(field)) {
      reportDiagnostic(program, {
        code: "duplicate-name",
        format: { name: field, first: `${op.id} parameter`, second: `${op.id}.${param.name}` },
        target: NoTarget,
      });
    }
    fields.add(field);
  }
}

/** HTTP operations shared by the Go client and server targets. */
export function goOperations(program: Program, ir: GoIR): GoOperation[] {
  const result: GoOperation[] = [];
  const names = new Map<string, string>();
  for (const service of ir.api.services) {
    for (const group of service.groups) {
      for (const op of group.operations) {
        const sourceName = ir.options.naming["operation-prefix"] === "none" ? op.name : `${group.name} ${op.name}`;
        const name = goName(sourceName, ir.options.naming);
        const first = names.get(name);
        if (first) {
          reportDiagnostic(program, { code: "duplicate-name", format: { name, first, second: op.id }, target: NoTarget });
        } else {
          names.set(name, op.id);
        }
        const webSocket = webSocketOperation(op, group);
        if (typeof webSocket === "string") {
          reportDiagnostic(program, { code: "unsupported-operation", format: { id: op.id, reason: webSocket }, target: NoTarget });
          continue;
        }
        const planned = webSocket ? planWebSocket(op, ir) : planOperation(op, ir);
        if (typeof planned === "string") {
          reportDiagnostic(program, { code: "unsupported-operation", format: { id: op.id, reason: planned }, target: NoTarget });
          continue;
        }
        const successes = planned.successes;
        // The body sets Content-Type; a declared content-type header parameter only names the body's media type.
        const params = op.params.filter((param) => !(param.location === "header" && param.wireName.toLowerCase() === "content-type"));
        const operation: GoOperation = {
          id: op.id, name, verb: op.verb.toUpperCase(), path: op.path, params,
          ...(op.uriTemplate ? { uriTemplate: op.uriTemplate } : {}),
          ...(planned.body ? { body: planned.body } : {}),
          successes,
          success: successes[0]!.response,
          status: successStatus(successes[0]!.response),
          simple: successes.length === 1 && isFixedStatus(successes[0]!.response.statusCodes) && !successes[0]!.response.headers.length,
          group: group.id, namespace: group.namespace.join("."),
          serviceId: service.id,
          errors: op.responses.filter((response) => response.isError),
          ...(op.auth && op.auth.options.some((option) => option.length > 0) ? { auth: op.auth } : {}),
          ...(op.paging && !webSocket ? { paging: op.paging } : {}),
          ...(webSocket ? { webSocket } : {}),
          ...(goDocs(op) ? { docs: goDocs(op) } : {}),
        };
        validateOperationTypes(operation, program, ir);
        result.push(operation);
      }
    }
  }
  return result;
}

function successStatus(response: ResponseIR): number {
  const code = response.statusCodes;
  if (isFixedStatus(code)) return code;
  if (code === "default") return 200;
  return code.start;
}

/** Enums, and unions whose variants all have a text form, decode from parameter text. */
function textParameter(id: string, ir: GoIR): boolean {
  const decl = ir.declarations.find((item) => item.id === id);
  return decl?.kind === "enum" || (decl?.kind === "union" && decl.text);
}

/** A scalar, enum, literal or text union: values with an HTTP text form. */
export function isTextType(ref: TypeRef, ir: GoIR): boolean {
  if (ref.kind === "scalar") return ref.name !== "bytes";
  if (ref.kind === "literal") return ref.value !== null;
  if (ref.kind === "named") return textParameter(ref.id, ir);
  return false;
}

/** A model, record or other JSON-only value; such parameters travel as JSON text. */
function isJSONParameter(ref: TypeRef, ir: GoIR): boolean {
  if (ref.kind === "map") return true;
  if (ref.kind === "named") {
    const decl = typeIndex(ir.api).get(ref.id);
    return decl?.kind === "model" || (decl?.kind === "union" && !textParameter(ref.id, ir));
  }
  return false;
}

function isJSONMedia(contentTypes: string[]): boolean {
  return contentTypes.some((contentType) => contentType.includes("json"));
}

function isBytes(ref: TypeRef): boolean {
  return ref.kind === "scalar" && ref.name === "bytes";
}

function parameterReason(op: OperationIR, ir: GoIR): string | undefined {
  for (const param of op.params) {
    const type = param.type;
    if (type.kind === "nullable" || type.kind === "unknown" || type.kind === "file") {
      return `parameter ${param.name} must not be nullable, unknown or a file`;
    }
    if (isBytes(type)) return `byte parameter ${param.name} is not supported`;
    if (type.kind === "array") {
      if (!isTextType(type.of, ir)) return `array parameter ${param.name} must have scalar, enum or text-union items`;
      continue;
    }
    if (isTextType(type, ir) || isJSONParameter(type, ir)) continue;
    return `parameter ${param.name} must be a scalar, enum, text union, array, record or model`;
  }
  return undefined;
}

function bodyKind(contentTypes: string[], type: TypeRef, ir: GoIR): GoBodyKind | undefined {
  if (isJSONMedia(contentTypes)) return "json";
  if (isBytes(type)) return "bytes";
  if (isTextType(type, ir)) return "text";
  return undefined;
}

function requestBody(body: BodyIR, ir: GoIR): GoBody | string {
  const base = {
    type: body.type, optional: body.optional, contentTypes: body.contentTypes,
    ...(body.constraints ? { constraints: body.constraints } : {}),
    ...(goDocs(body) ? { docs: goDocs(body) } : {}),
  };
  if (body.jsonLines) return { ...base, kind: "jsonl", item: body.jsonLines, optional: false };
  if (body.rawStream) return { ...base, kind: body.rawStream === "bytes" ? "raw-bytes" : "raw-text", optional: false };
  if (body.kind === "file") return { ...base, kind: "file", ...(body.file ? { file: body.file } : {}) };
  if (body.kind === "multipart") {
    if (!body.parts) return "multipart bodies need declared parts";
    return { ...base, kind: "multipart", parts: body.parts };
  }
  const kind = bodyKind(body.contentTypes, body.type, ir);
  if (!kind) return `request body media type ${body.contentTypes.join(", ")} needs a JSON, text or bytes body`;
  return { ...base, kind };
}

function responseBody(response: ResponseIR, ir: GoIR): GoBody | string | undefined {
  const body = response.body;
  if (!body) return undefined;
  const base = { type: body.type, optional: false, contentTypes: body.contentTypes };
  if (body.stream) return { ...base, kind: "sse" };
  if (body.jsonLines) return { ...base, kind: "jsonl", item: body.jsonLines };
  if (body.rawStream) return { ...base, kind: body.rawStream === "bytes" ? "raw-bytes" : "raw-text" };
  if (body.file) return { ...base, kind: "file", file: body.file };
  if (body.multipart) {
    return { ...base, kind: "multipart", parts: body.multipart.parts };
  }
  const kind = bodyKind(body.contentTypes, body.type, ir);
  if (!kind) return `response media type ${body.contentTypes.join(", ")} needs a JSON, text or bytes body`;
  return { ...base, kind };
}

function planOperation(op: OperationIR, ir: GoIR): { body?: GoBody; successes: GoResponse[] } | string {
  const reason = parameterReason(op, ir);
  if (reason) return reason;
  if (op.params.some((param) => param.location === "path" && !(op.uriTemplate ?? op.path).includes(param.wireName))) {
    return "path parameters must appear in the route";
  }
  let body: GoBody | undefined;
  if (op.body) {
    const planned = requestBody(op.body, ir);
    if (typeof planned === "string") return planned;
    body = planned;
  }
  const successes: GoResponse[] = [];
  const media = new Map<string, Set<string>>();
  for (const response of op.responses.filter((item) => !item.isError).sort((a, b) => statusRank(a.statusCodes) - statusRank(b.statusCodes))) {
    const planned = responseBody(response, ir);
    if (typeof planned === "string") return planned;
    successes.push({ response, ...(planned ? { body: planned } : {}) });
    const key = JSON.stringify(response.statusCodes);
    const seen = media.get(key) ?? new Set<string>();
    media.set(key, seen);
    // Responses sharing a status are told apart by Content-Type: each needs a body with its own media types.
    const types = planned ? planned.contentTypes.map((type) => type.split(";")[0]!.trim().toLowerCase()) : [];
    if (seen.size && (!planned || !types.length || types.some((type) => seen.has(type)) || seen.has(""))) {
      return `several success responses share status ${key} without distinct body content types`;
    }
    if (!types.length) seen.add("");
    for (const type of types) seen.add(type);
  }
  for (const [key, types] of media) {
    const group = successes.filter((success) => JSON.stringify(success.response.statusCodes) === key);
    if (group.length > 1 && group.some((success) => !success.body)) return `several success responses share status ${key} without distinct body content types`;
  }
  if (!successes.length) return "a success response is required";
  const streamed = successes.filter((success) => success.body && isStream(success.body.kind));
  if (streamed.length && successes.length > 1) return "a streamed response must be the only success response";
  for (const error of op.responses.filter((item) => item.isError)) {
    if (error.body && (error.body.stream || error.body.jsonLines || error.body.rawStream)) return "streamed error responses are not supported";
  }
  return { ...(body ? { body } : {}), successes };
}

/**
 * `@meta("go", #{ webSocket: true })` on an operation, interface or namespace: true for a valid WebSocket handshake
 * (GET, no request body, no success body or headers), a reason when it is invalid, false otherwise.
 */
function webSocketOperation(op: OperationIR, group: OperationGroupIR): boolean | string {
  const scopes = mergeScopes(declarationScopes(group.decorators, group.namespaceDecorators), metaScopes(op.decorators));
  const value = resolveMeta(scopes, "go").webSocket;
  if (value === undefined || value === false) return false;
  if (value !== true) return "webSocket metadata must be a boolean";
  if (op.verb !== "get") return "a WebSocket operation must be a GET operation";
  if (op.body) return "a WebSocket operation cannot have a request body";
  if (op.responses.some((response) => !response.isError && (response.body || response.headers.length))) {
    return "a WebSocket operation cannot have a success body or success headers";
  }
  return true;
}

function planWebSocket(op: OperationIR, ir: GoIR): { body?: GoBody; successes: GoResponse[] } | string {
  const reason = parameterReason(op, ir);
  if (reason) return reason;
  const success = op.responses.find((response) => !response.isError)
    ?? { statusCodes: 101, isError: false, headers: [] };
  return { successes: [{ response: success }] };
}

export function isStream(kind: GoBodyKind): boolean {
  return kind === "sse" || kind === "jsonl" || kind === "raw-bytes" || kind === "raw-text";
}
