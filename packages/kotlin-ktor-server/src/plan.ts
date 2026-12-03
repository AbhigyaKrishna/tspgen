import { constantCase, declaresApiVersionParam, metaStrings, reportDiagnostic, type ApiVersionOption, type ExtensionRegistry, type FileSpec } from "@abhigyakrishna/tspgen-core";
import { NoTarget, type Program, type Type } from "@typespec/compiler";
import {
  camel,
  codecImports,
  kotlinString,
  organizeImports,
  SERIALIZED_CLASSES,
  serializedIn,
  serializerExpr,
  serializerImports,
  typeName,
  type KotlinIR,
  type KtService,
} from "@abhigyakrishna/tspgen-kotlin";
import { withContext, type ServerOperation } from "./context.js";
import { withRoute, type RoutedOperation, type TailcardParam } from "./paths.js";
import { bodySerializerImports, ktorServerHelpers, needsDslRoute, receivesJson, receivesXml, resourceSerializedClasses, respondsJson, xmlTypes } from "./helpers.js";
import type { KtorServerOptions } from "./options.js";
import { commonPrefix, routeTree, type RouteFunction } from "./routes.js";
import { MockBuilder, mockServerFile } from "./mocks.js";
import { withDispatch } from "./dispatch.js";
import { builtinStyles, resolveStyle, type RoutingStyle } from "./styles.js";
import { buildUnits, type ServerUnit } from "./units.js";
import { frameFunction, sseFunctions, sseImports, sseMode, ssePlan, withSseResume } from "./sse.js";
import { serverJsonLines, type ServerRuntime } from "./runtime.js";
import { multipartMode, PartClasses, planUpload, uploadLimit, type SupportNeed } from "./uploads.js";
import { withWebSocket } from "./websocket.js";

const TARGET_NAME = "@abhigyakrishna/tspgen-kotlin-ktor-server";

/** Ktor's default `formFieldLimit`. */
const DEFAULT_UPLOAD_LIMIT = 52428800;

const SUPPORT_IMPORTS = [
  "io.ktor.server.application.ApplicationCall",
  "io.ktor.server.plugins.MissingRequestParameterException",
  "io.ktor.server.plugins.ParameterConversionException",
  "kotlinx.serialization.json.Json",
  "kotlinx.serialization.json.JsonPrimitive",
  "kotlinx.serialization.json.decodeFromJsonElement",
  "kotlinx.serialization.json.encodeToJsonElement",
  "kotlinx.serialization.serializer",
];

/** `internal` helpers in ServerSupport.kt that routes in other packages must import. */
const SUPPORT_FUNCTIONS = [
  "convertParam",
  "cookieParam",
  "decodeParam",
  "encodeParam",
  "headerParam",
  "pathParam",
  "queryParam",
  "queryParams",
  "required",
];

const MODULE_IMPORTS = [
  "io.ktor.serialization.kotlinx.json.json",
  "io.ktor.server.application.Application",
  "io.ktor.server.application.install",
  "io.ktor.server.plugins.contentnegotiation.ContentNegotiation",
  "io.ktor.server.routing.Route",
  "io.ktor.server.routing.routing",
];

/** ServerSupport.kt imports of ServerError, serverErrorOf, respondProblem and problemDetail (always emitted). */
const ERROR_IMPORTS = [
  "io.ktor.http.ContentType",
  "io.ktor.http.HttpStatusCode",
  "io.ktor.server.plugins.BadRequestException",
  "io.ktor.server.plugins.ContentTransformationException",
  "io.ktor.server.plugins.PayloadTooLargeException",
  "io.ktor.server.request.contentType",
  "io.ktor.server.response.respondText",
  "kotlinx.serialization.ExperimentalSerializationApi",
  "kotlinx.serialization.MissingFieldException",
  "kotlinx.serialization.SerializationException",
  "kotlinx.serialization.json.buildJsonObject",
  "kotlinx.serialization.json.put",
];

/** ServerSupport.kt imports of `receiveJson` / `respondJson` (bodies read or written with an explicit serializer). */
const RECEIVE_JSON_IMPORTS = [
  "io.ktor.http.ContentType",
  "io.ktor.server.plugins.BadRequestException",
  "io.ktor.server.plugins.UnsupportedMediaTypeException",
  "io.ktor.server.request.contentType",
  "io.ktor.server.request.receiveText",
  "kotlinx.serialization.KSerializer",
];

const RESPOND_JSON_IMPORTS = [
  "io.ktor.http.ContentType",
  "io.ktor.http.HttpStatusCode",
  "io.ktor.server.response.respondText",
  "kotlinx.serialization.KSerializer",
];

/** Typed error bodies written with an explicit serializer: exception simple name → serializer expression. */
function errorSerializers(ops: ServerOperation[]): Map<string, { serializer: string; imports: string[] }> {
  const found = new Map<string, { serializer: string; imports: string[] }>();
  for (const op of ops) {
    for (const error of op.errors) {
      const serializer = error.body && !error.body.xml && error.exception.text !== "ApiException" ? serializerExpr(error.body) : undefined;
      if (serializer) found.set(error.exception.text, { serializer, imports: serializerImports(error.body!) });
    }
  }
  return found;
}

