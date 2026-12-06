import { NoTarget, type Program } from "@typespec/compiler";
import {
  authDocs,
  authKind,
  declarationScopes,
  decoratorArg,
  isFixedStatus,
  isXmlMediaType,
  metaBoolean,
  pathTemplateSegments,
  resolveMeta,
  statusRank,
  type ApiIR,
  type BodyIR,
  type OperationGroupIR,
  type OperationIR,
  type PagingFieldIR,
  type PagingIR,
  type PartIR,
  type ResponseIR,
  type ServiceIR,
  type TypeRef,
} from "@tspgen/core";
import { reportDiagnostic } from "../lib.js";
import { rustFieldName, rustTypeName, stripRaw, uniqueName } from "../naming.js";
import type { DeclarationBuilder } from "./declarations.js";
import type {
  RustAuth,
  RustBody,
  RustBodyKind,
  RustEvent,
  RustForm,
  RustGroup,
  RustOperation,
  RustPaging,
  RustPagingField,
  RustPagingStep,
  RustParam,
  RustPart,
  RustPathPiece,
  RustResponse,
  RustResponseBodyEnum,
  RustResponseBodyVariant,
  RustResponseHeader,
  RustService,
  RustSseEventEnum,
  RustXmlBody,
} from "./model.js";
import type { TypeMapper } from "./types.js";
import { Unsupported } from "./unsupported.js";
import type { XmlBuilder } from "./xml.js";

export function isStreamKind(kind?: RustBodyKind): boolean {
  return kind === "sse" || kind === "jsonl" || kind === "raw-bytes" || kind === "raw-text";
}

export function routeKey(op: { verb: string; path: string }): string {
  return `${op.verb.toUpperCase()} ${op.path}`;
}

export class OperationBuilder {
  readonly forms: RustForm[] = [];
  readonly sseEventEnums: RustSseEventEnum[] = [];
  readonly responseBodyEnums: RustResponseBodyEnum[] = [];
  private readonly usedModelNames: Set<string>;

  constructor(
    private readonly program: Program,
    private readonly mapper: TypeMapper,
    private readonly docs: boolean,
    private readonly validation: boolean,
    private readonly decls: DeclarationBuilder,
    private readonly xml: XmlBuilder,
    private readonly rawStreamsEnabled: boolean,
  ) {
    this.usedModelNames = new Set([...decls.named.values()].map((n) => n.name));
  }

  services(api: ApiIR): RustService[] {
    const usedServices = new Set<string>();
    const out: RustService[] = [];
    for (const svc of api.services) {
      out.push(this.buildService(svc, usedServices));
    }
    return out;
  }

  private buildService(svc: ServiceIR, usedServices: Set<string>): RustService {
    const name = uniqueName(rustTypeName(svc.name, "Api"), usedServices);
    const usedAuth = new Set<string>();
    const auth: RustAuth[] = svc.auth
      .filter((a) => a.type !== "noAuth")
      .map((a) => {
        const k = authKind(a);
        const attr = uniqueName(rustFieldName(a.id, "auth"), usedAuth);
        return {
          id: a.id,
          attr,
          kind: k ?? "custom",
          location: a.in ?? "header",
          wireName: a.name ?? (k === "basic" || k === "bearer" ? "Authorization" : a.id),
          docs: k ? authDocs(a, k) : a.id,
        };
      });

    const usedGroupNames = new Set<string>([name]);
    const usedGroupAttrs = new Set<string>();
    const groups: RustGroup[] = [];

    // Count collisions across groups in this service
    const baseCounts = new Map<string, number>();
    for (const g of svc.groups) {
      const base = rustTypeName(g.name, "Operations");
      baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
    }

    for (const g of svc.groups) {
      let base = rustTypeName(g.name, "Operations");
      if ((baseCounts.get(base) ?? 0) > 1 && g.namespace.length > 0) {
        const prefix = g.namespace.map((s) => rustTypeName(s)).join("");
        base = `${prefix}${base}`;
      }
      if (base === name) {
        base = `${base}Operations`;
      }
      const gName = uniqueName(base, usedGroupNames);
      const attr = uniqueName(rustFieldName(gName, "ops"), usedGroupAttrs);
      const operations = this.buildGroupOps(g, gName);
      if (operations.length > 0) {
        groups.push({
          id: g.id,
          name: gName,
          attr,
          ...(this.docs && g.docs ? { docs: g.docs } : {}),
          operations,
        });
      }
    }

    // Detect @sharedRoute operations (same verb + path) and set Accept header
    const byRoute = new Map<string, RustOperation[]>();
    for (const g of groups) {
      for (const op of g.operations) {
        const key = routeKey(op);
        const list = byRoute.get(key) ?? [];
        list.push(op);
        byRoute.set(key, list);
      }
    }
    for (const list of byRoute.values()) {
      if (list.length > 1) {
        for (const op of list) {
          if (op.produces.length > 0) {
            op.accept = op.produces.join(", ");
          }
        }
      }
    }

    return {
      id: svc.id,
      name,
      ...(this.docs && svc.docs ? { docs: svc.docs } : {}),
      servers: svc.servers,
      auth,
      groups,
    };
  }

