import {
  type ApiIR,
  type OperationIR,
  type PagingFieldIR,
  type PagingIR,
  type PagingParamIR,
  type PartIR,
  type ResponseIR,
  type StatusCodes,
  type TypeRef,
  declarationScopes,
  isFixedStatus,
  isXmlBody,
  isXmlMediaType,
  mergeScopes,
  metaScopes,
  type MetaScopes,
} from "@abhigyakrishna/tspgen-core";
import { camel, typeName } from "../naming.js";
import { constrain } from "./constraints.js";
import type { DeclarationBuilder } from "./declarations.js";
import type {
  TsError,
  TsErrorClass,
  TsHeader,
  TsOperation,
  TsPaging,
  TsPagingField,
  TsPagingParam,
  TsParam,
  TsPart,
  TsRead,
  TsResult,
  TsResultDecl,
  TsResultVariant,
  TsService,
  TsStream,
  TsTypeUse,
} from "./model.js";
import { BINARY_BODY, BYTES, FILE, simple, VOID } from "./type-map.js";
import { bodyContentType, type XmlBuilder } from "./xml.js";

const STRING = simple("string", "z.string()", "Schema.String");

/** A raw custom stream's chunks: `Uint8Array`s, or text decoded with the declared/response charset. */
function rawStreamOf(kind: "bytes" | "text", contentType: string | undefined): TsStream {
  return { protocol: kind, type: kind === "bytes" ? BYTES : STRING, ...(contentType ? { contentType } : {}) };
}

/** The body of a streamed result variant: an `AsyncIterable` of the stream's elements. */
function streamBody(stream: TsStream): TsTypeUse {
  const text = `AsyncIterable<${stream.type.text}>`;
  return {
    ...stream.type,
    text,
    schema: `z.custom<${text}>()`,
    effectSchema: `Schema.declare((_: unknown): _ is ${text} => true)`,
    effectImports: [...(stream.type.effectImports ?? []), ...stream.type.imports],
  };
}

/** Whether a media type is JSON (`application/json`, `+json`). */
function isJsonType(type: string | undefined): boolean {
  return type === undefined || /[/+]json(;|$)/i.test(type);
}

/** Raw binary content: `bytes` sent with a non-JSON media type. */
function isBinary(ref: TypeRef, contentType: string | undefined): boolean {
  return ref.kind === "scalar" && ref.name === "bytes" && !ref.wireEncoding && !isJsonType(contentType);
}

const ERRORS_FILE = "api/errors";
const RESULTS_FILE = "api/results";

function classUse(name: string): TsTypeUse {
  return {
    text: name,
    imports: [{ name, from: ERRORS_FILE, typeOnly: false, root: "models" }],
    schema: "",
    schemaImports: [],
  };
}

export const HTTP_ERROR = classUse("HttpError");

/** Strips one layer of parens `wrap()` adds around a union/intersection element (`(A | B)[]` -> `A | B`). */
function unwrap(text: string): string {
  return text.startsWith("(") && text.endsWith(")") ? text.slice(1, -1) : text;
}

/**
 * A valid, stable identifier fragment describing an error body's shape: a named declaration (model, enum,
 * union alias) uses its own name; a container describes its shape instead of its raw type syntax, so
 * `number[]` becomes `ArrayOfNumber` and `Record<string, number>` becomes `RecordOfNumber` rather than the
 * syntactically invalid `Number[]` / `RecordStringNumber>` `typeName()` would otherwise produce.
 */
function bodyTypeName(text: string): string {
  const value = text.endsWith(" | null") ? text.slice(0, -" | null".length) : text;
  const array = /^(.*)\[\]$/.exec(value);
  if (array) return `ArrayOf${bodyTypeName(unwrap(array[1]))}`;
  const record = /^Record<string,\s*(.*)>$/.exec(value);
  if (record) return `RecordOf${bodyTypeName(record[1])}`;
  return typeName(value) || "Body";
}

interface Response {
  statusCodes: StatusCodes;
  isError: boolean;
  body?: TsTypeUse;
  contentType?: string;
  headers: TsHeader[];
  stream?: TsStream;
  read?: TsRead;
  parts?: TsPart[];
  xml?: string;
}

