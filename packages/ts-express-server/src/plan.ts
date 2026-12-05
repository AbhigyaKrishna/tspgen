import { NoTarget, type Program } from "@typespec/compiler";
import {
  authKind,
  authSchemeTarget,
  reportDiagnostic as reportCoreDiagnostic,
  reportUnsupportedFeature,
  resolveMeta,
  SWAGGER_UI,
  type FileSpec,
  type TargetContext,
} from "@abhigyakrishna/tspgen-core";
import {
  modelsPrefix,
  propertyKey,
  relativeSpecifier,
  renderImports,
  reportDiagnostic,
  type TsGroup,
  type TsImport,
  type TsIR,
  type TsOperation,
  type TsService,
} from "@abhigyakrishna/tspgen-typescript";
import { reportDiagnostic as reportExpressDiagnostic } from "./lib.js";
import { mockFiles } from "./mocks.js";
import { names } from "./names.js";
import type { ExpressServerOptions } from "./options.js";
import { compareRoutes, expressRoute, type ExpressRoute } from "./paths.js";
import {
  hoistSchema,
  httpRoute,
  key,
  rawStreamOf,
  singleEvents,
  socketRoute,
  type PlanIR,
  type Route,
  type RouteCtx,
  type ServerAuth,
} from "./route-codegen.js";
import { EFFECT, paramKind, setSchemaDeclarations, ZOD, type SchemaDialect } from "./schema.js";
import { indistinct, produces, routeKey, shareParams, type Alternative } from "./shared-routes.js";

export { paramKind, type SchemaDialect };

export const RUNTIME = "server/runtime";
export const WEBSOCKET = "server/websocket";
const INDEX = "server/index";
const DOCS = "server/docs";
const TARGET = "the Express server";
const HTTP_ERROR: TsImport = { name: "HttpError", from: "api/errors", typeOnly: false, root: "models" };
const external = (name: string, from: string, typeOnly = false): TsImport => ({ name, from, typeOnly, external: true });

const str = (value: string) => JSON.stringify(value);

function file(
  path: string,
  ir: PlanIR,
  imports: TsImport[],
  body: string,
  data: Record<string, unknown> = {},
): FileSpec {
  return {
    path: `${path}.ts`,
    template: "ts/file",
    data: {
      imports: renderImports(path, imports, ir.importExtension, ir.modelsPrefix),
      body,
      zod: ir.zod,
      schemaLib: ir.dialect?.lib,
      ...data,
    },
  };
}

/** Operations marked `webSocket` (server scope, the `typescript` scope, or the Next.js client's scope). */
function isWebSocket(program: Program, op: TsOperation, report = true): boolean {
  const value =
    resolveMeta(op.meta, "typescript", "ts-express-server").webSocket ??
    resolveMeta(op.meta, "typescript", "ts-nextjs-client").webSocket;
  if (value === undefined || value === false) return false;
  const success =
    op.result.kind === "union"
      ? op.result.decl.variants.some((v) => Boolean(v.body) || v.headers.length > 0)
      : op.result.type.text !== "void";
  const reason =
    value !== true
      ? "webSocket metadata must be a boolean"
      : op.verb !== "get"
        ? "it must be a GET operation"
        : op.body
          ? "it has a request body"
          : success
            ? "it has a success body or success headers"
            : undefined;
  if (reason) {
    if (report)
      reportDiagnostic(program, { code: "invalid-websocket", format: { operation: op.id, reason }, target: NoTarget });
    return false;
  }
  return true;
}

