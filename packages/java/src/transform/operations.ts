import { NoTarget, type Program } from "@typespec/compiler";
import {
  authDocs,
  authKind,
  declarationScopes,
  isFixedStatus,
  isXmlBody,
  isXmlMediaType,
  mergeScopes,
  metaScopes,
  pathTemplateSegments,
  resolveMeta,
  type ApiIR,
  type AuthIR,
  type BodyIR,
  type OperationGroupIR,
  type OperationIR,
  type PagingFieldIR,
  type PagingIR,
  type PartIR,
  type ResponseIR,
  type StreamIR,
  type TypeRef,
} from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic } from "../lib.js";
import {
  getterName,
  javaConstName,
  javaFieldName,
  javaMethodName,
  javaTypeName,
  packagePath,
  setterName,
  uniqueName,
} from "../naming.js";
import type { DeclarationBuilder } from "./declarations.js";
import type {
  JavaAuth,
  JavaBody,
  JavaBodyKind,
  JavaEvent,
  JavaForm,
  JavaGroup,
  JavaOperation,
  JavaPaging,
  JavaPagingField,
  JavaParam,
  JavaPart,
  JavaPathPiece,
  JavaResponse,
  JavaService,
} from "./model.js";
import type { TypeMapper } from "./types.js";
import { Unsupported } from "./unsupported.js";
import type { XmlBuilder } from "./xml.js";

const RESERVED_ARGS = new Set([
  "ctx",
  "request",
  "response",
  "service",
  "authenticator",
  "result",
  "error",
  "args",
  "spec",
  "websocket",
  "session",
  "conditions",
  "nullProperties",
  "listener",
  "java",
  "javax",
  "jakarta",
  "org",
  "com",
  "io",
  "net",
]);

function isJson(contentType: string | undefined): boolean {
  return contentType === undefined || /[/+]json(\s*;|$)/i.test(contentType);
}

function stripNull(ref: TypeRef): TypeRef {
  return ref.kind === "nullable" ? ref.of : ref;
}

function isBytes(ref: TypeRef): boolean {
  const r = stripNull(ref);
  return r.kind === "file" || (r.kind === "scalar" && r.name === "bytes");
}

function isString(ref: TypeRef): boolean {
  const r = stripNull(ref);
  return (r.kind === "scalar" && r.name === "string") || (r.kind === "literal" && typeof r.value === "string");
}

/** Dates in headers are HTTP dates unless `@encode` says otherwise. */
function headerDate(ref: TypeRef): TypeRef {
  if (ref.kind === "nullable") return { ...ref, of: headerDate(ref.of) };
  if (ref.kind !== "scalar" || !/^(utc|offset)DateTime$/.test(ref.name) || ref.wireEncoding || ref.custom?.wireEncoding)
    return ref;
  return { ...ref, wireEncoding: { name: "rfc7231", type: "string" } };
}

function mediaType(contentTypes: string[], fallback: string): string {
  const first = contentTypes[0] ?? fallback;
  return isXmlMediaType(first) ? (contentTypes.find((t) => !isXmlMediaType(t) && isJson(t)) ?? first) : first;
}

function literals(ref: TypeRef, types: ApiIR["types"]): string[] | undefined {
  if (ref.kind === "nullable") return literals(ref.of, types);
  if (ref.kind === "literal") return typeof ref.value === "string" ? [ref.value] : undefined;
  if (ref.kind !== "named") return undefined;
  const type = types.find((t) => t.id === ref.id);
  if (type?.kind === "enum")
    return type.members.every((m) => typeof m.value === "string")
      ? type.members.map((m) => String(m.value))
      : undefined;
  if (type?.kind !== "union") return undefined;
  const values = type.variants.map((v) => literals(v.type, types));
  return values.every((v) => v !== undefined) ? values.flat() : undefined;
}

const STREAM_KINDS = new Set<JavaBodyKind>(["sse", "jsonl", "raw-bytes", "raw-text"]);

export function isStreamKind(kind: JavaBodyKind | undefined): boolean {
  return kind !== undefined && STREAM_KINDS.has(kind);
}

