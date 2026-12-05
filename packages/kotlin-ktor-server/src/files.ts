import {
  constantCase,
  declaresApiVersionParam,
  type ApiVersionOption,
  type FileSpec,
} from "@abhigyakrishna/tspgen-core";
import {
  camel,
  codecImports,
  organizeImports,
  serializerExpr,
  serializerImports,
  type KotlinIR,
  type KtService,
} from "@abhigyakrishna/tspgen-kotlin";
import type { ServerOpExtras } from "./auth.js";
import type { ServerOperation } from "./context.js";
import { bodySerializerImports, ktorServerHelpers, needsDslRoute, resourceSerializedClasses } from "./helpers.js";
import type { KtorServerOptions } from "./options.js";
import type { RouteFunction } from "./routes.js";
import type { ServerRuntime } from "./runtime.js";
import type { RoutingStyle } from "./styles.js";
import type { ServerUnit } from "./units.js";
import type { SupportNeed } from "./uploads.js";

export const SUPPORT_IMPORTS = [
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
export const SUPPORT_FUNCTIONS = [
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
export const ERROR_IMPORTS = [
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
export const RECEIVE_JSON_IMPORTS = [
  "io.ktor.http.ContentType",
  "io.ktor.server.plugins.BadRequestException",
  "io.ktor.server.plugins.UnsupportedMediaTypeException",
  "io.ktor.server.request.contentType",
  "io.ktor.server.request.receiveText",
  "kotlinx.serialization.KSerializer",
];

export const RESPOND_JSON_IMPORTS = [
  "io.ktor.http.ContentType",
  "io.ktor.http.HttpStatusCode",
  "io.ktor.server.response.respondText",
  "kotlinx.serialization.KSerializer",
];

/** ServerSupport.kt helpers per upload need, their imports, and the functions routes elsewhere import. */
export const UPLOAD_SUPPORT: Record<SupportNeed, { imports: (ir: KotlinIR) => string[]; functions: string[] }> = {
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

export const SUPPORT_NEEDS: readonly SupportNeed[] = [
  "limit",
  "parts",
  "json",
  "buffered",
  "files",
  "streaming",
  "channel",
  "file",
];

/** Typed error bodies written with an explicit serializer: exception simple name → serializer expression. */
export function errorSerializers(ops: ServerOperation[]): Map<string, { serializer: string; imports: string[] }> {
  const found = new Map<string, { serializer: string; imports: string[] }>();
  for (const op of ops) {
    for (const error of op.errors) {
      const serializer =
        error.body && !error.body.xml && error.exception.text !== "ApiException"
          ? serializerExpr(error.body)
          : undefined;
      if (serializer) found.set(error.exception.text, { serializer, imports: serializerImports(error.body!) });
    }
  }
  return found;
}

/** Types the service (`fields`) or routes file refers to; upload routes get theirs from `upload.routeImports`. */
export function typeImports(ops: ServerOperation[], file: "service" | "routes" = "service"): string[] {
  return ops.flatMap((op) => [
    ...op.params.flatMap((p) => (file === "routes" ? codecImports(p.type) : p.type.imports)),
    ...(op.upload
      ? file === "service"
        ? op.upload.fields.flatMap((f) => f.type.imports)
        : []
      : (op.body?.type.imports ?? [])),
    ...(file === "routes" && op.sse && op.result.kind === "single" ? [] : op.result.type.imports),
    ...(file === "routes"
      ? op.responses.flatMap((r) =>
          r.isError ? [] : r.headers.flatMap((h) => (h.type.encodedParam ? codecImports(h.type) : [])),
        )
      : []),
    ...op.context.flatMap((c) => c.type.imports),
  ]);
}

export function simpleName(fqn: string): string {
  return fqn.slice(fqn.lastIndexOf(".") + 1);
}

export function serviceFile(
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
export interface ServerApiVersion extends ApiVersionOption {
  value: string;
  fn: string;
  key: string;
  constant: string;
  missing: string;
  mismatch: string;
}

export function apiVersionPlan(
  ir: KotlinIR,
  options: KtorServerOptions,
  service: KtService,
): ServerApiVersion | undefined {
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

export function apiVersionUnit(
  version: ServerApiVersion | undefined,
  unit: ServerUnit,
  options: KtorServerOptions,
): Pick<ServerUnit, "apiVersion"> {
  if (!version) return {};
  const option = options["api-version"]!;
  return {
    apiVersion: {
      fn: version.fn,
      skip: unit.operations.filter((op) => declaresApiVersionParam(op.params, option)).map((op) => op.id),
    },
  };
}

/** `<Service>ApiVersion.kt`: the validation attribute, the served version and the per-call check. */
export function apiVersionFile(
  service: KtService,
  version: ServerApiVersion,
  pkg: string,
  dir: string,
  versionSegment?: string,
): FileSpec {
  return {
    path: `${dir}/${service.name}ApiVersion.kt`,
    template: "kotlin/file",
    data: {
      package: pkg,
      imports: organizeImports(
        [
          "io.ktor.server.application.ApplicationCall",
          "io.ktor.server.application.application",
          "io.ktor.server.plugins.BadRequestException",
          "io.ktor.util.AttributeKey",
        ],
        pkg,
      ),
      body: "ktor-server/api-version",
      service: service.name,
      version,
      ...(versionSegment ? { versionSegment } : {}),
    },
  };
}

export function routesFile(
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
  const resourceSerialized =
    style.template === "ktor-server/routes/resources"
      ? [...new Set(unit.operations.filter((op) => !needsDslRoute(op)).flatMap(resourceSerializedClasses))]
      : [];
  const serializers = resourceSerialized.map((fqn) => `${ir.modelsPackage}.${simpleName(fqn)}Serializer`);
  const unitCombinations = [
    ...new Set(
      unit.operations.flatMap((operation) =>
        extras[operation.id].combination ? [extras[operation.id].combination!.name] : [],
      ),
    ),
  ];
  const imports = [
    ...typeImports(unit.operations, "routes"),
    ...(unit.operations.some((operation) => operation.responses.some((response) => response.body?.multipart))
      ? [
          "kotlinx.serialization.builtins.serializer",
          "kotlinx.serialization.builtins.nullable",
          "kotlinx.serialization.builtins.ListSerializer",
          "kotlinx.serialization.builtins.MapSerializer",
          ...ir.serializers.map((fqn) => `${ir.modelsPackage}.${simpleName(fqn)}Serializer`),
        ]
      : []),
    ...(ir.modelCheckException &&
    unit.operations.some(
      (operation) =>
        operation.params.some((parameter) => parameter.checks?.length) ||
        (!operation.upload && operation.body?.checks?.length),
    )
      ? [ir.modelCheckException]
      : []),
    ...(unit.operations.some(
      (operation) =>
        operation.body?.jsonLines !== undefined ||
        operation.responses.some((response) => response.stream?.protocol === "jsonl"),
    )
      ? [
          "kotlinx.serialization.builtins.serializer",
          "kotlinx.serialization.builtins.nullable",
          "kotlinx.serialization.builtins.ListSerializer",
          "kotlinx.serialization.builtins.MapSerializer",
          ...ir.serializers.map((fqn) => `${ir.modelsPackage}.${fqn.slice(fqn.lastIndexOf(".") + 1)}Serializer`),
          ...unit.operations.flatMap((operation) =>
            [
              operation.body?.jsonLines,
              ...operation.responses.flatMap((response) =>
                response.stream?.protocol === "jsonl" ? [response.stream.type] : [],
              ),
            ].flatMap((type) => (type ? serializerImports(type) : [])),
          ),
        ]
      : []),
    ...unit.operations.flatMap(bodySerializerImports),
    ...style.imports(unit, options),
    ...(unit.operations.some(
      (operation) =>
        operation.webSocket &&
        (operation.params.length > 0 || Boolean(unit.apiVersion && !unit.apiVersion.skip.includes(operation.id))),
    )
      ? ["io.ktor.server.routing.route", "io.ktor.server.application.install"]
      : []),
    ...support,
    ...unit.operations.flatMap((op) => extras[op.id].imports),
    ...(unit.operations.some((op) => extras[op.id].auth.length > 0) ? ["io.ktor.server.auth.authenticate"] : []),
    ...(unit.operations.some((op) => extras[op.id].authStrategy) ? ["io.ktor.server.auth.AuthenticationStrategy"] : []),
    ...(functions.some((f) => f.prefix) ? ["io.ktor.server.routing.route"] : []),
    ...(unitCombinations.length > 0
      ? [
          "io.ktor.server.routing.application",
          "io.ktor.server.application.plugin",
          "io.ktor.server.auth.Authentication",
          `${options.package ?? `${ir.basePackage}.server`}.installAuthCombinations`,
        ]
      : []),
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

export function moduleFile(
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
  const sse = units.some((u) => u.operations.some((op) => op.sse === "plugin")) ? ["io.ktor.server.sse.SSE"] : [];
  const webSockets = units.some((unit) => unit.operations.some((operation) => operation.webSocket));
  const installs = [...(style.plugins ?? []), ...sse, ...(webSockets ? ["io.ktor.server.websocket.WebSockets"] : [])];
  const unitImports = units.flatMap((u) =>
    u.package && u.package !== pkg
      ? [`${u.package}.${u.serviceName}`, ...functions.get(u)!.map((f) => `${u.package}.${f.name}`)]
      : [],
  );
  const imports = [
    ...MODULE_IMPORTS,
    ...(webSockets ? ["io.ktor.serialization.kotlinx.KotlinxWebsocketSerializationConverter"] : []),
    ...(runtime.statusPages ? ["io.ktor.server.plugins.statuspages.StatusPages"] : []),
    ...(runtime.openTelemetry
      ? [
          "io.opentelemetry.api.GlobalOpenTelemetry",
          "io.opentelemetry.api.OpenTelemetry",
          "io.opentelemetry.instrumentation.ktor.v3_0.KtorServerTelemetry",
        ]
      : []),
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
export function errorsFile(
  ir: KotlinIR,
  service: KtService,
  units: ServerUnit[],
  pkg: string,
  dir: string,
  runtime: ServerRuntime,
): FileSpec {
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
  const encodedErrors = units
    .flatMap((unit) => unit.operations.flatMap((operation) => operation.errors))
    .filter(
      (error) => error.body?.file === true || error.body?.multipart !== undefined || error.body?.xml !== undefined,
    );
  const responses = Object.fromEntries(
    encodedErrors.map((error) => [
      error.exception.text,
      ktorServerHelpers.respond("HttpStatusCode.fromValue(cause.status)", error.body!, "cause.error"),
    ]),
  );
  const plainErrors = [...exceptions.values()].filter((name) => !serializers.has(name) && !responses[name]);
  const imports = [
    `${ir.apiPackage}.ApiException`,
    ...[...serializers.values()].flatMap((s) => s.imports),
    ...encodedErrors.flatMap((error) => [
      ...(error.body?.xml?.imports ?? []),
      ...(error.body?.xml ? serializerImports(error.body) : []),
    ]),
    ...encodedErrors.flatMap(
      (error) =>
        error.body?.multipart?.parts.flatMap((part) => [...codecImports(part.type), ...serializerImports(part.type)]) ??
        [],
    ),
    ...(encodedErrors.some((error) => error.body?.multipart)
      ? [
          "kotlinx.serialization.builtins.serializer",
          "kotlinx.serialization.builtins.nullable",
          "kotlinx.serialization.builtins.ListSerializer",
          "kotlinx.serialization.builtins.MapSerializer",
          ...ir.serializers.map((fqn) => `${ir.modelsPackage}.${simpleName(fqn)}Serializer`),
        ]
      : []),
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
      exceptionSerializers: Object.fromEntries([...serializers].map(([name, s]) => [name, s.serializer])),
      exceptionResponses: responses,
      problem,
      errorsFn: `${camel(service.name)}Errors`,
    },
  };
}
