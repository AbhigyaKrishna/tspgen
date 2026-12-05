import type { Program } from "@typespec/compiler";
import { SWAGGER_UI, type ExtensionRegistry, type FileSpec } from "@abhigyakrishna/tspgen-core";
import { camel, organizeImports, typeName, type KotlinIR } from "@abhigyakrishna/tspgen-kotlin";
import {
  checkAuthProviders,
  checkAuthRendering,
  checkDslOnly,
  serverExtras,
  type AuthCombination,
  type KtorServerMeta,
  type ServerOpExtras,
} from "./auth.js";
import { withContext, type ServerOperation } from "./context.js";
import { withDispatch } from "./dispatch.js";
import {
  apiVersionFile,
  apiVersionPlan,
  apiVersionUnit,
  ERROR_IMPORTS,
  errorsFile,
  errorSerializers,
  moduleFile,
  RECEIVE_JSON_IMPORTS,
  RESPOND_JSON_IMPORTS,
  routesFile,
  serviceFile,
  simpleName,
  SUPPORT_FUNCTIONS,
  SUPPORT_IMPORTS,
  SUPPORT_NEEDS,
  typeImports,
  UPLOAD_SUPPORT,
} from "./files.js";
import { receivesJson, receivesXml, respondsJson, xmlTypes } from "./helpers.js";
import { MockBuilder, mockServerFile } from "./mocks.js";
import type { KtorServerOptions } from "./options.js";
import { withRoute, type RoutedOperation, type TailcardParam } from "./paths.js";
import { commonPrefix, routeTree, type RouteFunction } from "./routes.js";
import { serverJsonLines, type ServerRuntime } from "./runtime.js";
import { frameFunction, sseFunctions, sseImports, sseMode, ssePlan, withSseResume } from "./sse.js";
import { resolveStyle } from "./styles.js";
import { buildUnits, type ServerUnit } from "./units.js";
import { multipartMode, PartClasses, planUpload, uploadLimit } from "./uploads.js";
import { withWebSocket } from "./websocket.js";

export type { KtorServerMeta, ServerOpExtras };

/** Ktor's default `formFieldLimit`. */
const DEFAULT_UPLOAD_LIMIT = 52428800;