export function routeKey(op: { verb: string; path: string }): string {
  return `${op.verb} ${op.path.replaceAll(/\{[^}]*\}/g, "{}")}`;
}

/** Builds HTTP operations, multipart forms, paging metadata and auth tables shared by all Java targets. */
export class OperationBuilder {
  readonly forms: JavaForm[] = [];
  private readonly formsById = new Map<string, JavaForm>();
  private api: ApiIR | undefined;

  constructor(
    private readonly program: Program,
    private readonly mapper: TypeMapper,
    private readonly docs: boolean,
    private readonly validation: boolean,
    private readonly modelsPkg: string,
    private readonly runtimePkg: string,
    private readonly types: DeclarationBuilder,
    readonly xml: XmlBuilder,
  ) {}

  services(api: ApiIR): JavaService[] {
    this.api = api;
    const usedSpecs = new Set<string>();
    const usedServices = new Set<string>();
    const reservedServiceNames = new Set<string>(api.services.map((s) => javaTypeName(s.name, "Api").toLowerCase()));
    const usedGroups = new Set<string>(reservedServiceNames);

    return api.services.map((service) => {
      const svcName = uniqueName(javaTypeName(service.name, "Api"), usedServices, true);
      usedGroups.add(svcName.toLowerCase());
      const prefix = api.services.length > 1 ? `${javaConstName(service.name)}_` : "";
      const auth = new Map<string, JavaAuth>();
      const usedAuth = new Set<string>([
        "baseUrl",
        "headers",
        "timeout",
        "httpClient",
        "onUnauthorized",
        "customAuth",
        "sseReconnect",
        "retryPolicy",
        "apiVersion",
        "openTelemetry",
      ]);
      for (const scheme of service.auth) {
        if (scheme.type === "noAuth") continue;
        auth.set(scheme.id, this.auth(scheme, usedAuth));
      }

      const usedGroupAttrs = new Set<string>(["close", "builder"]);
      const groups: JavaGroup[] = service.groups.map((g) => {
        const rawGroup = javaTypeName(g.name, "Operations");
        const baseGroup = usedGroups.has(rawGroup.toLowerCase()) ? `${rawGroup}Operations` : rawGroup;
        const gName = uniqueName(baseGroup, usedGroups, true);
        const gAttr = uniqueName(javaMethodName(g.name, "operations"), usedGroupAttrs);
        const usedOps = new Set<string>(["close"]);
        const operations = g.operations.flatMap((op) => {
          try {
            const operation = this.operation(op, g, gName, auth, usedOps);
            operation.spec = uniqueName(javaConstName(`${prefix}${g.name}_${operation.name}`), usedSpecs);
            return [operation];
          } catch (error) {
            if (!(error instanceof Unsupported)) throw error;
            reportDiagnostic(this.program, {
              code: "unsupported-operation",
              format: { id: op.id, reason: error.message },
              target: NoTarget,
            });
            return [];
          }
        });
        return {
          id: g.id,
          name: gName,
          attr: gAttr,
          ...(this.docs && g.docs ? { docs: g.docs } : {}),
          operations,
        };
      });

      const routes = groups.flatMap((g) => g.operations);
      for (const op of routes) {
        const shared = routes.filter((o) => routeKey(o) === routeKey(op)).length > 1;
        const xml = op.responses.some((r) => !r.isError && r.body?.kind === "xml");
        const declared = op.params.some((p) => p.location === "header" && p.wireName.toLowerCase() === "accept");
        if ((shared || xml) && !declared && op.produces.length) op.accept = op.produces.join(", ");
      }

      return {
        id: service.id,
        name: svcName,
        authTable: uniqueName(javaConstName(`${prefix}AUTH`), usedSpecs),
        ...(this.docs && service.docs ? { docs: service.docs } : {}),
        servers: service.servers,
        auth: [...auth.values()],
        groups,
      };
    });
  }