  private buildGroupOps(group: OperationGroupIR, groupName: string): RustOperation[] {
    const usedOps = new Set<string>();
    const out: RustOperation[] = [];
    for (const op of group.operations) {
      try {
        out.push(this.buildOperation(op, group, groupName, usedOps));
      } catch (error) {
        if (error instanceof Unsupported) {
          reportDiagnostic(this.program, {
            code: "unsupported-operation",
            format: { id: op.id, reason: error.message },
            target: NoTarget,
          });
        } else {
          throw error;
        }
      }
    }
    return out;
  }

  private buildOperation(
    op: OperationIR,
    group: OperationGroupIR,
    groupName: string,
    usedOps: Set<string>,
  ): RustOperation {
    const customName = decoratorArg(op.decorators, "Rust.name");
    const rawOpName = typeof customName === "string" && customName.trim() ? customName.trim() : op.name;
    const name = uniqueName(rustFieldName(rawOpName, "call"), usedOps);
    const rawName = stripRaw(name);
    const opPrefix = `${groupName}${rustTypeName(rawOpName, "Op")}`;

    const wsMeta = resolveMeta(
      declarationScopes(op.decorators, [...group.namespaceDecorators, group.decorators]),
      "rust",
    );
    const webSocket = metaBoolean(this.program, wsMeta, "webSocket", op.id) === true;
    if (webSocket && op.verb !== "get") {
      throw new Unsupported("WebSocket operations must use GET");
    }

    // Build parameters
    const hasBody = Boolean(op.body);
    const usedParams = new Set<string>(["ctx", "self", "body", "session", "socket"]);
    const params: RustParam[] = [];
    const paramByWire = new Map<string, RustParam>();

    for (const p of op.params) {
      if (hasBody && p.location === "header" && p.wireName.toLowerCase() === "content-type") continue;
      if (p.type.kind === "file") throw new Unsupported(`file parameter '${p.name}'`);
      if (p.type.kind === "unknown") throw new Unsupported(`unknown parameter '${p.name}'`);
      if (p.type.kind === "nullable") throw new Unsupported(`nullable parameter '${p.name}'`);

      const pName = uniqueName(rustFieldName(p.name, "param"), usedParams);
      const pRawName = stripRaw(pName);

      // Header dates without explicit @encode default to RFC 7231
      let effType: TypeRef = p.type;
      if (
        p.location === "header" &&
        effType.kind === "scalar" &&
        (effType.name === "utcDateTime" || effType.name === "offsetDateTime") &&
        !effType.wireEncoding &&
        !effType.custom?.wireEncoding
      ) {
        effType = { ...effType, wireEncoding: { name: "rfc7231", type: "string" } };
      }

      const isArray = effType.kind === "array";
      const mapped = this.mapper.map(effType, `${op.id}.${p.name}`);
      const innerType = mapped.rustType;
      const fullType = p.optional ? `::std::option::Option<${innerType}>` : innerType;
      const isStructured =
        !isArray &&
        (effType.kind === "map" ||
          (effType.kind === "named" &&
            this.decls.named.get(effType.id)?.kind !== "enum" &&
            this.decls.named.get(effType.id)?.kind !== "open-enum"));

      let itemType: string | undefined;
      let itemFormatExpr: string | undefined;
      let itemParseExpr: string | undefined;
      let delimiter = ",";
      if (effType.kind === "array") {
        delimiter = effType.delimiter ?? ",";
        const itemMapped = this.mapper.map(effType.of, `${op.id}.${p.name}[]`);
        itemType = itemMapped.rustType;
        itemFormatExpr = this.mapper.textFormatExpr(effType.of, "v");
        itemParseExpr = this.mapper.textParseExpr(effType.of, "s");
      }

      const checks = this.validation ? this.mapper.checksFor(effType, p.constraints, mapped) : [];
      const validateExpr = this.validation
        ? this.mapper.nestedValidateExpr(effType, "v", `"${p.wireName}"`)
        : undefined;

      const param: RustParam = {
        name: pName,
        rawName: pRawName,
        wireName: p.wireName,
        location: p.location,
        type: fullType,
        innerType,
        optional: p.optional,
        array: isArray,
        explode: p.explode,
        delimiter,
        ...(itemType ? { itemType } : {}),
        ...(isStructured ? { json: true } : {}),
        isBytes: mapped.isBytes,
        ...(mapped.wireEncoding ? { wireEncoding: mapped.wireEncoding } : {}),
        formatExpr: this.mapper.textFormatExpr(effType, "v"),
        parseExpr: this.mapper.textParseExpr(effType, "s"),
        ...(itemFormatExpr ? { itemFormatExpr } : {}),
        ...(itemParseExpr ? { itemParseExpr } : {}),
        checks,
        ...(validateExpr ? { validateExpr } : {}),
        ...(this.docs && p.docs ? { docs: p.docs } : {}),
        ...(p.deprecated !== undefined ? { deprecated: p.deprecated } : {}),
      };
      params.push(param);
      if (p.location === "path") {
        paramByWire.set(p.wireName, param);
        paramByWire.set(p.name, param);
      }
    }

    // Build path template pieces
    const segments = pathTemplateSegments(op.uriTemplate ?? op.path);
    const pieces: RustPathPiece[] = [];
    if (segments.length === 0) {
      pieces.push({ kind: "literal", text: "/" });
    } else {
      for (const segment of segments) {
        const startsWithSlashOp = segment.length > 0 && segment[0].kind === "param" && segment[0].operator === "/";
        if (!startsWithSlashOp) {
          const prev = pieces.at(-1);
          if (prev?.kind === "literal") prev.text += "/";
          else pieces.push({ kind: "literal", text: "/" });
        }
        for (const seg of segment) {
          if (seg.kind === "literal") {
            const prev = pieces.at(-1);
            if (prev?.kind === "literal") prev.text += seg.text;
            else pieces.push({ kind: "literal", text: seg.text });
          } else {
            const matched = paramByWire.get(seg.name);
            const exploded = matched?.explode
              ? matched.array
                ? ("array" as const)
                : matched.json
                  ? ("record" as const)
                  : undefined
              : undefined;
            pieces.push({
              kind: "param",
              text: matched?.name ?? rustFieldName(seg.name),
              wire: seg.name,
              ...(seg.operator ? { operator: seg.operator } : {}),
              ...(exploded ? { exploded } : {}),
              ...(seg.continued ? { continued: true } : {}),
              ...(matched?.optional ? { optional: true } : {}),
            });
          }
        }
      }
    }

    // Build request body
    const body = op.body ? this.buildRequestBody(op.body, opPrefix, op.id) : undefined;

    // Build responses
    const sorted = [...op.responses].toSorted((a, b) => statusRank(a.statusCodes) - statusRank(b.statusCodes));
    const responses: RustResponse[] = [];
    for (const r of sorted) {
      responses.push(this.buildResponse(r, opPrefix, op.id));
    }

    const successes = responses.filter((r) => !r.isError);
    const errors = responses.filter((r) => r.isError);
    if (errors.some((e) => isStreamKind(e.body?.kind))) {
      throw new Unsupported("streamed error response");
    }

    const streamedSuccesses = successes.filter((s) => isStreamKind(s.body?.kind));
    if (streamedSuccesses.length > 0 && successes.length > 1) {
      throw new Unsupported("streamed response combined with multiple success responses");
    }

    // Check same-status successes have distinct media types
    const byStatus = new Map<string, RustResponse[]>();
    for (const s of successes) {
      const k = typeof s.statusCodes === "number" ? String(s.statusCodes) : JSON.stringify(s.statusCodes);
      const list = byStatus.get(k) ?? [];
      list.push(s);
      byStatus.set(k, list);
    }
    for (const list of byStatus.values()) {
      if (list.length > 1) {
        const cts = new Set(list.map((r) => r.body?.contentType ?? ""));
        if (cts.size < list.length) {
          throw new Unsupported("multiple success responses with the same status and media type");
        }
      }
    }

    const defaultStatus =
      (successes.find((s) => isFixedStatus(s.statusCodes))?.statusCodes as number | undefined) ?? 200;

    const stream = streamedSuccesses[0]?.body?.kind;
    const sseEventEnum = streamedSuccesses[0]?.body?.eventEnumName;
    const hasHeaders = successes.some((s) => s.headers.length > 0);
    const multiSuccess = successes.length > 1;
    const reply =
      !webSocket && !stream && (multiSuccess || hasHeaders || successes.some((s) => !isFixedStatus(s.statusCodes)));

    // Determine successType
    let successType = "()";
    let responseBodyEnum: string | undefined;
    if (stream) {
      successType = streamedSuccesses[0].body!.type;
    } else if (successes.length > 0) {
      const bodyTypes = new Set(successes.map((s) => s.body?.type ?? "()"));
      if (bodyTypes.size === 1) {
        successType = [...bodyTypes][0];
      } else {
        // Generate typed enum <Op>Body
        const enumName = uniqueName(`${opPrefix}Body`, this.usedModelNames);
        const usedVars = new Set<string>();
        const variants: RustResponseBodyVariant[] = [];
        for (const s of successes) {
          const statusLabel =
            typeof s.statusCodes === "number"
              ? `Status${s.statusCodes}`
              : s.statusCodes === "default"
                ? "Default"
                : `Status${s.statusCodes.start}To${s.statusCodes.end}`;
          const ctLabel = s.body ? mediaLabel(s.body.contentType) : "Empty";
          const variantName = uniqueName(`${statusLabel}${ctLabel}`, usedVars);
          if (s.body) s.body.variantName = variantName;
          variants.push({
            variantName,
            type: s.body?.type ?? "()",
            kind: s.body?.kind ?? "json",
            contentType: s.body?.contentType ?? "",
            statusCodes: s.statusCodes,
            ...(s.body?.form ? { form: s.body.form } : {}),
            ...(s.body?.xml ? { xml: s.body.xml } : {}),
            ...(s.body?.formatExpr ? { formatExpr: s.body.formatExpr } : {}),
          });
        }
        this.responseBodyEnums.push({ name: enumName, variants });
        responseBodyEnum = enumName;
        successType = `self::${enumName}`;
      }
    }

    // Consumes & produces for @sharedRoute negotiation
    const consumes = op.body
      ? op.body.optional
        ? [...op.body.contentTypes, null]
        : [...op.body.contentTypes]
      : undefined;
    const produces = [...new Set(successes.flatMap((s) => (s.body?.contentType ? [s.body.contentType] : [])))];

    // Pagination
    const paging = op.paging ? this.buildPaging(op, op.paging, params, successes) : undefined;

    return {
      id: op.id,
      name,
      rawName,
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
      ...(responseBodyEnum ? { responseBodyEnum } : {}),
      ...(sseEventEnum ? { sseEventEnum } : {}),
      reply,
      ...(stream ? { stream } : {}),
      ...(webSocket ? { webSocket: true } : {}),
      ...(paging ? { paging } : {}),
      ...(consumes ? { consumes } : {}),
      produces,
      ...(op.auth ? { auth: op.auth.options } : {}),
    };
  }