/** Operation names that are not valid class members. */
const RESERVED_MEMBERS = new Set(["constructor"]);

/** The media types of an operation's success bodies, as an Accept header; undefined without bodies. */
function acceptOf(op: OperationIR): string | undefined {
  const types = op.responses.filter((r) => !r.isError).flatMap((r) => r.body?.contentTypes ?? []);
  return types.length > 0 ? [...new Set(types)].join(", ") : undefined;
}

/** Builds TS services plus the shared result unions and error classes they reference. */
export class ApiBuilder {
  readonly results: TsResultDecl[] = [];
  private readonly errorClasses = new Map<string, TsErrorClass>();
  active = false;
  private readonly shared = new Set<string>();

  constructor(
    private readonly types: DeclarationBuilder,
    private readonly options: { errors?: "typed" | "thrown" } = {},
    private readonly xml?: XmlBuilder,
  ) {}

  services(api: ApiIR): TsService[] {
    this.active = api.services.some((s) => s.groups.length > 0);
    for (const s of api.services) this.markShared(s.groups.flatMap((g) => g.operations));
    return api.services.map((s) => ({
      id: s.id,
      ...(s.servers.length > 0 ? { servers: s.servers } : {}),
      name: typeName(s.name),
      ...(s.docs ? { docs: s.docs } : {}),
      auth: s.auth,
      groups: s.groups.map((g) => {
        const name = this.types.resolveName(g.decorators, typeName(g.name), g.id);
        const groupScopes = declarationScopes(g.decorators, g.namespaceDecorators);
        return {
          id: g.id,
          name,
          ...(g.docs ? { docs: g.docs } : {}),
          meta: groupScopes,
          operations: g.operations.map((op) => this.operation(op, name, groupScopes)),
        };
      }),
    }));
  }

  /** Operations sharing a verb and path ask for the media types they return, unless they declare Accept themselves. */
  private markShared(ops: readonly OperationIR[]): void {
    const routes = new Map<string, OperationIR[]>();
    for (const op of ops) {
      const route = `${op.verb} ${op.path.replaceAll(/\{[^}]*\}/g, "{}")}`;
      routes.set(route, [...(routes.get(route) ?? []), op]);
    }
    for (const same of routes.values()) {
      if (same.length > 1 && new Set(same.map(acceptOf)).size > 1) for (const op of same) this.shared.add(op.id);
    }
  }

  private accept(op: OperationIR): { accept?: string } {
    if (op.params.some((p) => p.location === "header" && p.wireName.toLowerCase() === "accept")) return {};
    const bodies = op.responses.flatMap((r) => (!r.isError && r.body ? [r.body] : []));
    const xml = bodies.some((b) => b.contentTypes.some(isXmlMediaType));
    if (!xml && !this.shared.has(op.id)) return {};
    // A body offering JSON and XML is read as JSON.
    const types = [
      ...new Set(
        bodies.flatMap((b) =>
          isXmlBody(b.contentTypes) ? b.contentTypes : xml ? [bodyContentType(b.contentTypes)] : b.contentTypes,
        ),
      ),
    ];
    return types.length > 0 ? { accept: types.join(", ") } : {};
  }

  errors(): TsErrorClass[] {
    return [...this.errorClasses.values()];
  }

  private paging(paging: PagingIR, params: TsParam[]): TsPaging {
    const field = (f: PagingFieldIR): TsPagingField => ({
      location: f.location,
      path: f.path.map((s) => ({
        key: s.wireName,
        nullable: f.location === "header" || this.types.propertyNullable(s.model, s.name),
      })),
      ...(f.header ? { header: f.header } : {}),
    });
    const param = (p: PagingParamIR): TsPagingParam => ({
      location: p.location,
      name: p.location === "body" ? p.wireName : (params.find((x) => x.name === camel(p.name))?.name ?? camel(p.name)),
      wireName: p.wireName,
    });
    return {
      itemType: this.types.typeUse(paging.itemType),
      items: field(paging.items),
      ...(paging.nextLink ? { nextLink: field(paging.nextLink) } : {}),
      ...(paging.prevLink ? { prevLink: field(paging.prevLink) } : {}),
      ...(paging.firstLink ? { firstLink: field(paging.firstLink) } : {}),
      ...(paging.lastLink ? { lastLink: field(paging.lastLink) } : {}),
      ...(paging.continuationToken
        ? {
            continuationToken: {
              response: field(paging.continuationToken.response),
              request: param(paging.continuationToken.request),
            },
          }
        : {}),
      ...(paging.offset ? { offset: param(paging.offset) } : {}),
      ...(paging.pageIndex ? { pageIndex: param(paging.pageIndex) } : {}),
      ...(paging.pageSize ? { pageSize: param(paging.pageSize) } : {}),
    };
  }