  private auth(scheme: AuthIR, used: Set<string>): JavaAuth {
    const kind = authKind(scheme);
    const attr = uniqueName(javaFieldName(scheme.id, "auth"), used);
    if (!kind) {
      return {
        id: scheme.id,
        attr,
        kind: "custom",
        location: "header",
        wireName: scheme.name ?? scheme.id,
        docs: `Custom ${scheme.type} scheme '${scheme.id}', applied by the customAuth hook.`,
      };
    }
    const location = kind === "apiKey" ? (scheme.in ?? "header") : "header";
    return {
      id: scheme.id,
      attr,
      kind,
      location,
      wireName: kind === "apiKey" ? (scheme.name ?? scheme.id) : "Authorization",
      docs: authDocs(scheme, kind),
    };
  }

  private param(p: OperationIR["params"][number], usedArgs: Set<string>): JavaParam {
    const inner = stripNull(p.type);
    const array = inner.kind === "array";
    const textual = this.mapper.isTextual(inner) || (array && this.mapper.isTextual(inner.of));
    const item = inner.kind === "array" ? stripNull(inner.of) : inner;
    if (item.kind === "file") throw new Unsupported(`file parameter '${p.name}'`);
    if (inner.kind === "unknown") throw new Unsupported(`unknown-typed parameter '${p.name}'`);
    const json = !textual;
    const effectiveRef = p.location === "header" ? headerDate(p.type) : p.type;
    const type = this.mapper.javaType(effectiveRef);
    const codecExpr = this.mapper.codecExpr(effectiveRef, p.name);
    const checks = this.validation ? this.mapper.validationChecks(effectiveRef, p.constraints, p.name, "v") : [];

    return {
      name: uniqueName(javaFieldName(p.name, "param"), usedArgs),
      wireName: p.wireName,
      location: p.location,
      type,
      codecExpr,
      optional: p.optional,
      array: array && !json,
      explode: p.explode,
      delimiter: inner.kind === "array" ? (inner.delimiter ?? ",") : ",",
      ...(inner.kind === "array"
        ? {
            itemType: this.mapper.javaType(inner.of),
            itemCodecExpr: this.mapper.codecExpr(inner.of, `${p.name}[]`),
          }
        : {}),
      ...(json ? { json: true } : {}),
      checks,
      ...(this.docs && p.docs ? { docs: p.docs } : {}),
      ...(p.deprecated !== undefined ? { deprecated: p.deprecated } : {}),
    };
  }

  private operation(
    op: OperationIR,
    group: OperationGroupIR,
    groupName: string,
    auth: Map<string, JavaAuth>,
    usedOps: Set<string>,
  ): JavaOperation {
    const usedArgs = new Set<string>(RESERVED_ARGS);
    const rootPkgSeg = this.modelsPkg.split(".")[0];
    if (rootPkgSeg) usedArgs.add(rootPkgSeg);
    const declared = op.params.filter(
      (p) => !(p.location === "header" && p.wireName.toLowerCase() === "content-type" && op.body),
    );
    const params = declared.map((p) => this.param(p, usedArgs));
    const name = uniqueName(javaMethodName(op.name, "call"), usedOps);
    const webSocket = this.webSocket(op, group);
    const stem = `${groupName}${javaTypeName(op.name)}`;
    const body = op.body ? this.body(op.body, usedArgs, stem) : undefined;
    const pieces = this.pieces(op, params);
    const responses = op.responses.map((r) => this.response(r, stem));
    const successes = responses.filter((r) => !r.isError);
    if (responses.some((r) => r.isError && isStreamKind(r.body?.kind))) {
      throw new Unsupported("streamed error responses");
    }

    const streamed = successes.filter((r) => isStreamKind(r.body?.kind));
    const fixed = successes.find((r) => isFixedStatus(r.statusCodes));
    const range = successes.find((r) => typeof r.statusCodes === "object");
    const defaultStatus = webSocket
      ? 101
      : fixed
        ? (fixed.statusCodes as number)
        : range && typeof range.statusCodes === "object"
          ? range.statusCodes.start
          : 200;

    const mixed = streamed.length > 0 && successes.length > 1;
    const bodyTypes = [
      ...new Set(
        successes.map((r) => {
          if (!r.body) return "java.lang.Void";
          if (mixed && isStreamKind(r.body.kind)) return `${this.runtimePkg}.ApiStream<${r.body.type}>`;
          return r.body.type;
        }),
      ),
    ];
    const successType =
      bodyTypes.length === 0 ? "java.lang.Void" : bodyTypes.length === 1 ? bodyTypes[0] : "java.lang.Object";

    const reply =
      mixed ||
      (!streamed.length &&
        (new Set(successes.map((r) => statusKey(r.statusCodes))).size > 1 ||
          successes.some((r) => r.headers.length > 0) ||
          bodyTypes.length > 1));

    const options = op.auth?.options.map((o) => o.filter((id) => auth.has(id)));
    const paging = op.paging && !webSocket ? this.paging(op, op.paging, params) : undefined;

    return {
      id: op.id,
      spec: "",
      name,
      verb: op.verb,
      path: op.path,
      pieces,
      ...(this.docs && op.docs ? { docs: op.docs } : {}),
      ...(op.deprecated !== undefined ? { deprecated: op.deprecated } : {}),
      params,
      ...(body ? { body } : {}),
      responses,
      defaultStatus,
      successType,
      reply,
      ...(streamed.length && !mixed ? { stream: streamed[0].body!.kind } : {}),
      ...(webSocket ? { webSocket: true } : {}),
      ...(paging ? { paging } : {}),
      ...(op.body ? { consumes: [...new Set(op.body.contentTypes), ...(op.body.optional ? [null] : [])] } : {}),
      produces: this.produces(op),
      ...(options && op.auth ? { auth: options.map((o) => o.map((id) => auth.get(id)!.attr)) } : {}),
    };
  }

