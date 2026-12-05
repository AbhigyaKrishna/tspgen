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
import { className, identifier, NameScope, snake } from "../naming.js";
import { fieldName, type DeclarationBuilder } from "./declarations.js";
import type {
  PyAuth,
  PyBody,
  PyBodyKind,
  PyEvent,
  PyForm,
  PyGroup,
  PyOperation,
  PyPaging,
  PyPagingField,
  PyParam,
  PyPart,
  PyPathPiece,
  PyResponse,
  PyService,
} from "./model.js";
import type { TypeMapper } from "./types.js";
import { Unsupported } from "./unsupported.js";
import type { XmlBuilder } from "./xml.js";

/** Qualifier of the models module inside target modules. */
export const MODELS = "_m.";

/** Names generated clients and servers use beside operation arguments. */
const RESERVED_ARGS = new Set([
  "self",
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
  "fastapi",
  "django",
  "httpx",
  "_m",
  "_api",
  "_ops",
  "_rt",
  "_t",
  "_at",
  "_dt",
  "_decimal",
  "_uuid",
  "_p",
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

/** Dates in headers are HTTP dates unless `@encode` says otherwise (the TypeSpec default). */
function headerDate(ref: TypeRef): TypeRef {
  if (ref.kind === "nullable") return { ...ref, of: headerDate(ref.of) };
  if (ref.kind !== "scalar" || !/^(utc|offset)DateTime$/.test(ref.name) || ref.wireEncoding || ref.custom?.wireEncoding)
    return ref;
  return { ...ref, wireEncoding: { name: "rfc7231", type: "string" } };
}

/** The media type a body is sent as: JSON when it offers JSON beside XML. */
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

/** A string sent as is (an XML document the application writes itself). */
function isString(ref: TypeRef): boolean {
  const r = stripNull(ref);
  return (r.kind === "scalar" && r.name === "string") || (r.kind === "literal" && typeof r.value === "string");
}

const STREAM_KINDS = new Set<PyBodyKind>(["sse", "jsonl", "raw-bytes", "raw-text"]);

export function isStreamKind(kind: PyBodyKind | undefined): boolean {
  return kind !== undefined && STREAM_KINDS.has(kind);
}

/** What operations sharing a verb and path have in common. */
export function routeKey(op: { verb: string; path: string }): string {
  return `${op.verb} ${op.path.replaceAll(/\{[^}]*\}/g, "{}")}`;
}

/** Builds the HTTP operations every Python target renders. */
export class OperationBuilder {
  readonly forms: PyForm[] = [];
  private readonly formsById = new Map<string, PyForm>();

  constructor(
    private readonly program: Program,
    private readonly mapper: TypeMapper,
    private readonly docs: boolean,
    private readonly types: DeclarationBuilder,
    readonly xml: XmlBuilder,
  ) {}

  private api: ApiIR | undefined;

  services(api: ApiIR): PyService[] {
    this.api = api;
    const constants = new NameScope();
    const classes = new NameScope();
    return api.services.map((service) => {
      const prefix = api.services.length > 1 ? `${snake(service.name)}_` : "";
      const auth = new Map<string, PyAuth>();
      const attrs = new NameScope([
        "self",
        "base_url",
        "headers",
        "timeout",
        "http_client",
        "on_unauthorized",
        "custom_auth",
        "sse_reconnect",
      ]);
      for (const scheme of service.auth) {
        if (scheme.type === "noAuth") continue;
        auth.set(scheme.id, this.auth(scheme, attrs));
      }
      const groupScope = new NameScope();
      const groups: PyGroup[] = service.groups.map((g) => {
        const name = classes.claim(className(g.name));
        const opScope = new NameScope(["close"]);
        const operations = g.operations.flatMap((op) => {
          try {
            const operation = this.operation(op, g, name, auth, opScope);
            operation.spec = constants.claim(
              `${prefix}${snake(g.name)}_${operation.name}`.toUpperCase().replace(/_+$/, ""),
            );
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
          name,
          attr: groupScope.claim(identifier(snake(g.name))),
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
        name: className(service.name),
        authTable: constants.claim(`${prefix}AUTH`.toUpperCase()),
        ...(this.docs && service.docs ? { docs: service.docs } : {}),
        servers: service.servers,
        auth: [...auth.values()],
        groups,
      };
    });
  }

  private auth(scheme: AuthIR, attrs: NameScope): PyAuth {
    const kind = authKind(scheme);
    const attr = attrs.claim(identifier(snake(scheme.id)));
    if (!kind) {
      return {
        id: scheme.id,
        attr,
        kind: "custom",
        location: "header",
        wireName: scheme.name ?? scheme.id,
        docs: `Custom ${scheme.type} scheme \`${scheme.id}\`, applied by the \`custom_auth\` hook.`,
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

  private param(p: OperationIR["params"][number], args: NameScope): PyParam {
    const inner = stripNull(p.type);
    const array = inner.kind === "array";
    const textual = this.types.textual(inner) || (array && this.types.textual(inner.of));
    const item = inner.kind === "array" ? stripNull(inner.of) : inner;
    if (item.kind === "file") throw new Unsupported(`file parameter '${p.name}'`);
    if (inner.kind === "unknown") throw new Unsupported(`unknown-typed parameter '${p.name}'`);
    const json = !textual;
    const annotation = this.mapper.text(p.location === "header" ? headerDate(p.type) : p.type, MODELS, p.constraints);
    return {
      name: args.claim(identifier(snake(p.name))),
      wireName: p.wireName,
      location: p.location,
      annotation,
      optional: p.optional,
      array: array && !json,
      explode: p.explode,
      delimiter: inner.kind === "array" ? (inner.delimiter ?? ",") : ",",
      ...(inner.kind === "array" ? { item: this.mapper.text(inner.of, MODELS) } : {}),
      ...(json ? { json: true } : {}),
      ...(this.docs && p.docs ? { docs: p.docs } : {}),
      ...(p.deprecated !== undefined ? { deprecated: p.deprecated } : {}),
    };
  }

  private operation(
    op: OperationIR,
    group: OperationGroupIR,
    groupName: string,
    auth: Map<string, PyAuth>,
    scope: NameScope,
  ): PyOperation {
    const args = new NameScope(RESERVED_ARGS);
    // A content-type header parameter only restates the body's content type, which the body carries.
    const declared = op.params.filter(
      (p) => !(p.location === "header" && p.wireName.toLowerCase() === "content-type" && op.body),
    );
    const params = declared.map((p) => this.param(p, args));
    const name = scope.claim(identifier(snake(op.name)));
    const webSocket = this.webSocket(op, group);
    const body = op.body ? this.body(op.body, args, `${groupName}${className(op.name)}`) : undefined;
    const pieces = this.pieces(op, params);
    const responses = op.responses.map((r) => this.response(r, `${groupName}${className(op.name)}`));
    const successes = responses.filter((r) => !r.isError);
    if (responses.some((r) => r.isError && isStreamKind(r.body?.kind)))
      throw new Unsupported("streamed error responses");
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
    const types = [
      ...new Set(
        successes.map((r) =>
          !r.body
            ? "None"
            : mixed && isStreamKind(r.body.kind)
              ? `_t.Iterable[${r.body.annotation}] | _t.AsyncIterable[${r.body.annotation}]`
              : r.body.annotation,
        ),
      ),
    ];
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
      ...(op.body ? { consumes: [...new Set(op.body.contentTypes), ...(op.body.optional ? [null] : [])] } : {}),
      produces: this.produces(op),
      successAnnotation: types.length ? types.join(" | ") : "None",
      reply:
        mixed ||
        (!streamed.length &&
          (new Set(successes.map((r) => r.statusExpr)).size > 1 || successes.some((r) => r.headers.length > 0))),
      ...(streamed.length && !mixed ? { stream: streamed[0].body!.kind } : {}),
      ...(webSocket ? { webSocket: true } : {}),
      ...(paging ? { paging } : {}),
      ...(options && op.auth ? { auth: options.map((o) => o.map((id) => auth.get(id)!.attr)) } : {}),
    };
  }

  private produces(op: OperationIR): string[] {
    const accept = op.params.find((p) => p.location === "header" && p.wireName.toLowerCase() === "accept");
    const declared = accept ? literals(accept.type, this.api?.types ?? []) : undefined;
    return [...new Set(declared ?? op.responses.filter((r) => !r.isError).flatMap((r) => r.body?.contentTypes ?? []))];
  }

  /** `@meta("python", #{ webSocket: true })` on an operation, interface or namespace. */
  private webSocket(op: OperationIR, group: OperationGroupIR): boolean {
    const scopes = mergeScopes(
      declarationScopes(group.decorators, group.namespaceDecorators),
      metaScopes(op.decorators),
    );
    const value = resolveMeta(scopes, "python").webSocket;
    if (value === undefined || value === false) return false;
    if (value !== true) throw new Unsupported("webSocket metadata must be a boolean");
    if (op.verb !== "get") throw new Unsupported("a WebSocket operation must be a GET operation");
    if (op.body) throw new Unsupported("a WebSocket operation cannot have a request body");
    if (op.responses.some((r) => !r.isError && (r.body !== undefined || r.headers.length > 0)))
      throw new Unsupported("a WebSocket operation cannot have a success body or success headers");
    return true;
  }

  private paging(op: OperationIR, paging: PagingIR, params: PyParam[]): PyPaging | undefined {
    const warn = (reason: string) => {
      reportDiagnostic(this.program, { code: "unsupported-paging", format: { id: op.id, reason }, target: NoTarget });
      return undefined;
    };
    if (op.responses.filter((r) => !r.isError).length > 1) return warn("the operation has several success responses");
    const path = (field: PagingFieldIR): PyPagingField | undefined => {
      if (field.location === "body") return field.path.map((s) => fieldName(s.name));
      return field.header ? { header: field.header } : undefined;
    };
    const param = (p: { location: string; name: string } | undefined) => {
      if (!p) return undefined;
      if (p.location === "body") return null;
      return params.find((x) => x.name === identifier(snake(p.name)))?.name ?? null;
    };
    const items = path(paging.items);
    if (!Array.isArray(items)) return warn("its items are not in the response body");
    const nextLink = paging.nextLink ? path(paging.nextLink) : undefined;
    let token: PyPaging["token"];
    if (paging.continuationToken) {
      const response = path(paging.continuationToken.response);
      const request = param(paging.continuationToken.request);
      if (!response || !request) return warn("its continuation token is not sent back as a parameter");
      token = { response, param: request };
    }
    const offset = param(paging.offset);
    const pageIndex = param(paging.pageIndex);
    const pageSize = param(paging.pageSize);
    if (offset === null || pageIndex === null || pageSize === null)
      return warn("a paging parameter is in the request body");
    return {
      items,
      ...(nextLink ? { nextLink } : {}),
      ...Object.fromEntries(
        (["prevLink", "firstLink", "lastLink"] as const).flatMap((kind) => {
          const link = paging[kind] ? path(paging[kind]) : undefined;
          return link ? [[kind, link]] : [];
        }),
      ),
      ...(token ? { token } : {}),
      ...(offset ? { offset } : {}),
      ...(pageIndex ? { pageIndex } : {}),
      ...(pageSize ? { pageSize } : {}),
      item: this.mapper.text(paging.itemType, MODELS),
    };
  }

  private form(id: string, name: string, parts: PartIR[], tuple: boolean): PyForm {
    const existing = this.formsById.get(id);
    if (existing) return existing;
    const scope = new NameScope();
    const pyParts: PyPart[] = parts.map((part, index) => {
      if (part.kind === "json" && isXmlBody(part.contentTypes))
        throw new Unsupported(`the XML part '${part.name}' of a multipart body`);
      const value = part.kind === "file" ? "_api.File" : this.mapper.text(part.type, "");
      const qualified = part.kind === "file" ? "_api.File" : this.mapper.text(part.type, MODELS);
      const wire = part.name || `part${index + 1}`;
      return {
        field: scope.claim(tuple && !part.property ? `item${index + 1}` : fieldName(part.property || wire)),
        wire,
        kind: part.kind,
        multi: part.multi,
        optional: part.optional,
        annotation: value,
        qualified,
        ...(part.contentTypes[0] ? { contentType: part.contentTypes[0] } : {}),
      };
    });
    let formName = name;
    while (this.types.taken(formName)) formName = `${formName}Form`;
    const form: PyForm = { id, name: this.types.claimName(formName, id), parts: pyParts, tuple };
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

  private body(b: BodyIR, args: NameScope, stem: string): PyBody {
    const name = args.claim(identifier(snake(b.name ?? "body")));
    const docs = this.docs && b.docs ? { docs: b.docs } : {};
    if (b.kind === "multipart") {
      if (!b.parts?.length) throw new Unsupported("a multipart body without parts");
      const named = this.formName(b.type, `${stem}Form`);
      const form = this.form(named.id, named.name, b.parts, b.tupleMultipart === true);
      return {
        name,
        annotation: `${MODELS}${form.name}`,
        kind: "multipart",
        contentType: b.contentTypes[0] ?? "multipart/form-data",
        optional: b.optional,
        form,
        ...docs,
      };
    }
    if (b.jsonLines) {
      return {
        name,
        annotation: this.mapper.text(b.jsonLines, MODELS),
        kind: "jsonl",
        contentType: b.contentTypes[0] ?? "application/jsonl",
        optional: b.optional,
        ...docs,
      };
    }
    if (b.rawStream) {
      return {
        name,
        annotation: b.rawStream === "bytes" ? "bytes" : "str",
        kind: b.rawStream === "bytes" ? "raw-bytes" : "raw-text",
        contentType: b.contentTypes[0] ?? (b.rawStream === "bytes" ? "application/octet-stream" : "text/plain"),
        optional: b.optional,
        ...docs,
      };
    }
    if (b.kind === "file") {
      return {
        name,
        annotation: "_api.File",
        kind: "file",
        contentType: b.file?.contentTypes[0] ?? b.contentTypes[0] ?? "application/octet-stream",
        optional: b.optional,
        ...docs,
      };
    }
    const contentType = mediaType(b.contentTypes, "application/json");
    const kind = this.payloadKind(b.type, contentType);
    const annotation = kind === "bytes" ? "bytes" : this.mapper.text(b.type, MODELS, b.constraints);
    return {
      name,
      annotation,
      kind,
      contentType,
      optional: b.optional,
      ...docs,
      ...(kind === "xml" ? { xml: this.xml.body(b.type) } : {}),
    };
  }

  private payloadKind(ref: TypeRef, contentType: string): PyBodyKind {
    if (isBytes(ref) && !isJson(contentType)) return "bytes";
    if (isJson(contentType)) return "json";
    if (isXmlMediaType(contentType) && !isString(ref)) return "xml";
    if (this.types.textual(ref)) return "text";
    throw new Unsupported(`content type '${contentType}' needs a text-compatible or bytes body`);
  }

  private events(stream: StreamIR): PyEvent[] | undefined {
    const xml = stream.events?.find((e) => isXmlMediaType(e.contentType) && !this.types.textual(e.payload));
    if (xml) throw new Unsupported(`the XML payload of event '${xml.name}'`);
    return stream.events?.map((e) => ({
      name: e.name,
      annotation: this.mapper.text(e.payload, MODELS),
      kind: isJson(e.contentType) && !e.contentType.startsWith("text/") ? "json" : "text",
      terminal: e.terminal,
    }));
  }

  private response(r: ResponseIR, stem: string): PyResponse {
    const b = r.body;
    let body: PyResponse["body"];
    if (b?.stream) {
      const events = this.events(b.stream);
      const annotation = events?.length
        ? `_api.SseEvent[${[...new Set(events.map((e) => e.annotation))].join(" | ")}]`
        : "_api.SseEvent[str]";
      body = { annotation, kind: "sse", contentType: "text/event-stream", ...(events ? { events } : {}) };
    } else if (b?.jsonLines) {
      body = {
        annotation: this.mapper.text(b.jsonLines, MODELS),
        kind: "jsonl",
        contentType: b.contentTypes[0] ?? "application/jsonl",
      };
    } else if (b?.rawStream) {
      body = {
        annotation: b.rawStream === "bytes" ? "bytes" : "str",
        kind: b.rawStream === "bytes" ? "raw-bytes" : "raw-text",
        contentType: b.contentTypes[0] ?? "application/octet-stream",
      };
    } else if (b?.multipart) {
      const named = this.formName(b.type, `${stem}ResponseForm`);
      const form = this.form(
        `${named.id}#response`,
        named.id === `${stem}ResponseForm` ? named.name : named.name,
        b.multipart.parts,
        b.multipart.tuple,
      );
      body = {
        annotation: `${MODELS}${form.name}`,
        kind: "multipart",
        contentType: b.contentTypes[0] ?? "multipart/form-data",
        form,
      };
    } else if (b?.file) {
      body = {
        annotation: "_api.File",
        kind: "file",
        contentType: b.file.contentTypes[0] ?? b.contentTypes[0] ?? "application/octet-stream",
      };
    } else if (b) {
      const contentType = mediaType(b.contentTypes, "application/json");
      const kind = this.payloadKind(b.type, contentType);
      body = {
        annotation: kind === "bytes" ? "bytes" : this.mapper.text(b.type, MODELS),
        kind,
        contentType,
        ...(kind === "xml" ? { xml: this.xml.body(b.type) } : {}),
      };
    }
    const codes = r.statusCodes;
    const statusExpr =
      codes === "default" ? "None" : typeof codes === "number" ? String(codes) : `(${codes.start}, ${codes.end})`;
    const headerScope = new NameScope();
    return {
      statusCodes: codes,
      statusExpr,
      isError: r.isError,
      ...(body ? { body } : {}),
      headers: r.headers
        .filter((h) => h.wireName.toLowerCase() !== "content-type")
        .map((h) => ({
          name: headerScope.claim(identifier(snake(h.name))),
          wireName: h.wireName,
          annotation: this.mapper.text(h.type, MODELS),
          optional: h.optional,
        })),
      ...(r.description ? { description: r.description } : {}),
    };
  }

  private pieces(op: OperationIR, params: PyParam[]): PyPathPiece[] {
    const segments = pathTemplateSegments(op.uriTemplate ?? op.path);
    const pieces: PyPathPiece[] = [];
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
    const merged: PyPathPiece[] = [];
    for (const piece of pieces) {
      const last = merged[merged.length - 1];
      if (piece.kind === "literal" && last?.kind === "literal") last.text += piece.text;
      else merged.push({ ...piece });
    }
    return merged;
  }
}