/** ServerSupport.kt helpers per upload need, their imports, and the functions routes elsewhere import. */
const UPLOAD_SUPPORT: Record<SupportNeed, { imports: (ir: KotlinIR) => string[]; functions: string[] }> = {
  limit: {
    imports: () => [
      "io.ktor.http.content.MultiPartData",
      "io.ktor.server.plugins.PayloadTooLargeException",
      "io.ktor.server.request.receiveMultipart",
      "java.util.concurrent.atomic.AtomicReference",
      "kotlinx.coroutines.CancellationException",
      "kotlinx.coroutines.coroutineScope",
      "kotlinx.coroutines.job",
      "kotlinx.io.IOException",
    ],
    functions: ["withMultipart"],
  },
  parts: {
    imports: () => [
      "io.ktor.http.content.PartData",
      "io.ktor.http.content.forEachPart",
      "io.ktor.server.plugins.BadRequestException",
      "io.ktor.server.request.receiveMultipart",
      "io.ktor.utils.io.toByteArray",
    ],
    functions: ["partText"],
  },
  json: {
    imports: () => [],
    functions: ["serverJson"],
  },
  buffered: { imports: () => [], functions: ["receiveParts", "validRequest"] },
  files: { imports: (ir) => [`${ir.modelsPackage}.HttpFile`], functions: [] },
  streaming: {
    imports: () => [
      "java.util.concurrent.atomic.AtomicBoolean",
      "kotlinx.coroutines.flow.Flow",
      "kotlinx.coroutines.flow.FlowCollector",
      "kotlinx.coroutines.flow.flow",
      "kotlinx.coroutines.flow.collect",
    ],
    functions: ["partsFlow", "validateParts"],
  },
  channel: { imports: () => ["io.ktor.utils.io.ByteReadChannel"], functions: ["partChannel", "partFileName"] },
  file: {
    imports: (ir) => [
      `${ir.modelsPackage}.HttpFile`,
      "io.ktor.http.ContentDisposition",
      "io.ktor.http.HttpHeaders",
      "io.ktor.server.plugins.PayloadTooLargeException",
      "io.ktor.server.plugins.UnsupportedMediaTypeException",
      "io.ktor.server.request.receiveChannel",
      "io.ktor.utils.io.readBuffer",
      "kotlinx.io.readByteArray",
    ],
    functions: ["receiveFile", "receiveFileOrNull"],
  },
};

const SUPPORT_NEEDS: readonly SupportNeed[] = ["limit", "parts", "json", "buffered", "files", "streaming", "channel", "file"];

function withSse(program: Program, op: ServerOperation, options: KtorServerOptions, supportPkg: string, flowClash: boolean): ServerOperation {
  if (!op.responses.some((response) => !response.isError && response.stream && (!response.stream.protocol || response.stream.protocol === "sse"))) return op;
  const sse: ServerOperation = { ...op, sse: sseMode(program, op, options.sse ?? "text-writer") };
  return options.features["sse-resume"] ? withSseResume(sse, supportPkg, flowClash) : sse;
}

function withUpload(
  program: Program,
  op: ServerOperation,
  options: KtorServerOptions,
  classes: PartClasses,
  flowClash: boolean,
): ServerOperation {
  if (!op.body || op.body.kind === "single") return op;
  const mode = multipartMode(program, op, options.multipart ?? "buffered");
  const limit = uploadLimit(program, op, options["max-upload-size"] ?? DEFAULT_UPLOAD_LIMIT);
  const upload = planUpload(op, mode, limit, classes, flowClash);
  return upload ? { ...op, upload } : op;
}

/** Types the service (`fields`) or routes file refers to; upload routes get theirs from `upload.routeImports`. */
function typeImports(ops: ServerOperation[], file: "service" | "routes" = "service"): string[] {
  return ops.flatMap((op) => [
    // Routes decode each param inline (`paramExpr`/`convert`): a value-class/typealias scalar's decode expression
    // names its underlying type directly (`Seen(Instant.parse(it))`), which needs that import too.
    ...op.params.flatMap((p) => (file === "routes" ? codecImports(p.type) : p.type.imports)),
    ...(op.upload
      ? file === "service"
        ? op.upload.fields.flatMap((f) => f.type.imports)
        : []
      : (op.body?.type.imports ?? [])),
    // Routes hand a stream to ServerSupport's writer without naming its types.
    ...(file === "routes" && op.sse && op.result.kind === "single" ? [] : op.result.type.imports),
    ...(file === "routes" ? op.responses.flatMap((r) => (r.isError ? [] : r.headers.flatMap((h) => (h.type.encodedParam ? codecImports(h.type) : [])))) : []),
    ...op.context.flatMap((c) => c.type.imports),
  ]);
}

/** The `@meta("kotlin:ktor-server", …)` keys this target reads, for plugins that write or read them. */
export interface KtorServerMeta {
  /** Generate a native WebSocket route and pass its scoped session to the service. */
  webSocket?: boolean;
  annotations?: string[];
  /** Auth provider names: renders `authenticate(...)` as the outermost wrapper. */
  authenticate?: string[];
  /** Wrapper calls around the route, outermost first (dsl routing only). */
  wrap?: string[];
  /** Extra imports for the routes file. */
  imports?: string[];
  /** Route-set function the operation is mounted in (dsl routing only). */
  routeSet?: string;
  /** Service parameters supplied by a route-handler expression; `replaces` drops those request parameters. */
  context?: { name: string; type: string; expr: string; replaces?: string[] }[];
}

export interface ServerOpExtras {
  combination?: AuthCombination;
  annotations: string[];
  /**
   * Provider names of the route's `authenticate(...)` wrapper, empty without one: the `authenticate` meta key,
   * else the scheme ids of the wrapper generated from `@useAuth`. A routing style or routes template rendering
   * `authenticate(<names as strings>)` from this keeps protecting routes, but only `auth` (or `authProviders`,
   * `authStrategy` and `authOptional`) says everything the wrapper needs.
   */
  authenticate: string[];
  /** Kotlin expressions naming those providers: string literals, or the `auth-providers` expressions. */
  authProviders: string[];
  /** `AuthenticationStrategy` member the wrapper passes as `strategy` (import `io.ktor.server.auth.AuthenticationStrategy`). */
  authStrategy?: "Required";
  /** The wrapper passes `optional = true`. */
  authOptional?: boolean;
  /** The route's `authenticate(...)` wrapper call (at most one), rendered from the fields above. */
  auth: string[];
  /** Full wrapper chain, outermost first: `auth`, then `wrap`. */
  wrap: string[];
  /** Extra imports for the routes file (`imports` key). */
  imports: string[];
  routeSet?: string;
}