  private operation(op: OperationIR, groupName: string, groupScopes: MetaScopes): TsOperation {
    const params: TsParam[] = op.params.map((p) => {
      const inner = p.type.kind === "nullable" ? p.type.of : p.type;
      const delimiter = inner.kind === "array" ? inner.delimiter : undefined;
      const ref: TypeRef =
        delimiter === undefined || inner.kind !== "array"
          ? p.type
          : p.type.kind === "nullable"
            ? { kind: "nullable", of: { kind: "array", of: inner.of } }
            : { kind: "array", of: inner.of };
      const plain = this.types.typeUse(ref);
      const type = constrain(
        plain,
        p.constraints,
        false,
        (pattern) => this.types.invalidPattern(pattern, `${op.id}.${p.name}`),
        () => this.types.unsupportedBounds(`${op.id}.${p.name}`),
      );
      return {
        name: camel(p.name),
        wireName: p.wireName,
        location: p.location,
        type,
        constrained: type !== plain || plain.checked === true,
        optional: p.optional,
        explode: p.explode,
        ...(delimiter !== undefined ? { delimiter } : {}),
        ...(this.types.isStructured(ref) ? { json: true as const } : {}),
        ...(p.docs ? { docs: p.docs } : {}),
        ...(p.deprecated ? { deprecated: p.deprecated } : {}),
      };
    });
    const responses: Response[] = op.responses.map((r) => ({
      statusCodes: r.statusCodes,
      isError: r.isError,
      ...(r.body ? this.responseBody(r.body, op.id) : {}),
      ...(r.body?.rawStream && !r.isError ? { stream: rawStreamOf(r.body.rawStream, r.body.contentTypes[0]) } : {}),
      ...(r.body?.stream ? { stream: this.types.stream(r.body.stream, r.body.type) } : {}),
      ...(r.body?.jsonLines && !r.isError
        ? { stream: { protocol: "jsonl" as const, type: this.types.typeUse(r.body.jsonLines) } }
        : {}),
      headers: r.headers.map((h) => ({
        name: camel(h.name),
        wireName: h.wireName,
        type: this.types.typeUse(h.type),
        optional: h.optional,
      })),
    }));
    const declaredName = camel(op.name);
    const name = this.types.resolveName(
      op.decorators,
      RESERVED_MEMBERS.has(declaredName) ? `${declaredName}_` : declaredName,
      op.id,
    );
    const result: TsOperation = {
      id: op.id,
      name,
      verb: op.verb,
      path: op.path,
      ...(op.uriTemplate ? { uriTemplate: op.uriTemplate } : {}),
      ...(op.docs ? { docs: op.docs } : {}),
      ...(op.deprecated ? { deprecated: op.deprecated } : {}),
      meta: mergeScopes(groupScopes, metaScopes(op.decorators)),
      params,
      result: this.result(
        name,
        groupName,
        responses.filter((r) => !r.isError),
      ),
      errors: this.options.errors === "thrown" ? [] : responses.filter((r) => r.isError).map((r) => this.error(r)),
      ...(op.auth ? { auth: op.auth } : {}),
      ...this.accept(op),
      ...(op.paging ? { paging: this.paging(op.paging, params) } : {}),
    };
    if (op.body) {
      const preferred = camel(op.body.name ?? "body");
      result.body = {
        name: params.some((p) => p.name === preferred) ? "requestBody" : preferred,
        ...(op.body.docs ? { docs: op.body.docs } : {}),
        ...(op.body.deprecated ? { deprecated: op.body.deprecated } : {}),
        type: constrain(
          this.types.typeUse(op.body.type),
          op.body.constraints,
          false,
          (pattern) => this.types.invalidPattern(pattern, `${op.id}.${op.body?.name ?? "body"}`),
          () => this.types.unsupportedBounds(`${op.id}.${op.body?.name ?? "body"}`),
        ),
        contentType: bodyContentType(op.body.contentTypes),
        ...(op.body.contentTypes.length > 1 ? { contentTypes: op.body.contentTypes } : {}),
        optional: op.body.optional,
        kind: op.body.kind,
      };
      const bodyType = op.body.type;
      if (op.body.parts) {
        result.body.parts = op.body.parts.map((p) => this.part(p, bodyType, op.id));
      }
      if (op.body.file) result.body.file = { isText: op.body.file.isText, contentTypes: op.body.file.contentTypes };
      if (
        op.body.kind === "single" &&
        !op.body.rawStream &&
        !op.body.jsonLines &&
        isBinary(op.body.type, bodyContentType(op.body.contentTypes))
      ) {
        result.body.binary = true;
        result.body.type = BINARY_BODY;
      }
      const bodyRef = op.body.type;
      if (
        op.body.kind === "single" &&
        !op.body.rawStream &&
        !op.body.jsonLines &&
        !result.body.binary &&
        bodyRef.kind !== "scalar" &&
        bodyRef.kind !== "literal"
      ) {
        const xml = this.xmlKey(bodyRef, op.body.contentTypes, op.id);
        if (xml !== undefined) result.body.xml = xml;
      }
      if (
        op.body.kind === "single" &&
        !isJsonType(bodyContentType(op.body.contentTypes)) &&
        (bodyRef.kind === "scalar" || bodyRef.kind === "literal") &&
        !result.body.binary &&
        !op.body.rawStream &&
        !op.body.jsonLines
      ) {
        result.body.text = true;
      }
      if (op.body.rawStream) {
        const chunk = op.body.rawStream === "bytes" ? "Uint8Array" : "string";
        const text = `AsyncIterable<${chunk}> | Iterable<${chunk}> | ReadableStream<${chunk}>`;
        result.body.rawStream = op.body.rawStream;
        result.body.type = simple(text, `z.custom<${text}>()`, "Schema.Unknown");
      }
      if (op.body.jsonLines) {
        const item = this.types.typeUse(op.body.jsonLines);
        result.body.jsonLines = item;
        const text = `AsyncIterable<${item.text}> | Iterable<${item.text}>`;
        result.body.type = { ...item, text, schema: `z.custom<${text}>()`, effectSchema: "Schema.Unknown" };
      }
    }
    return result;
  }