  private buildRequestBody(body: BodyIR, opPrefix: string, opId: string): RustBody {
    const rawName = body.name ? rustFieldName(body.name, "body") : "body";
    const name = rawName === "ctx" || rawName === "self" ? "body" : rawName;
    const contentType = pickContentType(body.contentTypes, body.kind);
    const mergePatch = body.contentTypes.some((ct) => ct.toLowerCase().includes("merge-patch+json"));

    if (body.jsonLines) {
      const m = this.mapper.map(body.jsonLines, `${opId}.body`);
      return {
        name,
        rawName: stripRaw(name),
        innerType: m.rustType,
        type: m.rustType,
        kind: "jsonl",
        contentType: contentType || "application/jsonl",
        optional: body.optional,
        mergePatch: false,
        isBytes: m.isBytes,
        ...(this.docs && body.docs ? { docs: body.docs } : {}),
      };
    }

    if (body.rawStream) {
      if (!this.rawStreamsEnabled) {
        throw new Unsupported("raw HTTP streams require features.raw-streams");
      }
      const isText = body.rawStream === "text";
      const innerType = isText ? "::std::string::String" : "::std::vec::Vec<u8>";
      return {
        name,
        rawName: stripRaw(name),
        innerType,
        type: innerType,
        kind: isText ? "raw-text" : "raw-bytes",
        contentType: contentType || (isText ? "text/plain" : "application/octet-stream"),
        optional: body.optional,
        mergePatch: false,
        isBytes: !isText,
        ...(this.docs && body.docs ? { docs: body.docs } : {}),
      };
    }

    if (body.kind === "file") {
      return {
        name,
        rawName: stripRaw(name),
        innerType: "self::runtime::ApiFile",
        type: body.optional ? "::std::option::Option<self::runtime::ApiFile>" : "self::runtime::ApiFile",
        kind: "file",
        contentType: contentType || (body.file?.isText ? "text/plain" : "application/octet-stream"),
        optional: body.optional,
        mergePatch: false,
        isBytes: false,
        ...(this.docs && body.docs ? { docs: body.docs } : {}),
      };
    }

    if (body.kind === "multipart") {
      const form = this.buildForm(`${opPrefix}Form`, body.parts ?? [], body.tupleMultipart === true, opId);
      const innerType = `self::${form.name}`;
      return {
        name,
        rawName: stripRaw(name),
        innerType,
        type: body.optional ? `::std::option::Option<${innerType}>` : innerType,
        kind: "multipart",
        contentType: contentType || "multipart/form-data",
        optional: body.optional,
        mergePatch: false,
        isBytes: false,
        form,
        ...(this.docs && body.docs ? { docs: body.docs } : {}),
      };
    }

    // Single body: JSON, XML, text, or bytes
    const kind = classifySingleBodyKind(body.type, body.contentTypes);
    let xmlBody: RustXmlBody | undefined;
    if (kind === "xml") {
      const innerRef = body.type.kind === "nullable" ? body.type.of : body.type;
      if (innerRef.kind !== "scalar") {
        xmlBody = this.xml.body(body.type);
      }
    }

    const mapped = this.mapper.map(body.type, `${opId}.body`);
    const innerType = mapped.rustType;
    const fullType = body.optional || mapped.nullable ? `::std::option::Option<${innerType}>` : innerType;
    const validateExpr = this.validation ? this.mapper.nestedValidateExpr(body.type, "v", `"body"`) : undefined;

    return {
      name,
      rawName: stripRaw(name),
      innerType,
      type: fullType,
      kind,
      contentType: contentType || defaultContentTypeFor(kind),
      optional: body.optional || mapped.nullable,
      mergePatch,
      isBytes: mapped.isBytes,
      ...(mapped.wireEncoding ? { wireEncoding: mapped.wireEncoding } : {}),
      parseExpr: this.mapper.textParseExpr(body.type, "s"),
      formatExpr: this.mapper.textFormatExpr(body.type, "v"),
      ...(validateExpr ? { validateExpr } : {}),
      ...(this.docs && body.docs ? { docs: body.docs } : {}),
      ...(xmlBody ? { xml: xmlBody } : {}),
    };
  }