/** A route's `authenticate(...)` wrapper: provider names and expressions (parallel), and its arguments. */
interface AuthWrapper {
  names: string[];
  providers: string[];
  strategy?: "Required";
  optional?: boolean;
  combination?: AuthCombination;
}

interface AuthCombination {
  name: string;
  alternatives: string[][];
}

function renderAuth(wrapper: AuthWrapper): string {
  const args = [
    ...wrapper.providers,
    ...(wrapper.strategy ? [`strategy = AuthenticationStrategy.${wrapper.strategy}`] : []),
    ...(wrapper.optional ? ["optional = true"] : []),
  ];
  return `authenticate(${args.join(", ")})`;
}

function serverExtras(program: Program, units: ServerUnit[], options: KtorServerOptions): Record<string, ServerOpExtras> {
  const extras: Record<string, ServerOpExtras> = {};
  for (const unit of units) {
    for (const op of unit.operations) {
      const meta = op.meta["kotlin:ktor-server"] ?? {};
      const names = metaStrings(program, meta, "authenticate", op.id);
      const [routeSet] = metaStrings(program, meta, "routeSet", op.id);
      const wrapper: AuthWrapper | undefined =
        names.length > 0 ? { names, providers: names.map((n) => kotlinString(n)) } : generatedAuth(op, options);
      const auth = wrapper ? [renderAuth(wrapper)] : [];
      extras[op.id] = {
        annotations: metaStrings(program, meta, "annotations", op.id),
        authenticate: wrapper?.names ?? [],
        authProviders: wrapper?.providers ?? [],
        ...(wrapper?.strategy ? { authStrategy: wrapper.strategy } : {}),
        ...(wrapper?.optional ? { authOptional: true } : {}),
        ...(wrapper?.combination ? { combination: wrapper.combination } : {}),
        auth,
        // A wrapper declared both on the namespace and on the operation renders once.
        wrap: [...new Set([...auth, ...metaStrings(program, meta, "wrap", op.id)])],
        imports: metaStrings(program, meta, "imports", op.id),
        ...(routeSet ? { routeSet } : {}),
      };
    }
  }
  return extras;
}

/** Native wrappers handle simple requirements; compound alternatives use isolated provider evaluation. */
function generatedAuth(op: ServerOperation, options: KtorServerOptions): AuthWrapper | undefined {
  if (!options.features.auth || !op.auth) return undefined;
  const alternatives = op.auth.options.map((option) => [...new Set(option)]);
  const required = alternatives.filter((option) => option.length > 0);
  if (required.length === 0) return undefined;
  const of = (ids: string[]) => ({
    names: ids,
    providers: ids.map((id) => options["auth-providers"]?.[id] ?? kotlinString(id)),
  });
  if (alternatives.length > 1 && required.some((alternative) => alternative.length > 1)) {
    const name = `tspgen:${op.id}`;
    return {
      names: [name], providers: [kotlinString(name)],
      ...(required.length < alternatives.length ? { optional: true } : {}),
      combination: {
        name,
        alternatives: alternatives.map((alternative) => alternative.map((id) => options["auth-providers"]?.[id] ?? kotlinString(id))),
      },
    };
  }
  if (required.length < alternatives.length) return { ...of([...new Set(required.flat())]), optional: true };
  if (required.length === 1 && required[0].length > 1) return { ...of(required[0]), strategy: "Required" };
  return of(required.flat());
}

/**
 * Templates rendering `authenticate(...)` wrappers per built-in style. A routing style from a plugin, or one of these
 * templates overridden, may render only `ServerOpExtras.authenticate` (provider names, as before generated auth),
 * which drops a wrapper's `strategy`/`optional` and `auth-providers` expressions: warn for routes needing them.
 */
const WRAPPER_TEMPLATES: Record<string, string[]> = {
  dsl: ["ktor-server/routes/dsl", "ktor-server/routes/dsl-nodes"],
  resources: ["ktor-server/routes/resources"],
};

function checkAuthRendering(
  program: Program,
  options: KtorServerOptions,
  style: RoutingStyle,
  units: ServerUnit[],
  extras: Record<string, ServerOpExtras>,
  overridden: (template: string) => boolean,
): void {
  const name = options["routing-style"];
  const where =
    builtinStyles[name] !== style
      ? `routing style '${name}'`
      : WRAPPER_TEMPLATES[name]?.filter(overridden).map((t) => `overridden template '${t}'`)[0];
  if (!where) return;
  for (const op of units.flatMap((u) => u.operations)) {
    const e = extras[op.id];
    const mapped = e.authProviders.some((p, i) => p !== kotlinString(e.authenticate[i]));
    if (!e.authStrategy && !e.authOptional && !mapped) continue;
    reportDiagnostic(program, {
      code: "auth-wrapper-not-rendered",
      format: { operation: op.id, wrapper: e.auth[0], where },
      target: operationTarget(program, op.id),
    });
  }
}

/** The TypeSpec operation an operation id names, for diagnostics; `NoTarget` when it does not resolve. */
function operationTarget(program: Program, id: string): Type | typeof NoTarget {
  const [type] = program.resolveTypeReference(id);
  return type?.kind === "Operation" ? type : NoTarget;
}

/**
 * `auth-providers` expressions must not be blank (an error: `authenticate(, …)` would not compile); a key naming
 * no auth scheme of any service is likely a typo or a scheme renamed by deduplication (`ApiKeyAuth_`): warn.
 */
function checkAuthProviders(program: Program, ir: KotlinIR, options: KtorServerOptions): boolean {
  const providers = options["auth-providers"] ?? {};
  const blank = Object.keys(providers).filter((key) => providers[key].trim() === "");
  if (blank.length > 0) {
    reportDiagnostic(program, {
      code: "invalid-target-options",
      format: {
        name: TARGET_NAME,
        errors: blank.map((key) => `auth-providers.${key} must be a Kotlin expression, not blank`).join("; "),
      },
      target: NoTarget,
    });
    return false;
  }
  const ids = [...new Set(ir.services.flatMap((s) => s.auth.filter((a) => a.type !== "noAuth").map((a) => a.id)))];
  for (const key of Object.keys(providers)) {
    if (ids.includes(key)) continue;
    reportDiagnostic(program, {
      code: "unknown-auth-provider",
      format: { key, ids: ids.length > 0 ? ids.join(", ") : "none" },
      target: NoTarget,
    });
  }
  return true;
}

