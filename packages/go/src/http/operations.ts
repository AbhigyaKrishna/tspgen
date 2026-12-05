import type { EventIR, PartIR, ResponseIR, TargetContext, TypeRef } from "@abhigyakrishna/tspgen-core";
import { isDefaultStatus, isFixedStatus } from "@abhigyakrishna/tspgen-core";
import { goDocs } from "../docs.js";
import { goName } from "../naming.js";
import type { GoHTTPOptions } from "../options.js";
import { typeUse, type GoIR, type GoOperation } from "../transform.js";
import type { GoBody, GoBodyKind, GoResponse } from "../transform/model.js";
import { nullShape } from "../validation.js";
import { typedErrorPlan, typedErrors } from "./errors.js";
import { pathSteps } from "./paths.js";
import { optionalType, parameterField, requestName } from "./requests.js";
import { bodyCheckCall, parameterChecks } from "./validation.js";

export type GoRole = "client" | "server";

/** How a parameter's value becomes HTTP text: a text codec, a delimited/exploded list, or JSON text. */
export type GoParameterCodec = "text" | "list" | "json";

function parameterCodec(type: TypeRef): GoParameterCodec {
  if (type.kind === "array") return "list";
  if (type.kind === "map") return "json";
  if (type.kind === "named" || type.kind === "scalar" || type.kind === "literal") return "text";
  return "json";
}

/** JSON-coded parameters are models/records; text unions and enums use the text codec (see goOperations). */
function parameterCodecFor(param: { type: TypeRef }, ir: GoIR): GoParameterCodec {
  const codec = parameterCodec(param.type);
  if (codec !== "text" || param.type.kind !== "named") return codec;
  const ref = param.type;
  const decl = ir.declarations.find((item) => item.id === ref.id);
  return decl?.kind === "enum" || (decl?.kind === "union" && decl.text) ? "text" : "json";
}

function pathExpansion(param: GoOperation["params"][number], ir: GoIR): "list" | "record" | undefined {
  if (param.location !== "path") return undefined;
  if (param.type.kind === "array") return delimiter(param.type) === "," ? "list" : undefined;
  return param.type.kind === "map" && parameterCodecFor({ type: param.type.of }, ir) === "text" ? "record" : undefined;
}

function plainList(type: TypeRef): TypeRef {
  return type.kind === "array" && type.delimiter ? { ...type, delimiter: undefined } : type;
}

function delimiter(type: TypeRef): string {
  if (type.kind !== "array" || !type.delimiter) return ",";
  const named: Record<string, string> = { comma: ",", pipe: "|", pipes: "|", space: " ", tab: "\t", newline: "\n" };
  return named[type.delimiter] ?? type.delimiter;
}

/** Package-local name of a role-specific body or response declaration. */
function localName(op: GoOperation, suffix: string): string {
  return `${op.name}${suffix}`;
}

export interface GoFormPart {
  name: string;
  field: string;
  kind: PartIR["kind"];
  multi: boolean;
  optional: boolean;
  /** Field type (a slice for repeated parts). */
  type: string;
  /** One part's Go type. */
  itemType: string;
  shape: string;
  contentType: string;
}

export interface GoForm {
  name: string;
  parts: GoFormPart[];
}

function formPlan(name: string, parts: PartIR[], ir: GoIR): GoForm {
  return {
    name,
    parts: parts.map((part) => {
      const itemType = part.kind === "file" ? "*File" : typeUse(part.type, ir).text;
      const type = part.multi
        ? `[]${itemType}`
        : part.kind === "file"
          ? itemType
          : optionalType(typeUse(part.type, ir), part.optional);
      return {
        name: part.name,
        field: goName(part.property, ir.options.naming),
        kind: part.kind,
        multi: part.multi,
        optional: part.optional,
        type,
        itemType,
        shape: part.kind === "json" ? nullShape(part.type, ir.api) : "_",
        contentType:
          part.contentTypes[0] ??
          (part.kind === "json" ? "application/json" : part.kind === "file" ? "" : "text/plain"),
      };
    }),
  };
}