function serverAuth(program: Program, s: TsService): ServerAuth | undefined {
  const schemes: ServerAuth["schemes"] = new Map();
  for (const auth of s.auth) {
    if (auth.type === "noAuth") continue;
    const kind = authKind(auth);
    schemes.set(auth.id, { auth, kind: kind ?? "custom" });
    if (kind) continue;
    reportCoreDiagnostic(program, {
      code: "unsupported-auth-scheme",
      messageId: "hook",
      format: {
        scheme: auth.id,
        kind: auth.type === "http" ? `http ${auth.scheme ?? ""}`.trim() : auth.type,
        target: TARGET,
        hook: `a custom verifier (auth.${auth.id})`,
      },
      target: authSchemeTarget(program, s.id, auth),
    });
  }
  const used = s.groups.some((g) => g.operations.some((op) => op.auth?.options.some((o) => o.length > 0)));
  if (!used) return undefined;
  return {
    schemes,
    alternatives(op) {
      if (!op.auth || op.auth.options.length === 0) return undefined;
      const options = op.auth.options;
      if (options.every((o) => o.length === 0)) return undefined;
      return `[${options
        .map(
          (o) =>
            `[${[...new Set(o)]
              .map((id) => {
                const { auth, kind } = schemes.get(id)!;
                const location =
                  kind === "apiKey" ? `, in: ${str(auth.in ?? "header")}, name: ${str(auth.name ?? "")}` : "";
                const challenge =
                  kind === "custom" && auth.type === "http" && auth.scheme ? `, challenge: ${str(auth.scheme)}` : "";
                return `{ id: ${str(id)}, kind: ${str(kind)}${location}${challenge} }`;
              })
              .join(", ")}]`,
        )
        .join(", ")}]`;
    },
  };
}

/** Why an operation cannot be served, or undefined. */
function unsupportedReason(op: TsOperation): string | undefined {
  if (op.body?.kind === "multipart" && !op.body.parts?.length) return "its multipart body has no parts";
  return undefined;
}

function paramsDecl(
  g: TsGroup,
  op: TsOperation,
  formatJsdoc: (docs?: string, indent?: string, deprecated?: string) => string,
): string | undefined {
  const fields = [
    ...op.params.map((p) => ({
      key: p.name,
      type: p.type.text,
      optional: p.optional,
      docs: p.docs,
      deprecated: p.deprecated,
    })),
    ...(op.body
      ? [
          {
            key: op.body.name,
            type: op.body.type.text,
            optional: op.body.optional,
            docs: op.body.docs,
            deprecated: op.body.deprecated,
          },
        ]
      : []),
  ];
  if (fields.length === 0) return undefined;
  const lines = fields.map(
    (f) => `${formatJsdoc(f.docs, "  ", f.deprecated)}  ${key(f.key)}${f.optional ? "?" : ""}: ${f.type};`,
  );
  return `export interface ${names.params(g, op)} {\n${lines.join("\n")}\n}`;
}

export interface ExpressGroup {
  group: TsGroup;
  operations: TsOperation[];
  paramsDecls: string[];
}

function jsdoc(docs?: string, indent = "", deprecated?: string): string {
  const sanitize = (text: string) => text.replaceAll("*/", "* /").replaceAll(/\r\n|\r|\n|\u2028|\u2029/g, "\n");
  const lines = [
    ...(docs ? sanitize(docs).split("\n") : []),
    ...(deprecated ? sanitize(`@deprecated ${deprecated}`).split("\n") : []),
  ];
  if (lines.length === 0) return "";
  return `${indent}/**\n${lines.map((l) => `${indent} *${l ? ` ${l}` : ""}`).join("\n")}\n${indent} */\n`;
}

/** The type a handler returns: streams may be any (async) iterable or a ReadableStream; events may carry SseFields. */
function returnType(op: TsOperation): string {
  const r = op.result;
  if (r.kind === "single" && r.stream) {
    const item = singleEvents(op) ? `(${r.stream.type.text}) & SseFields` : r.stream.type.text;
    return `AsyncIterable<${item}> | Iterable<${item}>${rawStreamOf(r.stream) ? ` | ReadableStream<${item}>` : ""}`;
  }
  return r.type.text;
}