/** `wrap`, `routeSet` and `nest-routes` are dsl-only; other styles must not silently drop guards. */
function checkDslOnly(options: KtorServerOptions, units: ServerUnit[], extras: Record<string, ServerOpExtras>): void {
  if (options["routing-style"] === "dsl") return;
  const used =
    options.features["nest-routes"] ||
    units.some((u) =>
      u.operations.some((op) => {
        const e = extras[op.id];
        return e.routeSet !== undefined || e.wrap.length > e.auth.length;
      }),
    );
  if (used) {
    throw new Error(`'wrap', 'routeSet' and 'nest-routes' need routing-style "dsl" (got "${options["routing-style"]}")`);
  }
}

function routeFunctions(
  unit: ServerUnit,
  options: KtorServerOptions,
  extras: Record<string, ServerOpExtras>,
): RouteFunction[] {
  // Keyed by the rendered name, so e.g. "unmanaged" and "Unmanaged" share one function.
  const sets = new Map<string, ServerOperation[]>();
  for (const op of unit.operations) {
    const set = extras[op.id].routeSet;
    const name = set === undefined ? "" : typeName(set);
    if (set !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error(`routeSet '${set}' of '${op.id}' yields no valid function name`);
    }
    sets.set(name, [...(sets.get(name) ?? []), op]);
  }
  if (sets.size === 0) return [{ name: unit.routesFn, nodes: [] }];
  return [...sets].map(([set, ops]) => {
    const prefix = options.features["nest-routes"] ? commonPrefix(ops.map((op) => op.path)) : "";
    const fnCombinations = [...new Set(ops.flatMap((op) => extras[op.id].combination ? [extras[op.id].combination!.name] : []))];
    return {
      name: set ? `${camel(unit.name)}${set}Routes` : unit.routesFn,
      ...(prefix ? { prefix } : {}),
      combinations: fnCombinations,
      nodes: routeTree(ops.flatMap((op) => ((op as RoutedOperation).routePaths ?? [op.path]).map((path) => ({ op, path: path.slice(prefix.length), chain: extras[op.id].wrap })))),
    };
  });
}