function withSse(
  program: Program,
  op: ServerOperation,
  options: KtorServerOptions,
  supportPkg: string,
  flowClash: boolean,
): ServerOperation {
  if (
    !op.responses.some(
      (response) =>
        !response.isError && response.stream && (!response.stream.protocol || response.stream.protocol === "sse"),
    )
  )
    return op;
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
    const fnCombinations = [
      ...new Set(ops.flatMap((op) => (extras[op.id].combination ? [extras[op.id].combination!.name] : []))),
    ];
    return {
      name: set ? `${camel(unit.name)}${set}Routes` : unit.routesFn,
      ...(prefix ? { prefix } : {}),
      combinations: fnCombinations,
      nodes: routeTree(
        ops.flatMap((op) =>
          ((op as RoutedOperation).routePaths ?? [op.path]).map((path) => ({
            op,
            path: path.slice(prefix.length),
            chain: extras[op.id].wrap,
          })),
        ),
      ),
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
  const serviceUnits = ir.services.map((service) =>
    withDispatch(
      program,
      buildUnits(service, options.grouping, options["service-suffix"]).map((unit) => ({
        ...unit,
        ...apiVersionUnit(apiVersions.get(service.id), unit, options),
        operations: unit.operations.map((op) =>
          withSse(
            program,
            withUpload(
              program,
              withWebSocket(
                withContext(
                  program,
                  withRoute(program, op, options["routing-style"] === "resources" ? "resources" : "dsl"),
                  op.meta["kotlin:ktor-server"] ?? {},
                ),
              ),
              options,
              partClasses,
              flowClash,
            ),
            options,
            supportPkg,
            flowClash,
          ),
        ),
      })),
    ),
  );
  const used = new Set(serviceUnits.flat().flatMap((u) => u.operations.flatMap((op) => op.upload?.support ?? [])));
  const needs = SUPPORT_NEEDS.filter((n) => used.has(n));
  const allOps = serviceUnits.flat().flatMap((u) => u.operations);
  const webSocketValidation = serviceUnits
    .flat()
    .some((unit) =>
      unit.operations.some(
        (operation) =>
          operation.webSocket &&
          (operation.params.length > 0 || Boolean(unit.apiVersion && !unit.apiVersion.skip.includes(operation.id))),
      ),
    );
  const fileResponses = allOps.some((operation) => operation.responses.some((response) => response.body?.file));
  const multipartResponses = allOps.some((operation) =>
    operation.responses.some((response) => response.body?.multipart),
  );
  const jsonLines = allOps.some(
    (operation) =>
      operation.body?.jsonLines !== undefined ||
      operation.responses.some((response) => response.stream?.protocol === "jsonl"),
  );
  const rawStreams = allOps.some(
    (operation) =>
      operation.body?.rawStream !== undefined ||
      operation.responses.some(
        (response) => response.stream?.protocol === "bytes" || response.stream?.protocol === "text",
      ),
  );
  const requestChecks = allOps.some(
    (operation) =>
      operation.params.some((parameter) => parameter.checks?.length) ||
      (!operation.upload && operation.body?.checks?.length),
  );
  const pathMaps = allOps.some((op) => op.params.some((p) => (p as TailcardParam).expansion && p.type.value));
  const receiveXml = allOps.some(receivesXml);
  const respondXml = allOps.some((op) => xmlTypes(op).some((t) => t !== op.body?.type));
  const xml = receiveXml || respondXml;
  const dispatch = {
    accept: allOps.some((op) => op.dispatch?.accept),
    contentType: allOps.some((op) => op.dispatch?.contentType),
  };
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
  ].toSorted();
  files.push({
    path: `${dirOf(supportPkg)}/ServerSupport.kt`,
    template: "kotlin/file",
    data: {
      package: supportPkg,
      imports: organizeImports(
        [
          ...SUPPORT_IMPORTS,
          ...(rawStreams
            ? [
                "io.ktor.utils.io.readAvailable",
                "io.ktor.utils.io.writeFully",
                "io.ktor.server.request.receiveChannel",
                "io.ktor.server.response.respondBytesWriter",
                "kotlinx.coroutines.flow.collect",
              ]
            : []),
          ...(multipartResponses
            ? [
                "io.ktor.server.response.respondBytesWriter",
                "io.ktor.utils.io.writeStringUtf8",
                "io.ktor.utils.io.writeFully",
              ]
            : []),
          ...(jsonLines
            ? [
                ...(!flowClash ? ["kotlinx.coroutines.flow.Flow"] : []),
                "kotlinx.coroutines.flow.flow",
                "kotlinx.coroutines.flow.collect",
                "kotlinx.serialization.KSerializer",
                "io.ktor.utils.io.ByteReadChannel",
                "io.ktor.utils.io.readLineTo",
                "io.ktor.utils.io.writeStringUtf8",
                "io.ktor.server.request.receiveChannel",
                "io.ktor.server.plugins.UnsupportedMediaTypeException",
                "io.ktor.server.response.respondBytesWriter",
              ]
            : []),
          ...(fileResponses
            ? [
                `${ir.modelsPackage}.HttpFile`,
                "io.ktor.http.ContentDisposition",
                "io.ktor.http.HttpHeaders",
                "io.ktor.server.response.respondBytes",
                "io.ktor.server.response.header",
              ]
            : []),
          ...needs
            .flatMap((n) => UPLOAD_SUPPORT[n].imports(ir))
            .filter((i) => !flowClash || i !== "kotlinx.coroutines.flow.Flow"),
          ...(sse ? sseImports(sse, ir, runtime.sseHeaders.length > 0) : []),
          // One Json for bodies (the module's or the application's content negotiation), JSON parts and JSON events.
          "io.ktor.serialization.kotlinx.json.DefaultJson",
          ...(ir.serializersModule ? [ir.serializersModule] : []),
          ...ERROR_IMPORTS,
          ...(ir.modelCheckException ? [ir.modelCheckException] : []),
          `${ir.apiPackage}.ApiException`,
          ...(xml
            ? [
                "io.ktor.http.ContentType",
                "io.ktor.http.HttpStatusCode",
                "kotlinx.serialization.KSerializer",
                "XmlBody",
              ].map((name) => (name === "XmlBody" ? `${ir.xml!.package}.XmlBody` : name))
            : []),
          ...(receiveXml
            ? [
                "io.ktor.http.charset",
                "io.ktor.server.plugins.BadRequestException",
                "io.ktor.server.plugins.UnsupportedMediaTypeException",
                "io.ktor.server.request.contentType",
                "io.ktor.server.request.receive",
                `${ir.xml!.package}.decodeXml`,
                `${ir.xml!.package}.isXmlMediaType`,
              ]
            : []),
          ...(respondXml ? ["io.ktor.server.response.respondText", `${ir.xml!.package}.encodeXml`] : []),
          ...(dispatch.accept || dispatch.contentType
            ? [
                "io.ktor.http.ContentType",
                "io.ktor.http.HttpHeaders",
                "io.ktor.http.HttpStatusCode",
                "io.ktor.server.routing.Route",
                "io.ktor.server.routing.RouteSelector",
                "io.ktor.server.routing.RouteSelectorEvaluation",
                "io.ktor.server.routing.RoutingResolveContext",
              ]
            : []),
          ...(dispatch.accept ? ["io.ktor.http.parseHeaderValue"] : []),
          ...(receiveJson ? RECEIVE_JSON_IMPORTS : []),
          ...(respondJson ? RESPOND_JSON_IMPORTS : []),
        ],
        supportPkg,
      ),
      pathMaps,
      body: "ktor-server/support",
      webSocketValidation,
      uploads: {
        ...Object.fromEntries(needs.map((n) => [n, true])),
        tuples: allOps.some((operation) => operation.body?.tupleMultipart),
      },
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
      ...(ir.modelCheckException
        ? { modelCheck: ir.modelCheckException.slice(ir.modelCheckException.lastIndexOf(".") + 1) }
        : {}),
      ...(sse
        ? {
            sse: {
              ...sse,
              headers: runtime.sseHeaders,
              frames: [
                ...sse.events.map((d) => frameFunction(d).join("\n")),
                ...(sse.sseMessage
                  ? [
                      "internal fun SseMessage.sseFrame(): TspgenSseFrame = TspgenSseFrame(event, data, id, retry = retry)",
                    ]
                  : []),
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
  const mocks =
    options.features.mocks && runtime.module ? new MockBuilder(program, ir, preciseNumbers, supportPkg) : undefined;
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
    if (runtime.module)
      files.push(
        moduleFile(
          ir,
          service,
          units,
          functions,
          supportPkg,
          dirOf(supportPkg),
          style,
          runtime,
          apiVersion,
          options.features["swagger-ui"],
        ),
      );
    if (options.features["swagger-ui"]) {
      files.push({
        path: `${dirOf(supportPkg)}/${service.name}Docs.kt`,
        template: "kotlin/file",
        data: {
          package: supportPkg,
          imports: organizeImports(
            [
              "io.ktor.http.ContentType",
              "io.ktor.http.HttpStatusCode",
              "io.ktor.server.request.path",
              "io.ktor.util.escapeHTML",
              ...["respond", "respondBytes", "respondRedirect", "respondText"].map(
                (name) => `io.ktor.server.response.${name}`,
              ),
              "io.ktor.server.routing.Route",
              "io.ktor.server.routing.get",
              "java.io.File",
              "java.io.IOException",
              "kotlinx.coroutines.Dispatchers",
              "kotlinx.coroutines.withContext",
            ],
            supportPkg,
          ),
          body: "ktor-server/docs",
          service,
          docsFn: `${camel(service.name)}Docs`,
          openApi: options["openapi-path"],
          docsPath: options["docs-path"] ?? "/docs",
          openApiRoute: options["openapi-route"] ?? "/openapi",
          swaggerUi: SWAGGER_UI,
        },
      });
    }
    if (mocks && units.length > 0) {
      for (const unit of units) {
        const pkg = unit.package ?? supportPkg;
        files.push(
          mocks.service(
            unit,
            pkg,
            dirOf(pkg),
            options,
            typeImports(unit.operations),
            (id) => unit.operations.find((op) => op.id === id)?.annotations ?? [],
          ),
        );
      }
      const all = Object.values(extras);
      const providers = [
        ...new Set(all.flatMap((e) => (e.combination ? e.combination.alternatives.flat() : e.authProviders))),
      ];
      files.push(
        mockServerFile(
          service,
          units,
          supportPkg,
          dirOf(supportPkg),
          providers,
          all.flatMap((e) => e.imports),
        ),
      );
    }
    if (runtime.errors) files.push(errorsFile(ir, service, units, supportPkg, dirOf(supportPkg), runtime));
  }
  if (combinations.length)
    files.push({
      path: `${dirOf(supportPkg)}/AuthenticationSupport.kt`,
      template: "kotlin/file",
      data: {
        package: supportPkg,
        body: "ktor-server/auth-combinations",
        functionName: "installAuthCombinations",
        combinations,
        imports: organizeImports(
          [
            ...combinationImports,
            ...[
              "AuthenticationConfig",
              "AuthenticationProvider",
              "AuthenticationContext",
              "AuthenticationFailedCause",
              "UnauthorizedResponse",
              "allProviders",
            ].map((name) => `io.ktor.server.auth.${name}`),
            "io.ktor.server.response.respond",
          ],
          supportPkg,
        ),
      },
    });
  return files;
}