  private buildResponse(r: ResponseIR, opPrefix: string, opId: string): RustResponse {
    const headers: RustResponseHeader[] = r.headers.map((h) => {
      let effType = h.type;
      if (
        effType.kind === "scalar" &&
        (effType.name === "utcDateTime" || effType.name === "offsetDateTime") &&
        !effType.wireEncoding &&
        !effType.custom?.wireEncoding
      ) {
        effType = { ...effType, wireEncoding: { name: "rfc7231", type: "string" } };
      }
      const mapped = this.mapper.map(effType, `${opId}.header.${h.name}`);
      const innerType = mapped.rustType;
      return {
        name: rustFieldName(h.name, "header"),
        wireName: h.wireName,
        type: h.optional ? `::std::option::Option<${innerType}>` : innerType,
        innerType,
        optional: h.optional,
        parseExpr: this.mapper.textParseExpr(effType, "s"),
        formatExpr: this.mapper.textFormatExpr(effType, "v"),
      };
    });

    if (!r.body) {
      return {
        statusCodes: r.statusCodes,
        isError: r.isError,
        headers,
        ...(r.description ? { description: r.description } : {}),
      };
    }

    const rb = r.body;
    const contentType = pickContentType(rb.contentTypes, rb.file ? "file" : rb.multipart ? "multipart" : "single");

    if (rb.stream?.protocol === "sse") {
      if (rb.stream.events && rb.stream.events.length > 0) {
        const enumName = uniqueName(`${opPrefix}Event`, this.usedModelNames);
        const usedVars = new Set<string>();
        const events: RustEvent[] = rb.stream.events.map((ev) => {
          const variantName = uniqueName(rustTypeName(ev.name, "Event"), usedVars);
          const isText = ev.contentType.toLowerCase().startsWith("text/") && !ev.contentType.includes("json");
          const mapped = this.mapper.map(ev.payload, `${opId}.event.${ev.name}`);
          return {
            name: ev.name,
            variantName,
            type: mapped.rustType,
            kind: isText ? "text" : "json",
            terminal: ev.terminal,
          };
        });
        this.sseEventEnums.push({ name: enumName, events });
        return {
          statusCodes: r.statusCodes,
          isError: r.isError,
          headers,
          body: {
            type: `self::runtime::SseEvent<self::${enumName}>`,
            kind: "sse",
            contentType: "text/event-stream",
            events,
            eventEnumName: enumName,
            isBytes: false,
          },
          ...(r.description ? { description: r.description } : {}),
        };
      }
      return {
        statusCodes: r.statusCodes,
        isError: r.isError,
        headers,
        body: {
          type: "self::runtime::SseEvent<::std::string::String>",
          kind: "sse",
          contentType: "text/event-stream",
          isBytes: false,
        },
        ...(r.description ? { description: r.description } : {}),
      };
    }

    if (rb.jsonLines) {
      const m = this.mapper.map(rb.jsonLines, `${opId}.jsonl`);
      return {
        statusCodes: r.statusCodes,
        isError: r.isError,
        headers,
        body: {
          type: m.rustType,
          kind: "jsonl",
          contentType: contentType || "application/jsonl",
          isBytes: m.isBytes,
        },
        ...(r.description ? { description: r.description } : {}),
      };
    }

    if (rb.rawStream) {
      if (!this.rawStreamsEnabled) {
        throw new Unsupported("raw HTTP streams require features.raw-streams");
      }
      const isText = rb.rawStream === "text";
      return {
        statusCodes: r.statusCodes,
        isError: r.isError,
        headers,
        body: {
          type: isText ? "::std::string::String" : "::std::vec::Vec<u8>",
          kind: isText ? "raw-text" : "raw-bytes",
          contentType: contentType || (isText ? "text/plain" : "application/octet-stream"),
          isBytes: !isText,
        },
        ...(r.description ? { description: r.description } : {}),
      };
    }

    if (rb.file) {
      return {
        statusCodes: r.statusCodes,
        isError: r.isError,
        headers,
        body: {
          type: "self::runtime::ApiFile",
          kind: "file",
          contentType: contentType || (rb.file.isText ? "text/plain" : "application/octet-stream"),
          isBytes: false,
        },
        ...(r.description ? { description: r.description } : {}),
      };
    }

    if (rb.multipart) {
      const form = this.buildForm(`${opPrefix}ResponseForm`, rb.multipart.parts, rb.multipart.tuple, opId);
      return {
        statusCodes: r.statusCodes,
        isError: r.isError,
        headers,
        body: {
          type: `self::${form.name}`,
          kind: "multipart",
          contentType: contentType || "multipart/form-data",
          form,
          isBytes: false,
        },
        ...(r.description ? { description: r.description } : {}),
      };
    }

    const kind = classifySingleBodyKind(rb.type, rb.contentTypes);
    let xmlBody: RustXmlBody | undefined;
    if (kind === "xml") {
      const innerRef = rb.type.kind === "nullable" ? rb.type.of : rb.type;
      if (innerRef.kind !== "scalar") {
        xmlBody = this.xml.body(rb.type);
      }
    }
    const mapped = this.mapper.map(rb.type, `${opId}.response`);
    const type = mapped.nullable ? `::std::option::Option<${mapped.rustType}>` : mapped.rustType;

    return {
      statusCodes: r.statusCodes,
      isError: r.isError,
      headers,
      body: {
        type,
        kind,
        contentType: contentType || defaultContentTypeFor(kind),
        isBytes: mapped.isBytes,
        ...(mapped.wireEncoding ? { wireEncoding: mapped.wireEncoding } : {}),
        parseExpr: this.mapper.textParseExpr(rb.type, "s"),
        formatExpr: this.mapper.textFormatExpr(rb.type, "v"),
        ...(xmlBody ? { xml: xmlBody } : {}),
      },
      ...(r.description ? { description: r.description } : {}),
    };
  }