export function planServerFiles(
  ir: KotlinIR,
  options: KtorServerOptions,
  registry: ExtensionRegistry,
  program: Program,
  /** Whether a logical template is rendered by a file other than this target's own (template-dir, plugin). */
  overridden: (template: string) => boolean = () => false,
  /** Resolved runtime features and options (see runtime.ts). */
  runtime: ServerRuntime,
  preciseNumbers = true,
): FileSpec[] {
  if (ir.services.length === 0) return [];
  if (!checkAuthProviders(program, ir, options)) return [];
  const style = resolveStyle(options["routing-style"], registry);
  const supportPkg = options.package ?? `${ir.basePackage}.server`;
  const dirOf = (pkg: string) => `server/${pkg.replaceAll(".", "/")}`;
  const files: FileSpec[] = [];
  const combinations: AuthCombination[] = [];
  const combinationImports: string[] = [];
  const partClasses = new PartClasses(supportPkg);
  // A generated type named Flow: kotlinx's Flow is written qualified in the streaming upload path.
  const flowClash = ir.declarations.some((d) => d.name === "Flow");
  const apiVersions = new Map(ir.services.map((service) => [service.id, apiVersionPlan(ir, options, service)]));
  const serviceUnits = ir.services.map((service) => withDispatch(program,
    buildUnits(service, options.grouping, options["service-suffix"]).map((unit) => ({
      ...unit,
      ...apiVersionUnit(apiVersions.get(service.id), unit, options),
      operations: unit.operations.map((op) =>
        withSse(
          program,
          withUpload(program, withWebSocket(withContext(program, withRoute(program, op, options["routing-style"] === "resources" ? "resources" : "dsl"), op.meta["kotlin:ktor-server"] ?? {})), options, partClasses, flowClash),
          options,
          supportPkg,
          flowClash,
        ),
      ),
    })),
  ));
  const used = new Set(serviceUnits.flat().flatMap((u) => u.operations.flatMap((op) => op.upload?.support ?? [])));
  const needs = SUPPORT_NEEDS.filter((n) => used.has(n));
  const allOps = serviceUnits.flat().flatMap((u) => u.operations);
  const webSocketValidation = serviceUnits.flat().some((unit) =>
    unit.operations.some((operation) => operation.webSocket && (operation.params.length > 0 || Boolean(unit.apiVersion && !unit.apiVersion.skip.includes(operation.id)))),
  );
  const fileResponses = allOps.some((operation) => operation.responses.some((response) => response.body?.file));
  const multipartResponses = allOps.some((operation) => operation.responses.some((response) => response.body?.multipart));
  const jsonLines = allOps.some((operation) => operation.body?.jsonLines || operation.responses.some((response) => response.stream?.protocol === "jsonl"));
  const rawStreams = allOps.some((operation) => operation.body?.rawStream || operation.responses.some((response) => response.stream?.protocol === "bytes" || response.stream?.protocol === "text"));
  const requestChecks = allOps.some((operation) => operation.params.some((parameter) => parameter.checks?.length) || !operation.upload && operation.body?.checks?.length);
  const pathMaps = allOps.some((op) => op.params.some((p) => (p as TailcardParam).expansion && p.type.value));
  const receiveXml = allOps.some(receivesXml);
  const respondXml = allOps.some((op) => xmlTypes(op).some((t) => t !== op.body?.type));
  const xml = receiveXml || respondXml;
  const dispatch = { accept: allOps.some((op) => op.dispatch?.accept), contentType: allOps.some((op) => op.dispatch?.contentType) };
  const sse = ssePlan(allOps);
  // Bodies whose JSON form needs an explicit serializer (`@encode(string)` values): ServerSupport's JSON helpers.
  const receiveJson = allOps.some(receivesJson);
  const respondJson = allOps.some(respondsJson) || errorSerializers(allOps).size > 0;
  const supportFunctions = [
    ...SUPPORT_FUNCTIONS,
    ...(webSocketValidation ? ["WebSocketHandshakeValidation"] : []),
    ...(fileResponses ? ["respondFile"] : []),
    ...(multipartResponses ? ["respondMultipart", "MultipartValue", "serverJson"] : []),
    ...(jsonLines ? ["receiveJsonLines", "respondJsonLines"] : []),
    ...(rawStreams ? ["receiveRawBytes", "receiveRawText", "respondRawBytes", "respondRawText"] : []),
    ...(requestChecks ? ["validRequest"] : []),
    ...(pathMaps ? ["decodePathMap"] : []),
    ...(receiveXml ? ["receiveXml", "receiveXmlOrNull"] : []),
    ...(respondXml ? ["respondXml"] : []),
    ...(dispatch.accept ? ["produces"] : []),
    ...(dispatch.contentType ? ["consumes"] : []),
    ...(receiveJson ? ["receiveJson"] : []),
    ...(respondJson ? ["respondJson"] : []),
    ...needs.flatMap((n) => UPLOAD_SUPPORT[n].functions),
    ...(sse ? sseFunctions(sse) : []),
  ].sort();
  files.push({
    path: `${dirOf(supportPkg)}/ServerSupport.kt`,
    template: "kotlin/file",
    data: {
      package: supportPkg,
      imports: organizeImports(
        [
          ...SUPPORT_IMPORTS,
          ...(rawStreams ? [
            "io.ktor.utils.io.readAvailable", "io.ktor.utils.io.writeFully",
            "io.ktor.server.request.receiveChannel", "io.ktor.server.response.respondBytesWriter", "kotlinx.coroutines.flow.collect",
          ] : []),
          ...(multipartResponses ? ["io.ktor.server.response.respondBytesWriter", "io.ktor.utils.io.writeStringUtf8", "io.ktor.utils.io.writeFully"] : []),
          ...(jsonLines ? [
            ...(!flowClash ? ["kotlinx.coroutines.flow.Flow"] : []), "kotlinx.coroutines.flow.flow", "kotlinx.coroutines.flow.collect", "kotlinx.serialization.KSerializer",
            "io.ktor.utils.io.ByteReadChannel", "io.ktor.utils.io.readLineTo", "io.ktor.utils.io.writeStringUtf8", "io.ktor.server.request.receiveChannel",
            "io.ktor.server.plugins.UnsupportedMediaTypeException", "io.ktor.server.response.respondBytesWriter",
          ] : []),
          ...(fileResponses ? [
            `${ir.modelsPackage}.HttpFile`, "io.ktor.http.ContentDisposition", "io.ktor.http.HttpHeaders",
            "io.ktor.server.response.respondBytes", "io.ktor.server.response.header",
          ] : []),
          ...needs.flatMap((n) => UPLOAD_SUPPORT[n].imports(ir)).filter((i) => !flowClash || i !== "kotlinx.coroutines.flow.Flow"),
          ...(sse ? sseImports(sse, ir, runtime.sseHeaders.length > 0) : []),
          // One Json for bodies (the module's or the application's content negotiation), JSON parts and JSON events.
          "io.ktor.serialization.kotlinx.json.DefaultJson",
          ...(ir.serializersModule ? [ir.serializersModule] : []),
          ...ERROR_IMPORTS,
          ...(ir.modelCheckException ? [ir.modelCheckException] : []),
          `${ir.apiPackage}.ApiException`,
          ...(xml ? ["io.ktor.http.ContentType", "io.ktor.http.HttpStatusCode", "kotlinx.serialization.KSerializer", "XmlBody"].map((name) => (name === "XmlBody" ? `${ir.xml!.package}.XmlBody` : name)) : []),
          ...(receiveXml ? [
            "io.ktor.http.charset", "io.ktor.server.plugins.BadRequestException", "io.ktor.server.plugins.UnsupportedMediaTypeException",
            "io.ktor.server.request.contentType", "io.ktor.server.request.receive", `${ir.xml!.package}.decodeXml`, `${ir.xml!.package}.isXmlMediaType`,
          ] : []),
          ...(respondXml ? ["io.ktor.server.response.respondText", `${ir.xml!.package}.encodeXml`] : []),
          ...(dispatch.accept || dispatch.contentType ? [
            "io.ktor.http.ContentType", "io.ktor.http.HttpHeaders", "io.ktor.http.HttpStatusCode", "io.ktor.server.routing.Route",
            "io.ktor.server.routing.RouteSelector", "io.ktor.server.routing.RouteSelectorEvaluation", "io.ktor.server.routing.RoutingResolveContext",
          ] : []),
          ...(dispatch.accept ? ["io.ktor.http.parseHeaderValue"] : []),
          ...(receiveJson ? RECEIVE_JSON_IMPORTS : []),
          ...(respondJson ? RESPOND_JSON_IMPORTS : []),
        ],
        supportPkg,
      ),
      pathMaps,
      body: "ktor-server/support",
      webSocketValidation,
      uploads: { ...Object.fromEntries(needs.map((n) => [n, true])), tuples: allOps.some((operation) => operation.body?.tupleMultipart) },
      flowType: flowClash ? "kotlinx.coroutines.flow.Flow" : "Flow",
      receiveJson,
      receiveXml,
      respondXml,
      dispatch,
      fileResponses,
      multipartResponses,
      jsonLines,
      jsonLinesLimit: Math.min(options["max-upload-size"] ?? DEFAULT_UPLOAD_LIMIT, 2147483647),
      rawStreams,
      requestChecks,
      respondJson,
      ...(ir.serializersModule ? { serializersModule: simpleName(ir.serializersModule) } : {}),
      serverJson: serverJsonLines(ir, runtime).join("\n"),
      serverJsonOptIn: !runtime.explicitNulls,
      // What the models' generated checks throw: a failed one is FailedCheck.
      ...(ir.modelCheckException ? { modelCheck: ir.modelCheckException.slice(ir.modelCheckException.lastIndexOf(".") + 1) } : {}),
      ...(sse
        ? {
            sse: {
              ...sse,
              headers: runtime.sseHeaders,
              frames: [
                ...sse.events.map((d) => frameFunction(d).join("\n")),
                ...(sse.sseMessage ? ["internal fun SseMessage.sseFrame(): TspgenSseFrame = TspgenSseFrame(event, data, id, retry = retry)"] : []),
              ],
            },
          }
        : {}),
    },
  });
  for (const part of partClasses.all()) {
    files.push({
      path: `${dirOf(supportPkg)}/${part.name}.kt`,
      template: "kotlin/file",
      data: {
        package: supportPkg,
        imports: organizeImports(part.imports, supportPkg),
        body: "ktor-server/part-class",
        partName: part.name,
        doc: part.doc.join("\n"),
        classBody: part.body.join("\n"),
      },
    });
  }
  const mocks = options.features.mocks && runtime.module ? new MockBuilder(program, ir, preciseNumbers, supportPkg) : undefined;
  for (const [index, service] of ir.services.entries()) {
    const units = serviceUnits[index];
    const extras = serverExtras(program, units, options);
    for (const extra of Object.values(extras)) {
      if (!extra.combination) continue;
      combinations.push(extra.combination);
      combinationImports.push(...extra.imports);
    }
    const apiVersion = apiVersions.get(service.id);
    if (apiVersion) files.push(apiVersionFile(service, apiVersion, supportPkg, dirOf(supportPkg), ir.versionSegment));
    checkDslOnly(options, units, extras);
    checkAuthRendering(program, options, style, units, extras, overridden);
    const functions = new Map(units.map((unit) => [unit, routeFunctions(unit, options, extras)]));
    for (const unit of units) {
      const pkg = unit.package ?? supportPkg;
      const support = [
        ...(pkg === supportPkg ? [] : supportFunctions.map((f) => `${supportPkg}.${f}`)),
        ...(pkg !== supportPkg && apiVersion ? [`${supportPkg}.${apiVersion.fn}`] : []),
      ];
      files.push(
        serviceFile(unit, pkg, dirOf(pkg), options, extras),
        routesFile(ir, unit, pkg, dirOf(pkg), options, style, extras, support, functions.get(unit)!),
      );
    }
    if (runtime.module) files.push(moduleFile(ir, service, units, functions, supportPkg, dirOf(supportPkg), style, runtime, apiVersion, options.features["swagger-ui"]));
    if (options.features["swagger-ui"]) {
      files.push({
        path: `${dirOf(supportPkg)}/${service.name}Docs.kt`,
        template: "kotlin/file",
        data: {
          package: supportPkg,
          imports: organizeImports([
            "io.ktor.http.ContentType", "io.ktor.http.HttpStatusCode", "io.ktor.server.request.path", "io.ktor.util.escapeHTML",
            ...["respond", "respondBytes", "respondRedirect", "respondText"].map((name) => `io.ktor.server.response.${name}`),
            "io.ktor.server.routing.Route", "io.ktor.server.routing.get", "java.io.File", "java.io.IOException", "kotlinx.coroutines.Dispatchers", "kotlinx.coroutines.withContext",
          ], supportPkg),
          body: "ktor-server/docs",
          service,
          docsFn: `${camel(service.name)}Docs`,
          openApi: options["openapi-path"],
          docsPath: options["docs-path"] ?? "/docs",
          openApiRoute: options["openapi-route"] ?? "/openapi",
        },
      });
    }
    if (mocks && units.length > 0) {
      for (const unit of units) {
        const pkg = unit.package ?? supportPkg;
        files.push(mocks.service(unit, pkg, dirOf(pkg), options, typeImports(unit.operations), (id) => unit.operations.find((op) => op.id === id)?.annotations ?? []));
      }
      const all = Object.values(extras);
      const providers = [...new Set(all.flatMap((e) => (e.combination ? e.combination.alternatives.flat() : e.authProviders)))];
      files.push(mockServerFile(service, units, supportPkg, dirOf(supportPkg), providers, all.flatMap((e) => e.imports)));
    }
    if (runtime.errors) files.push(errorsFile(ir, service, units, supportPkg, dirOf(supportPkg), runtime));
  }
  if (combinations.length) files.push({
    path: `${dirOf(supportPkg)}/AuthenticationSupport.kt`, template: "kotlin/file",
    data: {
      package: supportPkg, body: "ktor-server/auth-combinations", functionName: "installAuthCombinations", combinations,
      imports: organizeImports([
        ...combinationImports,
        ...["AuthenticationConfig", "AuthenticationProvider", "AuthenticationContext", "AuthenticationFailedCause", "UnauthorizedResponse", "allProviders"].map((name) => `io.ktor.server.auth.${name}`),
        "io.ktor.server.response.respond",
      ], supportPkg),
    },
  });
  return files;
}