  /** A response body's type and how it is read: JSON/text, raw bytes, a file or multipart parts. */
  private responseBody(
    body: NonNullable<ResponseIR["body"]>,
    where: string,
  ): Pick<Response, "body" | "contentType" | "read" | "parts" | "xml"> {
    const contentType = bodyContentType(body.contentTypes);
    if (body.rawStream) return { body: body.rawStream === "bytes" ? BYTES : STRING, contentType };
    if (body.multipart) {
      const bodyType = body.type;
      return {
        body: this.types.typeUse(bodyType),
        contentType,
        read: "multipart",
        parts: body.multipart.parts.map((p) => this.part(p, bodyType, where)),
      };
    }
    if (body.file) return { body: FILE, contentType, read: "file" };
    if (isBinary(body.type, contentType)) return { body: BYTES, contentType, read: "bytes" };
    // A scalar sent as text (TypeSpec's text/plain default for scalar bodies): its text, read as the scalar.
    if (
      !isJsonType(contentType) &&
      !body.stream &&
      !body.jsonLines &&
      (body.type.kind === "scalar" || body.type.kind === "literal")
    ) {
      return { body: this.types.typeUse(body.type), contentType, read: "text" };
    }
    const xml = body.stream || body.jsonLines ? undefined : this.xmlKey(body.type, body.contentTypes, where);
    return { body: this.types.typeUse(body.type), contentType, ...(xml !== undefined ? { xml } : {}) };
  }