export interface GoEventVariant {
  name: string;
  field: string;
  type: string;
  json: boolean;
  shape: string;
  literal?: string;
  terminal: boolean;
}

export interface GoEventType {
  name: string;
  variants: GoEventVariant[];
}

const EVENT_FIELDS = new Set(["Event", "Data", "ID", "Retry"]);

function eventPlan(name: string, events: EventIR[], ir: GoIR): GoEventType {
  const used = new Set<string>();
  return {
    name,
    variants: events.map((event) => {
      let field = goName(event.name === "message" ? "message" : event.name, ir.options.naming) || "Message";
      if (!/^[A-Z]/.test(field)) field = `Event${field}`;
      while (EVENT_FIELDS.has(field) || used.has(field)) field = `${field}Data`;
      used.add(field);
      const literal =
        event.payload.kind === "literal" && event.payload.value !== null ? String(event.payload.value) : undefined;
      const type = typeUse(event.payload, ir);
      return {
        name: event.name,
        field,
        type: literal !== undefined ? "bool" : type.pointer ? type.text : `*${type.text}`,
        json: event.contentType.includes("json") && literal === undefined,
        shape: nullShape(event.payload, ir.api),
        ...(literal !== undefined ? { literal } : {}),
        terminal: event.terminal,
      };
    }),
  };
}

/** Go types of a body for one role; streams differ between client and server. */
export function bodyType(
  body: GoBody,
  ir: GoIR,
  role: GoRole,
  bodyNames: { form: string; event: string },
  response: boolean,
): string {
  switch (body.kind) {
    case "json":
    case "xml":
    case "text":
      return response ? typeUse(body.type, ir).text : optionalType(typeUse(body.type, ir), body.optional);
    case "bytes":
      return "[]byte";
    case "file":
      return "*File";
    case "multipart":
      return `*${bodyNames.form}`;
    case "jsonl": {
      const item = typeUse(body.item!, ir).text;
      if (!response)
        return role === "client" ? `func(yield func(${item}) bool)` : `func(yield func(${item}, error) bool)`;
      return role === "client" ? `*Stream[${item}]` : `func(yield func(${item}, error) bool)`;
    }
    case "sse":
      return role === "client" ? `*Stream[${bodyNames.event}]` : `func(yield func(${bodyNames.event}, error) bool)`;
    case "raw-bytes":
    case "raw-text":
      return response && role === "client" ? "io.ReadCloser" : "io.Reader";
  }
}

export interface GoHeaderPlan {
  field: string;
  wireName: string;
  optional: boolean;
  type: string;
  codec: GoParameterCodec;
  delimiter: string;
  shape: string;
}

export interface GoSuccessPlan {
  status: ResponseIR["statusCodes"];
  /** Other success responses share this status: told apart by Content-Type (client) or the body set (server). */
  shared?: { first: boolean; last: boolean; contentTypes: string[] };
  /** Go condition matching the status in variable `status`. */
  condition: string;
  /** Status written when the service leaves StatusCode unset (the declared or range-start status). */
  defaultStatus: number;
  headers: GoHeaderPlan[];
  body?: {
    kind: GoBodyKind;
    field: string;
    type: string;
    shape: string;
    contentType: string;
    contentTypes: string[];
    /** The field is a pointer to the body's value type (a shared-status scalar body). */
    pointer?: boolean;
    form?: GoForm;
    event?: GoEventType;
    xmlRoot?: string;
    item?: { type: string; shape: string };
    /** A JSON body that is nullable or unknown may be null. */
    nullable: boolean;
  };
}

function statusSuffix(code: ResponseIR["statusCodes"]): string {
  if (isFixedStatus(code)) return String(code);
  if (isDefaultStatus(code)) return "Default";
  return `${code.start}To${code.end}`;
}