function serviceFile(
  unit: ServerUnit,
  pkg: string,
  dir: string,
  options: KtorServerOptions,
  extras: Record<string, ServerOpExtras>,
): FileSpec {
  const imports = [
    ...typeImports(unit.operations),
    ...(options.features["call-access"] ? ["io.ktor.server.application.ApplicationCall"] : []),
  ];
  return {
    path: `${dir}/${unit.serviceName}.kt`,
    template: "kotlin/file",
    data: {
      package: pkg,
      imports: organizeImports(imports, pkg),
      body: "ktor-server/service",
      unit,
      options,
      extras,
    },
  };
}

/** `api-version` of a versioned service: what the generated check compares and answers. */
interface ServerApiVersion extends ApiVersionOption {
  value: string;
  fn: string;
  key: string;
  constant: string;
  missing: string;
  mismatch: string;
}

function apiVersionPlan(ir: KotlinIR, options: KtorServerOptions, service: KtService): ServerApiVersion | undefined {
  const option = options["api-version"];
  const version = ir.api.services.find((s) => s.id === service.id)?.version;
  if (!option || !version) return undefined;
  const label = `${option.name} ${option.in === "header" ? "header" : "query parameter"}`;
  return {
    ...option,
    value: version.value,
    fn: `require${service.name}ApiVersion`,
    key: `${service.name}ApiVersionValidation`,
    constant: `${constantCase(service.name)}_SERVED_API_VERSION`,
    missing: `Missing ${label}: expected "${version.value}"`,
    mismatch: `Unsupported ${label}: expected "${version.value}"`,
  };
}