  private produces(op: OperationIR): string[] {
    const accept = op.params.find((p) => p.location === "header" && p.wireName.toLowerCase() === "accept");
    const declared = accept ? literals(accept.type, this.api?.types ?? []) : undefined;
    return [...new Set(declared ?? op.responses.filter((r) => !r.isError).flatMap((r) => r.body?.contentTypes ?? []))];
  }

  private webSocket(op: OperationIR, group: OperationGroupIR): boolean {
    const scopes = mergeScopes(
      declarationScopes(group.decorators, group.namespaceDecorators),
      metaScopes(op.decorators),
    );
    const value = resolveMeta(scopes, "java").webSocket;
    if (value === undefined || value === false) return false;
    if (value !== true) throw new Unsupported("webSocket metadata must be a boolean");
    if (op.verb !== "get") throw new Unsupported("a WebSocket operation must be a GET operation");
    if (op.body) throw new Unsupported("a WebSocket operation cannot have a request body");
    if (op.responses.some((r) => !r.isError && (r.body !== undefined || r.headers.length > 0))) {
      throw new Unsupported("a WebSocket operation cannot have a success body or success headers");
    }
    return true;
  }

  private paging(op: OperationIR, paging: PagingIR, params: JavaParam[]): JavaPaging | undefined {
    const warn = (reason: string) => {
      reportDiagnostic(this.program, { code: "unsupported-paging", format: { id: op.id, reason }, target: NoTarget });
      return undefined;
    };
    if (op.responses.filter((r) => !r.isError).length > 1) return warn("the operation has several success responses");

    const toField = (field: PagingFieldIR): JavaPagingField | undefined => {
      if (field.location === "body") {
        return {
          kind: "body",
          steps: field.path.map((s) => ({
            getter: getterName(javaFieldName(s.name)),
            wireName: s.wireName,
          })),
        };
      }
      return field.header ? { kind: "header", header: field.header } : undefined;
    };

    const findParam = (p: { location: string; name: string } | undefined) => {
      if (!p) return undefined;
      if (p.location === "body") return null;
      const expected = javaFieldName(p.name);
      const found = params.find((x) => x.name === expected || x.wireName === p.name);
      return found ? { paramName: found.name, paramType: found.type } : null;
    };

    const items = toField(paging.items);
    if (items?.kind !== "body") return warn("its items are not in the response body");
    const nextLink = paging.nextLink ? toField(paging.nextLink) : undefined;

    let token: JavaPaging["token"];
    if (paging.continuationToken) {
      const response = toField(paging.continuationToken.response);
      const req = findParam(paging.continuationToken.request);
      if (!response || !req) return warn("its continuation token is not sent back as a parameter");
      token = { response, paramName: req.paramName, paramType: req.paramType };
    }

    const offset = findParam(paging.offset);
    const pageIndex = findParam(paging.pageIndex);
    const pageSize = findParam(paging.pageSize);
    if (offset === null || pageIndex === null || pageSize === null)
      return warn("a paging parameter is in the request body");

    const prevLink = paging.prevLink ? toField(paging.prevLink) : undefined;
    const firstLink = paging.firstLink ? toField(paging.firstLink) : undefined;
    const lastLink = paging.lastLink ? toField(paging.lastLink) : undefined;

    return {
      items: items.steps,
      ...(nextLink ? { nextLink } : {}),
      ...(prevLink ? { prevLink } : {}),
      ...(firstLink ? { firstLink } : {}),
      ...(lastLink ? { lastLink } : {}),
      ...(token ? { token } : {}),
      ...(offset ? { offset } : {}),
      ...(pageIndex ? { pageIndex } : {}),
      ...(pageSize ? { pageSize } : {}),
      itemType: this.mapper.javaType(paging.itemType),
    };
  }