  private buildForm(baseName: string, parts: PartIR[], tuple: boolean, opId: string): RustForm {
    const name = uniqueName(baseName, this.usedModelNames);
    const usedFields = new Set<string>();
    const rustParts: RustPart[] = parts.map((p, idx) => {
      if (p.contentTypes.some((ct) => isXmlMediaType(ct)) && !p.contentTypes.some((ct) => ct.includes("json"))) {
        throw new Unsupported(`XML multipart part '${p.name}'`);
      }
      const field = uniqueName(rustFieldName(tuple ? `item${idx + 1}` : p.property, `part${idx + 1}`), usedFields);
      const rawField = stripRaw(field);
      const wire = p.name || `part${idx + 1}`;
      let elementType = "self::runtime::ApiFile";
      let isBytes = false;
      let wireEncoding = undefined;
      let parseExpr = `::std::result::Result::<::std::string::String, ::std::string::String>::Ok(s.to_string())`;
      let formatExpr = `v.to_string()`;

      if (p.kind !== "file") {
        const m = this.mapper.map(p.type, `${opId}.part.${p.name}`);
        elementType = m.rustType;
        isBytes = m.isBytes;
        wireEncoding = m.wireEncoding;
        parseExpr = this.mapper.textParseExpr(p.type, "s");
        formatExpr = this.mapper.textFormatExpr(p.type, "v");
      }

      const fieldType = p.multi
        ? `::std::vec::Vec<${elementType}>`
        : p.optional
          ? `::std::option::Option<${elementType}>`
          : elementType;

      return {
        field,
        rawField,
        wire,
        kind: p.kind,
        multi: p.multi,
        optional: p.optional,
        elementType,
        fieldType,
        ...(p.contentTypes[0] ? { contentType: p.contentTypes[0] } : {}),
        isBytes,
        ...(wireEncoding ? { wireEncoding } : {}),
        parseExpr,
        formatExpr,
        ...(this.docs && p.docs ? { docs: p.docs } : {}),
      };
    });

    const form: RustForm = { id: `${opId}#${name}`, name, parts: rustParts, tuple };
    this.forms.push(form);
    return form;
  }