function apiVersionUnit(version: ServerApiVersion | undefined, unit: ServerUnit, options: KtorServerOptions): Pick<ServerUnit, "apiVersion"> {
  if (!version) return {};
  const option = options["api-version"]!;
  return { apiVersion: { fn: version.fn, skip: unit.operations.filter((op) => declaresApiVersionParam(op.params, option)).map((op) => op.id) } };
}

/** `<Service>ApiVersion.kt`: the validation attribute, the served version and the per-call check. */
function apiVersionFile(service: KtService, version: ServerApiVersion, pkg: string, dir: string, versionSegment?: string): FileSpec {
  return {
    path: `${dir}/${service.name}ApiVersion.kt`,
    template: "kotlin/file",
    data: {
      package: pkg,
      imports: organizeImports(
        ["io.ktor.server.application.ApplicationCall", "io.ktor.server.application.application", "io.ktor.server.plugins.BadRequestException", "io.ktor.util.AttributeKey"],
        pkg,
      ),
      body: "ktor-server/api-version",
      service: service.name,
      version,
      ...(versionSegment ? { versionSegment } : {}),
    },
  };
}

function simpleName(fqn: string): string {
  return fqn.slice(fqn.lastIndexOf(".") + 1);
}

function routesFile(
  ir: KotlinIR,
  unit: ServerUnit,
  pkg: string,
  dir: string,
  options: KtorServerOptions,
  style: RoutingStyle,
  extras: Record<string, ServerOpExtras>,
  support: string[],
  functions: RouteFunction[],
): FileSpec {
  // `routing-style: resources` classes carry no per-property serializer annotation: BigDecimal/java.time path and
  // query params need the models' generated serializers registered file-wide.
  const resourceSerialized =
    style.template === "ktor-server/routes/resources"
      ? [...new Set(unit.operations.filter((op) => !needsDslRoute(op)).flatMap(resourceSerializedClasses))]
      : [];
  const serializers = resourceSerialized.map((fqn) => `${ir.modelsPackage}.${simpleName(fqn)}Serializer`);
  const unitCombinations = [...new Set(unit.operations.flatMap((operation) => extras[operation.id].combination ? [extras[operation.id].combination!.name] : []))];
  const imports = [
    ...typeImports(unit.operations, "routes"),
    ...(unit.operations.some((operation) => operation.responses.some((response) => response.body?.multipart)) ? [
      "kotlinx.serialization.builtins.serializer", "kotlinx.serialization.builtins.nullable",
      "kotlinx.serialization.builtins.ListSerializer", "kotlinx.serialization.builtins.MapSerializer",
      ...ir.serializers.map((fqn) => `${ir.modelsPackage}.${simpleName(fqn)}Serializer`),
    ] : []),
    ...(ir.modelCheckException && unit.operations.some((operation) => operation.params.some((parameter) => parameter.checks?.length) || !operation.upload && operation.body?.checks?.length) ? [ir.modelCheckException] : []),
    ...(unit.operations.some((operation) => operation.body?.jsonLines || operation.responses.some(response => response.stream?.protocol === "jsonl")) ? [
      "kotlinx.serialization.builtins.serializer", "kotlinx.serialization.builtins.nullable",
      "kotlinx.serialization.builtins.ListSerializer", "kotlinx.serialization.builtins.MapSerializer",
      ...ir.serializers.map((fqn) => `${ir.modelsPackage}.${fqn.slice(fqn.lastIndexOf(".") + 1)}Serializer`),
      ...unit.operations.flatMap((operation) => [operation.body?.jsonLines, ...operation.responses.flatMap(response => response.stream?.protocol === "jsonl" ? [response.stream.type] : [])].flatMap((type) => type ? serializerImports(type) : [])),
    ] : []),
    ...unit.operations.flatMap(bodySerializerImports),
    ...style.imports(unit, options),
    ...(unit.operations.some((operation) => operation.webSocket && (operation.params.length > 0 || Boolean(unit.apiVersion && !unit.apiVersion.skip.includes(operation.id)))) ? ["io.ktor.server.routing.route", "io.ktor.server.application.install"] : []),
    ...support,
    ...unit.operations.flatMap((op) => extras[op.id].imports),
    ...(unit.operations.some((op) => extras[op.id].auth.length > 0) ? ["io.ktor.server.auth.authenticate"] : []),
    ...(unit.operations.some((op) => extras[op.id].authStrategy) ? ["io.ktor.server.auth.AuthenticationStrategy"] : []),
    ...(functions.some((f) => f.prefix) ? ["io.ktor.server.routing.route"] : []),
    ...(unitCombinations.length > 0 ? [
      "io.ktor.server.routing.application", "io.ktor.server.application.plugin", "io.ktor.server.auth.Authentication",
      `${options.package ?? `${ir.basePackage}.server`}.installAuthCombinations`,
    ] : []),
    ...(serializers.length > 0 ? ["kotlinx.serialization.UseSerializers", ...serializers] : []),
  ];
  return {
    path: `${dir}/${unit.name}Routes.kt`,
    template: "kotlin/file",
    data: {
      package: pkg,
      imports: organizeImports(imports, pkg),
      body: style.template,
      unit,
      options,
      extras,
      routeFunctions: functions,
      authCombinations: unitCombinations,
      ...(serializers.length > 0
        ? { fileAnnotations: [`UseSerializers(${serializers.map((s) => `${simpleName(s)}::class`).join(", ")})`] }
        : {}),
    },
  };
}