/** A planned service: its file, and what the mock server needs of it. */
export interface PlannedService {
  spec: FileSpec;
  sockets: boolean;
  groups: ExpressGroup[];
  socketOps: Set<TsOperation>;
  routed: boolean;
  /** Some routes are shared by several operations. */
  shared: boolean;
  /** Some multipart response parts are encoded by their schemas. */
  partEncode: boolean;
  /** Media types other than text/* of bodies read as text. */
  textTypes: string[];
  /** Some operations take a declared Content-Type. */
  contentTypes: boolean;
  authIds: string[];
}

function serviceFile(
  program: Program,
  ir: PlanIR,
  s: TsService,
  validate: boolean,
  validateResponses: boolean,
  apiVersion?: RouteCtx["apiVersion"],
  otel = false,
  allVersions = false,
): PlannedService | undefined {
  const c: RouteCtx = {
    ir,
    validate,
    use: new Set(),
    imports: [],
    hoisted: [],
    hoistedSchemas: new Map(),
    types: new Set(),
    ...(apiVersion ? { apiVersion } : {}),
    ...(otel ? { otel } : {}),
  };
  if (apiVersion && allVersions) c.use.add("otherVersion");
  const auth = serverAuth(program, s);
  const groups: ExpressGroup[] = [];
  const routes: Route[] = [];
  const sockets: Route[] = [];
  const socketOps = new Set<TsOperation>();
  // Operations sharing a verb and path, in declaration order: told apart by Accept and Content-Type.
  const byRoute = new Map<string, TsOperation[]>();
  for (const op of s.groups.flatMap((g) => g.operations)) {
    if (unsupportedReason(op) || isWebSocket(program, op, false)) continue;
    const same = byRoute.get(routeKey(op)) ?? [];
    byRoute.set(routeKey(op), [...same, op]);
  }
  const unreachable = new Map<TsOperation, string>();
  const sharedOf = new Map<string, { ops: TsOperation[]; name: string; route?: ExpressRoute }>();
  for (const [rKey, ops] of byRoute) {
    if (ops.length < 2) continue;
    const kept: TsOperation[] = [];
    for (const op of ops) {
      const clash = indistinct(op, kept);
      if (clash)
        unreachable.set(
          op,
          `it has the verb and path of '${clash.id}', and neither Accept nor Content-Type tells them apart`,
        );
      else kept.push(op);
    }
    if (kept.length < 2) continue;
    const name = `alternatives${sharedOf.size + 1}`;
    sharedOf.set(rKey, { ops: kept, name });
    const alternatives = kept.map((op): Alternative => ({
      ...(produces(op) ? { accepts: produces(op)! } : {}),
      ...(op.body
        ? {
            consumes: op.body.contentTypes ?? [op.body.contentType],
            ...(op.body.optional ? { bodyOptional: true } : {}),
          }
        : {}),
    }));
    c.types.add("RouteAlternative");
    c.hoisted.push(`const ${name}: RouteAlternative[] = ${JSON.stringify(alternatives)};`);
  }
  for (const g of s.groups) {
    const operations: TsOperation[] = [];
    for (const op of g.operations) {
      const reason = unsupportedReason(op) ?? unreachable.get(op);
      if (reason) {
        reportExpressDiagnostic(program, {
          code: "express-server-unsupported",
          format: { operation: op.id, reason },
          target: NoTarget,
        });
        continue;
      }
      const socket = isWebSocket(program, op);
      const route = expressRoute(program, op, socket);
      if (route === undefined) continue;
      operations.push(op);
      if (socket) {
        socketOps.add(op);
        sockets.push(socketRoute(g, op, route, auth, c));
      } else {
        const shared = sharedOf.get(routeKey(op));
        if (!shared) {
          routes.push(httpRoute(g, op, route, auth, c));
          continue;
        }
        c.use.add("when");
        const joint = shareParams(route, (shared.route ??= route));
        routes.push(httpRoute(g, op, joint, auth, c, `when(${shared.name}, ${shared.ops.indexOf(op)})`));
      }
    }
    if (operations.length === 0) continue;
    groups.push({ group: g, operations, paramsDecls: operations.flatMap((op) => paramsDecl(g, op, jsdoc) ?? []) });
  }
  if (groups.length === 0) return undefined;
  // Stable sort: literal segments before parameters before wildcards, RegExp routes last.
  const ordered = routes
    .map((r, i) => ({ r, i }))
    .toSorted((a, b) => compareRoutes(a.r.route, b.r.route) || a.i - b.i)
    .map((x) => x.r);
  const orderedSockets = sockets
    .map((r, i) => ({ r, i }))
    .toSorted((a, b) => compareRoutes(a.r.route, b.r.route, true) || a.i - b.i)
    .map((x) => x.r);
  const parsers = ordered.some((r) => r.lines[0].includes("parsers."));
  // Typed error bodies with date codecs are encoded by their schema.
  const encoders = new Map<string, string>();
  const d = ir.dialect;
  if (d) {
    for (const op of groups.flatMap((eg) => eg.operations)) {
      for (const e of op.errors) {
        if (!e.body?.codec || encoders.has(e.errorClass.text)) continue;
        c.imports.push(...e.errorClass.imports.map((i) => ({ ...i, typeOnly: false })), d.base, ...d.imports(e.body));
        const schema = hoistSchema(d.schema(e.body), c);
        encoders.set(
          e.errorClass.text,
          `[${e.errorClass.text}, (body) => ${d.encode(schema, `body as ${e.body.text}`)}]`,
        );
        c.imports.push(...e.body.imports);
      }
    }
  }
  const path = names.serviceFile(s);
  const runtime = (name: string, typeOnly = false): TsImport => ({ name, from: RUNTIME, typeOnly });
  const ws = (name: string, typeOnly = false): TsImport => ({ name, from: WEBSOCKET, typeOnly });
  const schemes = auth ? [...auth.schemes.values()] : [];
  const imports: TsImport[] = [
    ...(ordered.length > 0
      ? [
          external("Router", "express"),
          runtime("errorHandler"),
          runtime("HandlerContext", true),
          runtime("RouterOptions", true),
        ]
      : []),
    ...(parsers ? [runtime("bodyParsers")] : []),
    ...(encoders.size > 0 ? [runtime("ErrorEncoder", true)] : []),
    ...(schemes.some((x) => x.kind !== "custom") ? [runtime("AuthVerifier", true)] : []),
    ...(schemes.some((x) => x.kind === "custom") ? [runtime("CustomAuthVerifier", true)] : []),
    ...(schemes.some((x) => x.kind === "basic") ? [runtime("BasicCredentials", true)] : []),
    ...(sockets.length > 0
      ? [
          external("WebSocket", "ws", true),
          external("Server", "node:http", true),
          ws("attachWebSockets"),
          ws("UpgradeContext", true),
          ws("WebSocketOptions", true),
          ws("WebSocketServer", true),
        ]
      : []),
    ...[...c.use].map((n) => runtime(n)),
    ...[...c.types].map((n) => runtime(n, true)),
    ...(groups.some((eg) => eg.operations.some((op) => !socketOps.has(op) && singleEvents(op)))
      ? [runtime("SseFields", true)]
      : []),
    ...c.imports,
  ];
  const handlerSignature = (g: TsGroup, op: TsOperation) => {
    const params = op.params.length > 0 || op.body ? `params: ${names.params(g, op)}, ` : "";
    if (socketOps.has(op)) return `${op.name}(${params}socket: WebSocket, ctx: UpgradeContext): void | Promise<void>;`;
    const result = returnType(op);
    return `${op.name}(${params}ctx: HandlerContext): Promise<${result}> | ${result};`;
  };
  const authMembers = schemes.map(({ auth: a, kind }) =>
    kind === "custom"
      ? {
          key: propertyKey(a.id),
          optional: true,
          type: "CustomAuthVerifier",
          docs: `Checks the ${a.type === "http" ? `http ${a.scheme ?? ""}` : a.type} scheme, which the server cannot read itself; without it, alternatives needing it fail.`,
        }
      : {
          key: propertyKey(a.id),
          optional: false,
          type: `AuthVerifier<${kind === "basic" ? "BasicCredentials" : "string"}>`,
          docs:
            kind === "basic"
              ? "Checks HTTP Basic credentials."
              : kind === "bearer"
                ? "Checks a bearer token (Authorization: Bearer …)."
                : `Checks the API key sent in the ${a.in ?? "header"} '${a.name ?? ""}'.`,
        },
  );
  return {
    sockets: sockets.length > 0,
    groups,
    socketOps,
    routed: ordered.length > 0,
    shared: sharedOf.size > 0,
    partEncode: c.partEncode === true,
    textTypes: [...(c.textTypes ?? [])],
    contentTypes: c.use.has("contentTypeParam"),
    authIds: schemes.map((x) => x.auth.id),
    spec: file(path, ir, imports, "ts-express/service", {
      service: s,
      groups,
      hoisted: c.hoisted,
      routes: ordered.map((r) => r.lines.join("\n")),
      sockets: orderedSockets.map((r) => r.lines.join("\n")),
      parsers,
      encoders: [...encoders.values()],
      validateResponses,
      allVersions: apiVersion !== undefined && allVersions,
      apiVersion: routes.length > 0 || sockets.length > 0 ? apiVersion : undefined,
      authMembers,
      // Only custom schemes: every verifier is optional, and so is `auth`.
      authOptional: authMembers.every((m) => m.optional),
      names,
      jsdoc,
      handlerSignature,
    }),
  };
}