  private buildPaging(
    op: OperationIR,
    paging: PagingIR,
    params: RustParam[],
    successes: RustResponse[],
  ): RustPaging | undefined {
    if (successes.length !== 1 || !successes[0].body) {
      reportDiagnostic(this.program, {
        code: "unsupported-paging",
        format: { id: op.id, reason: "paging requires a single success response body" },
        target: NoTarget,
      });
      return undefined;
    }

    const resolveSteps = (field: PagingFieldIR): RustPagingStep[] =>
      field.path.map((seg) => {
        const struct = seg.model ? this.decls.structById.get(seg.model) : undefined;
        const found = struct?.fields.find((f) => f.wireName === seg.wireName);
        return {
          field: found?.name ?? rustFieldName(seg.name),
          optional: found ? found.optional || found.nullable : false,
          wireName: seg.wireName,
        };
      });

    const resolveField = (f?: PagingFieldIR): RustPagingField | undefined => {
      if (!f) return undefined;
      if (f.location === "header") return { kind: "header", header: f.header ?? f.path[0]?.wireName ?? "" };
      return { kind: "body", steps: resolveSteps(f) };
    };

    const items = resolveSteps(paging.items);

    const findParam = (p?: { location: string; name: string; wireName: string }) => {
      if (!p || p.location === "body") return undefined;
      return params.find((x) => x.wireName === p.wireName && x.location === p.location);
    };

    const nextLink = resolveField(paging.nextLink);
    const prevLink = resolveField(paging.prevLink);
    const firstLink = resolveField(paging.firstLink);
    const lastLink = resolveField(paging.lastLink);

    let token: RustPaging["token"];
    if (paging.continuationToken) {
      const resp = resolveField(paging.continuationToken.response);
      const req = findParam(paging.continuationToken.request);
      if (resp && req) {
        token = { response: resp, paramName: req.name, paramType: req.innerType, paramOptional: req.optional };
      }
    }

    const offParam = findParam(paging.offset);
    const pageIdxParam = findParam(paging.pageIndex);
    const pageSizeParam = findParam(paging.pageSize);

    if (!nextLink && !token && !offParam && !pageIdxParam) {
      return undefined;
    }

    const itemMapped = this.mapper.map(paging.itemType, `${op.id}.pageItem`);
    return {
      items,
      ...(nextLink ? { nextLink } : {}),
      ...(prevLink ? { prevLink } : {}),
      ...(firstLink ? { firstLink } : {}),
      ...(lastLink ? { lastLink } : {}),
      ...(token ? { token } : {}),
      ...(offParam
        ? { offset: { paramName: offParam.name, paramType: offParam.innerType, paramOptional: offParam.optional } }
        : {}),
      ...(pageIdxParam
        ? {
            pageIndex: {
              paramName: pageIdxParam.name,
              paramType: pageIdxParam.innerType,
              paramOptional: pageIdxParam.optional,
            },
          }
        : {}),
      ...(pageSizeParam
        ? {
            pageSize: {
              paramName: pageSizeParam.name,
              paramType: pageSizeParam.innerType,
              paramOptional: pageSizeParam.optional,
            },
          }
        : {}),
      itemType: itemMapped.rustType,
    };
  }
}