  private form(id: string, name: string, parts: PartIR[], tuple: boolean): JavaForm {
    const existing = this.formsById.get(id);
    if (existing) return existing;
    const usedFields = new Set<string>();
    const javaParts: JavaPart[] = parts.map((part, idx) => {
      if (part.kind === "json" && isXmlBody(part.contentTypes)) {
        throw new Unsupported(`the XML part '${part.name}' of a multipart body`);
      }
      const elementType = part.kind === "file" ? `${this.runtimePkg}.ApiFile` : this.mapper.javaType(part.type);
      const fieldType = part.multi ? `java.util.List<${elementType}>` : elementType;
      const codecExpr =
        part.kind === "file"
          ? `${this.runtimePkg}.ModelJson.API_FILE`
          : this.mapper.codecExpr(part.type, `${id}.${part.name}`);
      const wire = part.name || `part${idx + 1}`;
      const fName = uniqueName(
        tuple && !part.property ? `item${idx + 1}` : javaFieldName(part.property || wire),
        usedFields,
      );
      return {
        field: fName,
        getter: getterName(fName),
        setter: setterName(fName),
        wire,
        kind: part.kind,
        multi: part.multi,
        optional: part.optional,
        elementType,
        fieldType,
        codecExpr,
        ...(part.contentTypes[0] ? { contentType: part.contentTypes[0] } : {}),
        ...(this.docs && part.docs ? { docs: part.docs } : {}),
      };
    });

    let formName = javaTypeName(name, "Form");
    while (this.types.taken(formName)) formName = `${formName}Form`;
    const claimed = this.types.claimName(formName, id);
    const form: JavaForm = {
      id,
      name: claimed,
      packageName: this.modelsPkg,
      packagePath: packagePath(this.modelsPkg),
      fqn: `${this.modelsPkg}.${claimed}`,
      parts: javaParts,
      tuple,
    };
    this.formsById.set(id, form);
    this.forms.push(form);
    return form;
  }

  private formName(ref: TypeRef, fallback: string): { id: string; name: string } {
    if (ref.kind === "named") {
      const declared = this.types.declaredName(ref.id);
      if (declared) return { id: ref.id, name: declared };
    }
    return { id: fallback, name: fallback };
  }