/** The version a versioned service serves, with where requests carry it, when `api-version` is set. */
function apiVersionOf(ir: TsIR, options: ExpressServerOptions, service: TsService): RouteCtx["apiVersion"] {
  const option = options["api-version"];
  const version = ir.api.services.find((s) => s.id === service.id)?.version?.value;
  return option && version !== undefined ? { ...option, version } : undefined;
}

/** `swagger-ui`; versions generated together have their own default paths. */
function docsFile(ir: PlanIR, options: ExpressServerOptions, service: TsService, ctx: TargetContext): FileSpec {
  const version = ctx.emitterOptions["all-versions"];
  const suffix = typeof version === "string" ? `/${version.replaceAll(/[^A-Za-z0-9._~-]+/g, "-")}` : "";
  return file(DOCS, ir, [external("Router", "express"), external("readFile", "node:fs/promises")], "ts-express/docs", {
    document: options["openapi-path"],
    docsPath: options["docs-path"] ?? `/docs${suffix}`,
    openapiPath: options["openapi-route"] ?? `/openapi${suffix}`,
    title: ir.api.services.find((s) => s.id === service.id)?.title ?? service.name,
    swaggerUi: SWAGGER_UI,
  });
}

export function planExpressFiles(tsIR: TsIR, options: ExpressServerOptions, ctx: TargetContext): FileSpec[] {
  const requested = options["schema-library"];
  const lib = requested ?? (tsIR.zod ? "zod" : tsIR.effect ? "effect" : undefined);
  const available = lib === "zod" ? tsIR.zod : lib === "effect" ? tsIR.effect === true : false;
  if (requested && !available) {
    reportCoreDiagnostic(ctx.program, {
      code: "unsupported-feature",
      messageId: "option",
      format: {
        key: `schema-library: ${requested}`,
        reason: `without features.${requested} on the TypeScript emitter; requests are not validated`,
      },
      target: NoTarget,
    });
  }
  const dialect = available ? (lib === "zod" ? ZOD : EFFECT) : undefined;
  const ir: PlanIR = {
    ...tsIR,
    modelsPrefix: modelsPrefix(ctx.outputDir, ctx.modelsOutputDir),
    ...(dialect ? { dialect } : {}),
  };
  setSchemaDeclarations(ir.declarations);
  const validate = options.features.validate && dialect !== undefined;
  if (!dialect) {
    reportUnsupportedFeature(
      ctx.program,
      ctx.features,
      "validate",
      "neither features.zod nor features.effect on the TypeScript emitter",
    );
    reportUnsupportedFeature(
      ctx.program,
      ctx.features,
      "validate-responses",
      "neither features.zod nor features.effect on the TypeScript emitter",
    );
  }
  const validateResponses = options.features["validate-responses"] && dialect !== undefined;
  const otel = options.features.opentelemetry;
  const allVersions = typeof ctx.emitterOptions["all-versions"] === "string";
  const services = ir.services.filter((s) => s.groups.length > 0);
  const planned = services.flatMap((s) => {
    const result = serviceFile(
      ctx.program,
      ir,
      s,
      validate,
      validateResponses,
      apiVersionOf(ir, options, s),
      otel,
      allVersions,
    );
    return result ? [{ service: s, ...result }] : [];
  });
  if (planned.length === 0) return [];
  const sockets = planned.some((p) => p.sockets);
  const apiVersioned = services.some((s) => apiVersionOf(ir, options, s) !== undefined);
  // `big-numbers`: JSON is parsed and written with the codecs file's lossless parseJson/stringifyJson.
  const exact = ir.exactJson === true && ir.codecsFile !== undefined;
  const codecs = (name: string): TsImport => ({ name, from: ir.codecsFile!, typeOnly: false, root: "models" });
  return [
    file(
      RUNTIME,
      ir,
      [
        ...(exact ? [] : [external("json", "express")]),
        external("raw", "express"),
        external("text", "express"),
        external("ErrorRequestHandler", "express", true),
        external("NextFunction", "express", true),
        external("Request", "express", true),
        external("RequestHandler", "express", true),
        external("Response", "express", true),
        external("IncomingHttpHeaders", "node:http", true),
        HTTP_ERROR,
        ...(dialect ? [dialect.base] : []),
        ...(exact ? [codecs("parseJson"), codecs("stringifyJson")] : []),
        ...(otel
          ? [
              external("context", "@opentelemetry/api"),
              external("propagation", "@opentelemetry/api"),
              external("SpanKind", "@opentelemetry/api"),
              external("SpanStatusCode", "@opentelemetry/api"),
              external("trace", "@opentelemetry/api"),
              external("Context", "@opentelemetry/api", true),
              external("Span", "@opentelemetry/api", true),
            ]
          : []),
      ],
      "ts-express/runtime",
      {
        apiVersion: apiVersioned,
        allVersions: apiVersioned && allVersions,
        partEncode: planned.some((p) => p.partEncode),
        textTypes: [...new Set(planned.flatMap((p) => p.textTypes))],
        contentTypes: planned.some((p) => p.contentTypes),
        exact,
        otel,
        xml: ir.xml !== undefined,
        shared: planned.some((p) => p.shared),
      },
    ),
    ...(sockets
      ? [
          file(
            WEBSOCKET,
            ir,
            [
              external("WebSocketServer", "ws"),
              external("WebSocket", "ws", true),
              external("STATUS_CODES", "node:http"),
              external("IncomingMessage", "node:http", true),
              external("Server", "node:http", true),
              external("Duplex", "node:stream", true),
              HTTP_ERROR,
              ...(exact ? [codecs("stringifyJson")] : []),
            ],
            "ts-express/websocket",
            { apiVersion: apiVersioned, allVersions: apiVersioned && allVersions, exact },
          ),
        ]
      : []),
    ...planned.map((p) => p.spec),
    ...(options.features.mocks
      ? mockFiles(ir, dialect, planned, file, options.features["swagger-ui"] && options["openapi-path"] !== undefined)
      : []),
    ...(options.features["swagger-ui"] ? [docsFile(ir, options, services[0], ctx)] : []),
    file(INDEX, ir, [], "ts-express/index", {
      exports: [
        RUNTIME,
        ...(sockets ? [WEBSOCKET] : []),
        ...(options.features["swagger-ui"] ? [DOCS] : []),
        ...planned.map((p) => names.serviceFile(p.service)),
      ].map((f) => relativeSpecifier(INDEX, f, ir.importExtension)),
    }),
  ];
}