export function statusCondition(code: ResponseIR["statusCodes"], field: string): string {
  if (isFixedStatus(code)) return `${field} == ${code}`;
  if (isDefaultStatus(code)) return "true";
  return `${field} >= ${code.start} && ${field} <= ${code.end}`;
}

function headerPlans(response: ResponseIR, ir: GoIR): GoHeaderPlan[] {
  return response.headers.map((header) => ({
    field: goName(`header ${header.name}`, ir.options.naming),
    wireName: header.wireName,
    optional: header.optional,
    type: optionalType(typeUse(plainList(header.type), ir), header.optional),
    codec: parameterCodecFor(header, ir),
    delimiter: delimiter(header.type),
    shape: nullShape(header.type, ir.api),
  }));
}

function successPlans(op: GoOperation, ir: GoIR, role: GoRole): GoSuccessPlan[] {
  const bodies = op.successes.filter((success) => success.body);
  const types = bodies.map((success) => bodyType(success.body!, ir, role, names(op, success, true), true));
  const sharedBody = new Set(types).size <= 1 && new Set(bodies.map((success) => success.body!.kind)).size <= 1;
  const fieldsByHeader = new Map<string, string>();
  const byStatus = new Map<string, GoResponse[]>();
  for (const success of op.successes) {
    const key = JSON.stringify(success.response.statusCodes);
    byStatus.set(key, [...(byStatus.get(key) ?? []), success]);
  }
  return op.successes.map((success) => {
    const group = byStatus.get(JSON.stringify(success.response.statusCodes))!;
    const shared = group.length > 1;
    const headers = headerPlans(success.response, ir).map((header) => {
      const existing = fieldsByHeader.get(header.field);
      if (existing && existing !== header.type)
        return { ...header, field: `${header.field}${statusSuffix(success.response.statusCodes)}` };
      fieldsByHeader.set(header.field, header.type);
      return header;
    });
    const code = success.response.statusCodes;
    const plan: GoSuccessPlan = {
      status: code,
      condition: statusCondition(code, "status"),
      defaultStatus: isFixedStatus(code) ? code : isDefaultStatus(code) ? 200 : code.start,
      headers,
      ...(shared
        ? {
            shared: {
              first: group[0] === success,
              last: group[group.length - 1] === success,
              contentTypes: success.body?.contentTypes ?? [],
            },
          }
        : {}),
    };
    if (success.body) {
      const body = success.body;
      const n = names(op, success, true);
      plan.body = {
        kind: body.kind,
        field: sharedBody
          ? "Body"
          : `Body${statusSuffix(code)}${shared ? mediaSuffix(body.contentTypes[0] ?? body.kind) : ""}`,
        type: shared ? nillable(bodyType(body, ir, role, n, true)) : bodyType(body, ir, role, n, true),
        ...(shared && !isNillable(bodyType(body, ir, role, n, true)) ? { pointer: true } : {}),
        shape: body.kind === "json" ? nullShape(body.type, ir.api) : "_",
        contentType: body.contentTypes[0] ?? defaultContentType(body.kind),
        contentTypes: body.contentTypes,
        ...(body.xmlRoot ? { xmlRoot: body.xmlRoot } : {}),
        nullable: body.kind === "json" && (body.type.kind === "nullable" || body.type.kind === "unknown"),
        ...(body.kind === "multipart" ? { form: formPlan(n.form, body.parts ?? [], ir) } : {}),
        ...(body.kind === "sse" && success.response.body?.stream?.events
          ? { event: eventPlan(n.event, success.response.body.stream.events, ir) }
          : {}),
        ...(body.item ? { item: { type: typeUse(body.item, ir).text, shape: nullShape(body.item, ir.api) } } : {}),
      };
    }
    return plan;
  });
}

/** `application/octet-stream` → `OctetStream`, `application/merge-patch+json` → `MergePatchJSON`. */
function mediaSuffix(contentType: string): string {
  const subtype = contentType.split(";")[0].split("/").pop() ?? contentType;
  return subtype
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => (part.toLowerCase() === "json" ? "JSON" : part[0].toUpperCase() + part.slice(1)))
    .join("");
}