function moduleFile(
  ir: KotlinIR,
  service: KtService,
  units: ServerUnit[],
  functions: Map<ServerUnit, RouteFunction[]>,
  pkg: string,
  dir: string,
  style: RoutingStyle,
  runtime: ServerRuntime,
  apiVersion?: ServerApiVersion,
  docs = false,
): FileSpec {
  // The SSE plugin when an operation streams through it.
  const sse = units.some((u) => u.operations.some((op) => op.sse === "plugin")) ? ["io.ktor.server.sse.SSE"] : [];
  const webSockets = units.some((unit) => unit.operations.some((operation) => operation.webSocket));
  const installs = [...(style.plugins ?? []), ...sse, ...(webSockets ? ["io.ktor.server.websocket.WebSockets"] : [])];
  const unitImports = units
    .filter((u) => u.package && u.package !== pkg)
    .flatMap((u) => [`${u.package}.${u.serviceName}`, ...functions.get(u)!.map((f) => `${u.package}.${f.name}`)]);
  const imports = [
    ...MODULE_IMPORTS,
    ...(webSockets ? ["io.ktor.serialization.kotlinx.KotlinxWebsocketSerializationConverter"] : []),
    ...(runtime.statusPages ? ["io.ktor.server.plugins.statuspages.StatusPages"] : []),
    ...(runtime.openTelemetry ? [
      "io.opentelemetry.api.GlobalOpenTelemetry", "io.opentelemetry.api.OpenTelemetry",
      "io.opentelemetry.instrumentation.ktor.v3_0.KtorServerTelemetry",
    ] : []),
    ...installs,
    ...unitImports,
  ];
  const base = camel(service.name);
  return {
    path: `${dir}/${service.name}Module.kt`,
    template: "kotlin/file",
    data: {
      package: pkg,
      imports: organizeImports(imports, pkg),
      body: "ktor-server/module",
      service,
      units,
      /** Route function names per unit, in unit order. */
      mounts: units.map((u) => functions.get(u)!.map((f) => f.name)),
      installs,
      docsFn: docs ? `${base}Docs` : undefined,
      statusPages: runtime.statusPages,
      openTelemetry: runtime.openTelemetry,
      apiVersion,
      moduleFn: `${base}Module`,
      apiRoutesFn: `${base}ApiRoutes`,
      errorsFn: `${base}Errors`,
    },
  };
}

/** `<Service>Errors.kt`: `StatusPagesConfig.<svc>Errors(responder)`, emitted unless `features.errors: false`. */
function errorsFile(ir: KotlinIR, service: KtService, units: ServerUnit[], pkg: string, dir: string, runtime: ServerRuntime): FileSpec {
  const exceptions = new Map<string, string>();
  for (const unit of units) {
    for (const op of unit.operations) {
      for (const error of op.errors) {
        if (error.exception.text !== "ApiException") exceptions.set(error.exception.imports[0], error.exception.text);
      }
    }
  }
  const problem = runtime.errorBody === "problem";
  const serializers = errorSerializers(units.flatMap((u) => u.operations));
  const encodedErrors = units.flatMap((unit) => unit.operations.flatMap((operation) => operation.errors))
    .filter((error) => error.body?.file || error.body?.multipart || error.body?.xml);
  const responses = Object.fromEntries(encodedErrors.map((error) => [error.exception.text,
    ktorServerHelpers.respond("HttpStatusCode.fromValue(cause.status)", error.body!, "cause.error")]));
  const plainErrors = [...exceptions.values()].filter((name) => !serializers.has(name) && !responses[name]);
  const imports = [
    `${ir.apiPackage}.ApiException`,
    ...[...serializers.values()].flatMap((s) => s.imports),
    ...encodedErrors.flatMap((error) => [...(error.body?.xml?.imports ?? []), ...(error.body?.xml ? serializerImports(error.body) : [])]),
    ...encodedErrors.flatMap((error) => error.body?.multipart?.parts.flatMap((part) => [...codecImports(part.type), ...serializerImports(part.type)]) ?? []),
    ...(encodedErrors.some((error) => error.body?.multipart) ? [
      "kotlinx.serialization.builtins.serializer", "kotlinx.serialization.builtins.nullable",
      "kotlinx.serialization.builtins.ListSerializer", "kotlinx.serialization.builtins.MapSerializer",
      ...ir.serializers.map((fqn) => `${ir.modelsPackage}.${simpleName(fqn)}Serializer`),
    ] : []),
    ...(exceptions.size > 0 ? ["io.ktor.http.HttpStatusCode"] : []),
    "io.ktor.server.plugins.BadRequestException",
    "io.ktor.server.plugins.ContentTransformationException",
    "io.ktor.server.plugins.PayloadTooLargeException",
    "io.ktor.server.plugins.statuspages.StatusPagesConfig",
    ...exceptions.keys(),
    ...(plainErrors.length > 0 || !problem ? ["io.ktor.server.response.respond"] : []),
  ];
  return {
    path: `${dir}/${service.name}Errors.kt`,
    template: "kotlin/file",
    data: {
      package: pkg,
      imports: organizeImports(imports, pkg),
      body: "ktor-server/errors",
      service,
      exceptions: [...exceptions.values()],
      /** Exception simple name → explicit serializer of its body (`respondJson`), for bodies whose JSON form needs one. */
      exceptionSerializers: Object.fromEntries([...serializers].map(([name, s]) => [name, s.serializer])),
      exceptionResponses: responses,
      problem,
      errorsFn: `${camel(service.name)}Errors`,
    },
  };
}