  private body(b: BodyIR, usedArgs: Set<string>, stem: string): JavaBody {
    const name = uniqueName(javaFieldName(b.name ?? "body", "body"), usedArgs);
    const docs = this.docs && b.docs ? { docs: b.docs } : {};
    const mergePatch = b.contentTypes.some((c) => /^application\/merge-patch\+json(\s*;|$)/i.test(c));

    if (b.kind === "multipart") {
      if (!b.parts?.length) throw new Unsupported("a multipart body without parts");
      const named = this.formName(b.type, `${stem}Form`);
      const form = this.form(named.id, named.name, b.parts, b.tupleMultipart === true);
      return {
        name,
        type: form.fqn,
        codecExpr: `${this.runtimePkg}.ModelJson.ANY`,
        kind: "multipart",
        contentType: b.contentTypes[0] ?? "multipart/form-data",
        optional: b.optional,
        mergePatch: false,
        form,
        ...docs,
      };
    }
    if (b.jsonLines) {
      return {
        name,
        type: this.mapper.javaType(b.jsonLines),
        codecExpr: this.mapper.codecExpr(b.jsonLines, `${stem}.body`),
        kind: "jsonl",
        contentType: b.contentTypes[0] ?? "application/jsonl",
        optional: b.optional,
        mergePatch: false,
        ...docs,
      };
    }
    if (b.rawStream) {
      const isB = b.rawStream === "bytes";
      return {
        name,
        type: isB ? "byte[]" : "java.lang.String",
        codecExpr: isB ? `${this.runtimePkg}.ModelJson.BYTES_BASE64` : `${this.runtimePkg}.ModelJson.STRING`,
        kind: isB ? "raw-bytes" : "raw-text",
        contentType: b.contentTypes[0] ?? (isB ? "application/octet-stream" : "text/plain"),
        optional: b.optional,
        mergePatch: false,
        ...docs,
      };
    }
    if (b.kind === "file") {
      return {
        name,
        type: `${this.runtimePkg}.ApiFile`,
        codecExpr: `${this.runtimePkg}.ModelJson.API_FILE`,
        kind: "file",
        contentType: b.file?.contentTypes[0] ?? b.contentTypes[0] ?? "application/octet-stream",
        optional: b.optional,
        mergePatch: false,
        ...docs,
      };
    }

    const contentType = mediaType(b.contentTypes, "application/json");
    const kind = this.payloadKind(b.type, contentType);
    const type = kind === "bytes" ? "byte[]" : this.mapper.javaType(b.type);
    const codecExpr =
      kind === "bytes" ? `${this.runtimePkg}.ModelJson.BYTES_BASE64` : this.mapper.codecExpr(b.type, `${stem}.body`);
    return {
      name,
      type,
      codecExpr,
      kind,
      contentType,
      optional: b.optional,
      mergePatch,
      ...docs,
      ...(kind === "xml" ? { xml: this.xml.body(b.type) } : {}),
    };
  }

  private payloadKind(ref: TypeRef, contentType: string): JavaBodyKind {
    if (isBytes(ref) && !isJson(contentType)) return "bytes";
    if (isJson(contentType)) return "json";
    if (isXmlMediaType(contentType) && !isString(ref)) return "xml";
    if (this.mapper.isTextual(ref)) return "text";
    throw new Unsupported(`content type '${contentType}' needs a text-compatible or bytes body`);
  }

  private events(stream: StreamIR): JavaEvent[] | undefined {
    const xml = stream.events?.find((e) => isXmlMediaType(e.contentType) && !this.mapper.isTextual(e.payload));
    if (xml) throw new Unsupported(`the XML payload of event '${xml.name}'`);
    return stream.events?.map((e) => ({
      name: e.name,
      type: this.mapper.javaType(e.payload),
      codecExpr: this.mapper.codecExpr(e.payload, `event.${e.name}`),
      kind: isJson(e.contentType) && !e.contentType.startsWith("text/") ? "json" : "text",
      terminal: e.terminal,
    }));
  }