  /** The XML codec's key of a body sent as XML; undefined for other bodies. */
  private xmlKey(ref: TypeRef, contentTypes: readonly string[], where: string): string | undefined {
    if (!this.xml || !isXmlMediaType(bodyContentType(contentTypes))) return undefined;
    if (!isXmlBody(contentTypes))
      this.xml.unsupported(where, "its body offers XML and another media type that is not JSON");
    return this.xml.root(ref, where);
  }

  private part(p: PartIR, bodyType: TypeRef, where: string): TsPart {
    if (p.kind === "text" && p.contentTypes.some(isXmlMediaType) && this.types.isStructured(p.type)) {
      this.xml?.unsupported(`${where} part '${p.name}'`, "an XML part of a multipart body is not supported");
    }
    return {
      name: p.name,
      key: bodyType.kind === "named" ? this.types.propertyWireName(bodyType.id, p.property) : p.property,
      kind: p.kind,
      multi: p.multi,
      optional: p.optional,
      type: this.types.typeUse(p.type),
      contentTypes: p.contentTypes,
    };
  }

  private result(opName: string, groupName: string, success: Response[]): TsResult {
    if (success.length === 0) return { kind: "single", type: VOID, status: 204 };
    const [only] = success;
    // A lone fixed-status stream without headers is the method's own iterable; others are result variants.
    if (only.stream && success.length === 1 && only.headers.length === 0 && isFixedStatus(only.statusCodes)) {
      const element = only.stream.type;
      return {
        kind: "single",
        type: { ...element, text: `AsyncIterable<${element.text}>`, schema: "" },
        status: only.statusCodes,
        ...(only.contentType ? { contentType: only.contentType } : {}),
        stream: only.stream,
      };
    }
    if (success.length === 1 && isFixedStatus(only.statusCodes) && only.headers.length === 0) {
      return {
        kind: "single",
        type: only.body ?? VOID,
        status: only.statusCodes,
        ...(only.contentType ? { contentType: only.contentType } : {}),
        ...(only.read ? { read: only.read } : {}),
        ...(only.xml !== undefined ? { xml: only.xml } : {}),
        ...(only.parts ? { parts: only.parts } : {}),
      };
    }
    const name = this.resultName(opName, groupName);
    const variants: TsResultVariant[] = success.map((r) => ({
      statusCodes: r.statusCodes,
      ...(isFixedStatus(r.statusCodes) ? { status: r.statusCodes } : {}),
      ...(r.body ? { body: r.body, contentType: r.contentType } : {}),
      ...(r.stream ? { stream: r.stream, body: streamBody(r.stream), contentType: r.contentType } : {}),
      ...(r.read ? { read: r.read } : {}),
      ...(r.xml !== undefined ? { xml: r.xml } : {}),
      ...(r.parts ? { parts: r.parts } : {}),
      headers: r.headers,
    }));
    const decl: TsResultDecl = { name, file: RESULTS_FILE, variants };
    this.results.push(decl);
    return {
      kind: "union",
      type: {
        text: name,
        imports: [{ name, from: RESULTS_FILE, typeOnly: true, root: "models" }],
        schema: "",
        schemaImports: [],
      },
      decl,
    };
  }

  private resultName(opName: string, groupName: string): string {
    const taken = (n: string) => this.results.some((r) => r.name === n) || this.types.hasName(n);
    const base = `${typeName(opName)}Result`;
    if (!taken(base)) return base;
    const qualified = `${groupName}${base}`;
    let name = qualified;
    for (let i = 2; taken(name); i++) name = `${qualified}${i}`;
    return name;
  }

  private error(r: Response): TsError {
    const error: TsError = {
      statusCodes: r.statusCodes,
      ...(r.body ? { body: r.body, contentType: r.contentType } : {}),
      ...(r.xml !== undefined ? { xml: r.xml } : {}),
      errorClass: HTTP_ERROR,
    };
    if (!r.body) return error;
    let cls = this.errorClasses.get(r.body.text);
    if (!cls) {
      cls = { name: `${bodyTypeName(r.body.text)}Error`, file: ERRORS_FILE, body: r.body };
      this.errorClasses.set(r.body.text, cls);
    }
    error.errorClass = classUse(cls.name);
    return error;
  }
}