function isNillable(type: string): boolean {
  return /^(\*|\[\]|map\[|func\(|io\.|any$)/.test(type);
}

function nillable(type: string): string {
  return isNillable(type) ? type : `*${type}`;
}

function names(op: GoOperation, success: GoResponse | undefined, response: boolean): { form: string; event: string } {
  const suffix = success && op.successes.length > 1 ? statusSuffix(success.response.statusCodes) : "";
  return {
    form: localName(op, response ? `Response${suffix}Form` : "Form"),
    event: success?.response.body?.stream?.events ? localName(op, "Event") : "SSEMessage",
  };
}

export function defaultContentType(kind: GoBodyKind): string {
  switch (kind) {
    case "json":
      return "application/json";
    case "xml":
      return "application/xml";
    case "text":
      return "text/plain";
    case "bytes":
    case "file":
    case "raw-bytes":
      return "application/octet-stream";
    case "raw-text":
      return "text/plain";
    case "multipart":
      return "multipart/form-data";
    case "jsonl":
      return "application/jsonl";
    case "sse":
      return "text/event-stream";
  }
}

/** Wire types and validation shared by all HTTP transports. */
export function httpOperationPlan(op: GoOperation, ir: GoIR, ctx: TargetContext, options: GoHTTPOptions, role: GoRole) {
  const checks = parameterChecks(op, ir);
  const errors = options.errors === "typed" ? typedErrors(op, ir, ctx) : [];
  const successes = successPlans(op, ir, role);
  const bodyNames = names(op, undefined, false);
  const requestBody = op.body
    ? {
        kind: op.body.kind,
        optional: op.body.optional,
        nullable: op.body.kind === "json" && (op.body.type.kind === "nullable" || op.body.type.kind === "unknown"),
        shape: op.body.kind === "json" ? nullShape(op.body.type, ir.api) : "_",
        ...(op.body.xmlRoot ? { xmlRoot: op.body.xmlRoot } : {}),
        check:
          op.body.kind === "json" || op.body.kind === "xml" || op.body.kind === "text"
            ? bodyCheckCall(op, ir)
            : undefined,
        type: bodyType(op.body, ir, role, bodyNames, false),
        contentType: op.body.contentTypes[0] ?? defaultContentType(op.body.kind),
        contentTypes: op.body.contentTypes,
        ...(op.body.kind === "multipart" ? { form: formPlan(bodyNames.form, op.body.parts ?? [], ir) } : {}),
        ...(op.body.item
          ? { item: { type: typeUse(op.body.item, ir).text, shape: nullShape(op.body.item, ir.api) } }
          : {}),
      }
    : undefined;
  const fields: { name: string; type: string; docs?: string[] }[] = op.params.map((param) => ({
    ...(goDocs(param) ? { docs: goDocs(param)!.split("\n") } : {}),
    name: parameterField(param, ir),
    // A parameter's delimiter is applied by the parameter codec; its field stays a plain slice.
    type: optionalType(typeUse(plainList(param.type), ir), param.optional),
  }));
  if (requestBody)
    fields.push({ name: "Body", type: requestBody.type, ...(op.body?.docs ? { docs: op.body.docs.split("\n") } : {}) });
  const simple = op.simple;
  const success = successes[0];
  const responseName = localName(op, "Response");
  return {
    id: op.id,
    name: op.name,
    verb: op.verb,
    path: op.path,
    pathSteps: pathSteps(op),
    status: op.status,
    simple,
    webSocket: op.webSocket === true,
    /** Media types to accept when another operation shares the route. */
    accept: op.shared ? [...new Set(op.successes.flatMap((item) => item.body?.contentTypes ?? []))] : [],
    imports: operationTypeImports(op, ir),
    docs: op.docs?.split("\n") ?? [],
    request: { name: requestName(op, options), fields },
    params: op.params.map((param, index) => ({
      field: parameterField(param, ir),
      wireName: param.wireName,
      location: param.location,
      optional: param.optional,
      literal: param.type.kind === "literal",
      check: checks[index],
      codec: parameterCodecFor(param, ir),
      explode: param.explode,
      /** A path list or flat record, expanded per RFC 6570 rather than as one value. */
      expansion: pathExpansion(param, ir),
      delimiter: delimiter(param.type),
      shape: nullShape(param.type, ir.api),
    })),
    body: requestBody,
    successes,
    /** Simple operations return the body type directly; others return *<Op>Response. */
    responseType: op.webSocket ? undefined : simple ? success.body?.type : `*${responseName}`,
    responseShape: simple && success.body ? success.body.shape : "?_",
    response:
      simple || op.webSocket
        ? undefined
        : {
            name: responseName,
            headers: dedupe(successes.flatMap((item) => item.headers)),
            bodies: dedupeBodies(successes.flatMap((item) => (item.body ? [item.body] : []))),
          },
    forms: [requestBody?.form, ...successes.map((item) => item.body?.form)].filter((form): form is GoForm => !!form),
    events: successes.flatMap((item) => (item.body?.event ? [item.body.event] : [])),
    errors: errors.map((error) => ({
      ...typedErrorPlan(error, ir, role),
      response: error.response,
      ...(error.xmlRoot ? { xmlRoot: error.xmlRoot } : {}),
      shape: error.body ? nullShape(error.body, ir.api) : undefined,
      imports: error.body ? (typeUse(error.body, ir).imports ?? []) : [],
    })),
  };
}

function dedupe(headers: GoHeaderPlan[]): GoHeaderPlan[] {
  const seen = new Map<string, GoHeaderPlan>();
  for (const header of headers) if (!seen.has(header.field)) seen.set(header.field, header);
  return [...seen.values()];
}

function dedupeBodies<T extends { field: string }>(bodies: T[]): T[] {
  const seen = new Map<string, T>();
  for (const body of bodies) if (!seen.has(body.field)) seen.set(body.field, body);
  return [...seen.values()];
}

function operationTypeImports(op: GoOperation, ir: GoIR): string[] {
  const refs: TypeRef[] = op.params.map((param) => param.type);
  if (op.body) {
    if (op.body.item) refs.push(op.body.item);
    else if (["json", "xml", "text"].includes(op.body.kind)) refs.push(op.body.type);
    for (const part of op.body.parts ?? []) if (part.kind !== "file") refs.push(part.type);
  }
  for (const success of op.successes) {
    refs.push(...success.response.headers.map((header) => header.type));
    const body = success.body;
    if (!body) continue;
    if (body.item) refs.push(body.item);
    else if (["json", "xml", "text"].includes(body.kind)) refs.push(body.type);
    for (const part of body.parts ?? []) if (part.kind !== "file") refs.push(part.type);
    for (const event of success.response.body?.stream?.events ?? []) refs.push(event.payload);
  }
  const imports = refs.flatMap((ref) => typeUse(ref, ir).imports ?? []);
  const streams = [op.body, ...op.successes.map((success) => success.body)].some((body) =>
    body?.kind?.startsWith("raw"),
  );
  return [...new Set([...imports, ...(streams ? ["io"] : [])])];
}

export type GoHTTPOperation = ReturnType<typeof httpOperationPlan>;

/** Whether the operation's declarations mention a type from the models package. */
export function referencesModels(op: GoHTTPOperation): boolean {
  const types = [
    op.responseType,
    ...op.request.fields.map((field) => field.type),
    ...op.errors.map((error) => error.bodyType),
    ...(op.response?.headers.map((header) => header.type) ?? []),
    ...(op.response?.bodies.map((body) => body.type) ?? []),
    ...op.forms.flatMap((form) => form.parts.map((part) => part.type)),
    ...op.events.flatMap((event) => event.variants.map((variant) => variant.type)),
  ];
  return types.some((type) => type?.includes("models."));
}