function pickContentType(contentTypes: string[], kind: "single" | "multipart" | "file"): string {
  if (contentTypes.length === 0) {
    if (kind === "multipart") return "multipart/form-data";
    if (kind === "file") return "application/octet-stream";
    return "application/json";
  }
  const json = contentTypes.find((c) => isJsonMediaType(c));
  if (json) return json;
  return contentTypes[0];
}

function isJsonMediaType(ct: string): boolean {
  const lower = ct.toLowerCase().split(";")[0].trim();
  return lower === "application/json" || lower.endsWith("+json");
}

function classifySingleBodyKind(ref: TypeRef, contentTypes: string[]): RustBodyKind {
  const inner = ref.kind === "nullable" ? ref.of : ref;
  const hasJson = contentTypes.some((c) => isJsonMediaType(c));
  const hasXml = contentTypes.some((c) => isXmlMediaType(c));
  if (hasJson) return "json";
  if (hasXml) return "xml";
  if (contentTypes.some((c) => c.toLowerCase().startsWith("text/"))) return "text";
  if (inner.kind === "scalar" && inner.name === "bytes") return "bytes";
  if (contentTypes.length > 0 && !hasJson) {
    const ct = contentTypes[0].toLowerCase().split(";")[0].trim();
    if (
      ct === "application/octet-stream" ||
      ct.startsWith("image/") ||
      ct.startsWith("audio/") ||
      ct.startsWith("video/")
    ) {
      return "bytes";
    }
  }
  return "json";
}

function defaultContentTypeFor(kind: RustBodyKind): string {
  switch (kind) {
    case "xml":
      return "application/xml";
    case "text":
    case "raw-text":
      return "text/plain";
    case "bytes":
    case "file":
    case "raw-bytes":
      return "application/octet-stream";
    case "multipart":
      return "multipart/form-data";
    case "sse":
      return "text/event-stream";
    case "jsonl":
      return "application/jsonl";
    case "json":
      return "application/json";
  }
}

function mediaLabel(ct: string): string {
  const lower = ct.toLowerCase().split(";")[0].trim();
  if (lower.includes("json")) return "Json";
  if (lower.includes("xml")) return "Xml";
  if (lower.startsWith("text/")) return "Text";
  if (lower.includes("octet-stream")) return "Bytes";
  if (lower.startsWith("multipart/")) return "Multipart";
  return rustTypeName(lower.replaceAll(/[^a-z0-9]+/g, "_"), "Body");
}