  private response(r: ResponseIR, stem: string): JavaResponse {
    const b = r.body;
    let body: JavaResponse["body"];
    if (b?.stream) {
      const events = this.events(b.stream);
      const uniqueTypes = events?.length ? [...new Set(events.map((e) => e.type))] : ["java.lang.String"];
      const payloadType = uniqueTypes.length === 1 ? uniqueTypes[0] : "java.lang.Object";
      body = {
        type: `${this.runtimePkg}.SseEvent<${payloadType}>`,
        codecExpr: `${this.runtimePkg}.ModelJson.ANY`,
        kind: "sse",
        contentType: "text/event-stream",
        ...(events ? { events } : {}),
      };
    } else if (b?.jsonLines) {
      body = {
        type: this.mapper.javaType(b.jsonLines),
        codecExpr: this.mapper.codecExpr(b.jsonLines, `${stem}.response`),
        kind: "jsonl",
        contentType: b.contentTypes[0] ?? "application/jsonl",
      };
    } else if (b?.rawStream) {
      const isB = b.rawStream === "bytes";
      body = {
        type: isB ? "byte[]" : "java.lang.String",
        codecExpr: isB ? `${this.runtimePkg}.ModelJson.BYTES_BASE64` : `${this.runtimePkg}.ModelJson.STRING`,
        kind: isB ? "raw-bytes" : "raw-text",
        contentType: b.contentTypes[0] ?? (isB ? "application/octet-stream" : "text/plain"),
      };
    } else if (b?.multipart) {
      const named = this.formName(b.type, `${stem}ResponseForm`);
      const form = this.form(`${named.id}#response`, named.name, b.multipart.parts, b.multipart.tuple);
      body = {
        type: form.fqn,
        codecExpr: `${this.runtimePkg}.ModelJson.ANY`,
        kind: "multipart",
        contentType: b.contentTypes[0] ?? "multipart/form-data",
        form,
      };
    } else if (b?.file) {
      body = {
        type: `${this.runtimePkg}.ApiFile`,
        codecExpr: `${this.runtimePkg}.ModelJson.API_FILE`,
        kind: "file",
        contentType: b.file.contentTypes[0] ?? b.contentTypes[0] ?? "application/octet-stream",
      };
    } else if (b) {
      const contentType = mediaType(b.contentTypes, "application/json");
      const kind = this.payloadKind(b.type, contentType);
      const type = kind === "bytes" ? "byte[]" : this.mapper.javaType(b.type);
      const codecExpr =
        kind === "bytes"
          ? `${this.runtimePkg}.ModelJson.BYTES_BASE64`
          : this.mapper.codecExpr(b.type, `${stem}.response`);
      body = {
        type,
        codecExpr,
        kind,
        contentType,
        ...(kind === "xml" ? { xml: this.xml.body(b.type) } : {}),
      };
    }

    const usedHeaders = new Set<string>();
    return {
      statusCodes: r.statusCodes,
      isError: r.isError,
      ...(body ? { body } : {}),
      headers: r.headers
        .filter((h) => h.wireName.toLowerCase() !== "content-type")
        .map((h) => {
          const eff = headerDate(h.type);
          return {
            name: uniqueName(javaFieldName(h.name, "header"), usedHeaders),
            wireName: h.wireName,
            type: this.mapper.javaType(eff),
            codecExpr: this.mapper.codecExpr(eff, `${stem}.header.${h.name}`),
            optional: h.optional,
          };
        }),
      ...(r.description ? { description: r.description } : {}),
    };
  }

  private pieces(op: OperationIR, params: JavaParam[]): JavaPathPiece[] {
    const segments = pathTemplateSegments(op.uriTemplate ?? op.path);
    const pieces: JavaPathPiece[] = [];
    for (const segment of segments) {
      const own = segment.length === 1 && segment[0].kind === "param" && segment[0].operator === "/";
      if (!own) pieces.push({ kind: "literal", text: "/" });
      for (const piece of segment) {
        if (piece.kind === "literal") {
          pieces.push({ kind: "literal", text: piece.text });
          continue;
        }
        const param = params.find((p) => p.location === "path" && p.wireName === piece.name);
        if (!param) throw new Unsupported(`path parameter '${piece.name}' is not declared`);
        pieces.push({
          kind: "param",
          text: param.name,
          operator: piece.operator,
          continued: piece.continued,
          wire: piece.name,
          optional: param.optional,
          ...(param.explode && (param.array || param.json)
            ? { exploded: param.json ? ("record" as const) : ("array" as const) }
            : {}),
        });
      }
    }
    if (pieces.length === 0) pieces.push({ kind: "literal", text: "/" });
    const merged: JavaPathPiece[] = [];
    for (const piece of pieces) {
      const last = merged[merged.length - 1];
      if (piece.kind === "literal" && last?.kind === "literal") last.text += piece.text;
      else merged.push({ ...piece });
    }
    return merged;
  }
}

function statusKey(s: ResponseIR["statusCodes"]): string {
  if (s === "default") return "default";
  if (typeof s === "number") return String(s);
  return `${s.start}-${s.end}`;
}
