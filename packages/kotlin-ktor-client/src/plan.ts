import { NoTarget } from "@typespec/compiler";
import type { Program } from "@typespec/compiler";
import { metaStrings, reportDiagnostic, type FileSpec } from "@abhigyakrishna/tspgen-core";
import {
  camel,
  codecImports,
  organizeImports,
  serializerExpr,
  serializerImports,
  type KotlinIR,
  type KtGroup,
  type KtOperation,
  type KtService,
} from "@abhigyakrishna/tspgen-kotlin";
import { serviceAuth, type ServiceAuth } from "./auth.js";
import {
  hasBracketQuery,
  readsXml,
  xmlImports,
  multipartResponseImports,
  sendsApiVersion,
  serializerCallImports,
  usesSerializers,
  type ApiVersionSend,
} from "./helpers.js";
import type { KtorClientOptions } from "./options.js";
import { pagingPlan, type KtorPagingPlan } from "./paging.js";
import {
  conditionDateImports,
  mergePatchImports,
  mergePatchOf,
  withRequestHelpers,
  type HelpedOperation,
} from "./request-helpers.js";
import { clientJsonExpr, DEFAULT_CLIENT_RUNTIME, type ClientRuntime } from "./runtime.js";
import { serverUrls } from "./server-url.js";
import { eventFunctions, isSse, responseStreams, streamsOf, supportImports, usesJson } from "./sse.js";
import { webSocketOperation } from "./websocket.js";

const SUPPORT_IMPORTS = [
  "io.ktor.client.statement.HttpResponse",
  "io.ktor.client.statement.bodyAsText",
  "io.ktor.http.ContentType",
  "io.ktor.http.contentType",
  "kotlinx.serialization.json.Json",
  "kotlinx.serialization.json.JsonPrimitive",
  "kotlinx.serialization.json.contentOrNull",
  "kotlinx.serialization.json.decodeFromJsonElement",
  "kotlinx.serialization.json.encodeToJsonElement",
  "kotlinx.serialization.json.jsonObject",
  "kotlinx.serialization.json.jsonPrimitive",
  "kotlinx.serialization.serializer",
];

const API_CLIENT_IMPORTS = [
  "io.ktor.client.HttpClient",
  "io.ktor.client.HttpClientConfig",
  "io.ktor.client.plugins.contentnegotiation.ContentNegotiation",
  "io.ktor.serialization.kotlinx.json.json",
  "kotlinx.serialization.json.Json",
];

/** `features.opentelemetry`: the defaults function's telemetry parameter and plugin. */
const OPEN_TELEMETRY_IMPORTS = [
  "io.opentelemetry.api.GlobalOpenTelemetry",
  "io.opentelemetry.api.OpenTelemetry",
  "io.opentelemetry.instrumentation.ktor.v3_0.KtorClientTelemetry",
];

/** The API version a service's clients send (versioned services only), with the Kotlin expression reading it from `group`'s client. */
function apiVersionOf(
  ir: KotlinIR,
  options: KtorClientOptions,
  service: KtService,
  group?: KtGroup,
): (ApiVersionSend & { value: string }) | undefined {
  const option = options["api-version"];
  const version = ir.api.services.find((s) => s.id === service.id)?.version;
  if (!option || !version) return undefined;
  return { ...option, value: version.value, expr: group ? `this@${group.name}Client.apiVersion` : "apiVersion" };
}

function groupImports(
  ir: KotlinIR,
  group: KtGroup,
  runtime: ClientRuntime,
  webSockets: Set<string>,
  version?: ApiVersionSend,
): string[] {
  const ops = group.operations;
  const jsonLines = ops.some(
    (operation) =>
      operation.body?.jsonLines !== undefined ||
      responseStreams(operation).some((stream) => stream.protocol === "jsonl"),
  );
  const httpOperations = ops.filter((op) => !webSockets.has(op.id));
  const rawStreams =
    runtime.streaming && ops.some((op) => op.result.kind === "single" && op.result.type.text === "ByteArray");
  const scopedStreams = Boolean(rawStreams) || ops.some((op) => responseStreams(op).length > 0);
  const bounded = (runtime.maxResponseSize ?? 0) > 0 || (runtime.maxErrorSize ?? 0) > 0;
  return [
    ...ops.flatMap(multipartResponseImports),
    ...ops.flatMap(xmlImports),
    ...ops.flatMap(mergePatchImports),
    ...(ops.some((op) => xmlImports(op).length > 0) ? ["io.ktor.http.ContentType"] : []),
    ...ops.flatMap((operation) => responseStreams(operation).flatMap((stream) => stream.type.imports)),
    ...(ops.some((op) => op.responses.some((response) => response.body?.multipart))
      ? ir.serializers.map((fqn) => `${ir.modelsPackage}.${fqn.slice(fqn.lastIndexOf(".") + 1)}Serializer`)
      : []),
    ...(bounded ? ops.flatMap((op) => op.responses.flatMap((response) => response.body?.imports ?? [])) : []),
    ...(scopedStreams ? ["io.ktor.client.request.prepareRequest", "io.ktor.client.statement.bodyAsChannel"] : []),
    ...(rawStreams ? ["io.ktor.utils.io.ByteReadChannel"] : []),
    "io.ktor.client.HttpClient",
    ...(ir.modelCheckException &&
    ops.some(
      (operation) => operation.params.some((parameter) => parameter.checks?.length) || operation.body?.checks?.length,
    )
      ? [ir.modelCheckException]
      : []),
    ...(jsonLines
      ? [
          "kotlinx.serialization.builtins.serializer",
          "kotlinx.serialization.builtins.nullable",
          "kotlinx.serialization.builtins.ListSerializer",
          "kotlinx.serialization.builtins.MapSerializer",
          ...ir.serializers.map((fqn) => `${ir.modelsPackage}.${fqn.slice(fqn.lastIndexOf(".") + 1)}Serializer`),
          ...ops.flatMap((operation) =>
            [
              operation.body?.jsonLines,
              ...responseStreams(operation)
                .filter((stream) => stream.protocol === "jsonl")
                .map((stream) => stream.type),
            ].flatMap((type) => (type ? serializerImports(type) : [])),
          ),
        ]
      : []),
    ...(ops.some((operation) => operation.responses.some((response) => response.body?.file))
      ? ["io.ktor.http.contentType"]
      : []),
    ...(ops.some(hasBracketQuery) ? ["io.ktor.http.encodeURLParameter"] : []),
    ...(httpOperations.length > 0
      ? ["io.ktor.client.call.body", "io.ktor.http.HttpMethod", `${ir.apiPackage}.ApiException`]
      : []),
    ...(scopedStreams
      ? ["io.ktor.client.plugins.expectSuccess", "io.ktor.http.appendPathSegments", "io.ktor.http.takeFrom"]
      : []),
    ...(httpOperations.some((o) => o.result.kind === "single") ? ["io.ktor.http.isSuccess"] : []),
    ...(ops.some(
      (o) =>
        o.params.some((p) => p.location === "header") ||
        o.body?.kind === "file" ||
        responseStreams(o).length > 0 ||
        (version?.in === "header" && sendsApiVersion(o, version)),
    )
      ? ["io.ktor.client.request.header"]
      : []),
    ...(ops.some((o) => responseStreams(o).length > 0)
      ? [
          "io.ktor.client.request.prepareRequest",
          "io.ktor.client.statement.bodyAsChannel",
          "io.ktor.http.HttpHeaders",
          "kotlinx.coroutines.flow.flow",
        ]
      : []),
    ...(ops.some((o) => o.params.some((p) => p.location === "cookie")) ? ["io.ktor.client.request.cookie"] : []),
    ...(ops.some((o) => o.body) ? ["io.ktor.client.request.setBody"] : []),
    ...(ops.some((o) => o.body && o.body.kind !== "multipart")
      ? ["io.ktor.http.ContentType", "io.ktor.http.contentType"]
      : []),
    ...(ops.some((o) => o.body?.kind === "multipart")
      ? ["io.ktor.client.request.forms.MultiPartFormDataContent", "io.ktor.client.request.forms.formData"]
      : []),
    ...(ops.some((o) => o.body?.kind === "file")
      ? ["io.ktor.http.ContentDisposition", "io.ktor.http.HttpHeaders"]
      : []),
    ...ops.flatMap((o) => [
      ...serializerCallImports(o),
      ...o.params.flatMap((p) => codecImports(p.type)),
      ...(o.body?.type.imports ?? []),
      ...o.result.type.imports,
      ...o.errors.flatMap((e) => e.exception.imports),
      // Response headers are decoded inline (`headerExpr`): a value-class/typealias scalar's decode expression
      // names its underlying type directly (`Seen(Instant.parse(it))`), which needs that import too.
      ...o.responses.flatMap((r) => r.headers.flatMap((h) => codecImports(h.type))),
    ]),
  ];
}

/** features.head-as-boolean: a HEAD operation without response headers returns whether the resource exists. */
function headAsBoolean(op: KtOperation): KtOperation & { headBoolean?: true } {
  if (op.verb !== "head" || op.result.kind !== "single" || op.result.type.text !== "Unit" || webSocketOperation(op))
    return op;
  return {
    ...op,
    headBoolean: true,
    result: { ...op.result, type: { text: "Boolean", imports: [], nullable: false } },
  };
}

export function planClientFiles(
  ir: KotlinIR,
  options: KtorClientOptions,
  program: Program,
  runtime: ClientRuntime = DEFAULT_CLIENT_RUNTIME,
): FileSpec[] {
  const helped = (op: KtOperation) => {
    const result = runtime.headAsBoolean ? headAsBoolean(op) : op;
    return runtime.requestHelpers
      ? withRequestHelpers(result, (reason) =>
          reportDiagnostic(program, {
            code: "unsupported-feature",
            format: { key: "request-helpers", reason },
            target: NoTarget,
          }),
        )
      : result;
  };
  const services = ir.services
    .filter((s) => s.groups.length > 0)
    .map((s) =>
      runtime.headAsBoolean || runtime.requestHelpers
        ? { ...s, groups: s.groups.map((g) => ({ ...g, operations: g.operations.map(helped) })) }
        : s,
    );
  if (services.length === 0) return [];
  const pkg = options.package ?? `${ir.basePackage}.client`;
  const dir = `client/${pkg.replaceAll(".", "/")}`;
  const multipartBodies = services.flatMap((s) =>
    s.groups.flatMap((g) => g.operations.flatMap((o) => (o.body?.kind === "multipart" ? [o.body] : []))),
  );
  const multipart = multipartBodies.length > 0;
  // File helpers (and HttpFile) only when some multipart body has a file part: HttpFile exists only then.
  const fileParts = multipartBodies.some((b) => (b.parts ?? []).some((p) => p.kind === "file"));
  const streams = streamsOf(services.flatMap((s) => s.groups.flatMap((g) => g.operations)));
  const allOps = services.flatMap((s) => s.groups.flatMap((g) => g.operations));
  const multipartResponses = allOps.some((operation) =>
    operation.responses.some((response) => response.body?.multipart),
  );
  const jsonLines = allOps.some(
    (operation) =>
      operation.body?.jsonLines !== undefined ||
      responseStreams(operation).some((stream) => stream.protocol === "jsonl"),
  );
  const rawStreams = allOps.some(
    (operation) =>
      operation.body?.rawStream !== undefined ||
      responseStreams(operation).some((stream) => stream.protocol === "bytes" || stream.protocol === "text"),
  );
  const webSockets = new Set(allOps.filter(webSocketOperation).map((op) => op.id));
  // Bodies (and parts) whose JSON form needs an explicit serializer (`@encode(string)` values).
  const bounded = (runtime.maxResponseSize ?? 0) > 0 || (runtime.maxErrorSize ?? 0) > 0;
  const serializers = allOps.some(usesSerializers);
  const jsonPartSerializers = multipartBodies.some((b) =>
    (b.parts ?? []).some((p) => p.kind === "json" && serializerExpr(p.type)),
  );
  // Multipart JSON parts, JSON events and explicitly serialized bodies read the defaults' Json from the client (apiJson).
  const mergePatch = allOps.some((op) => mergePatchOf(op.body) !== undefined);
  const conditions = [
    ...new Set(allOps.flatMap((op) => (op as HelpedOperation).conditions?.params.map((c) => c.field) ?? [])),
  ];
  const apiJson =
    mergePatch ||
    bounded ||
    multipart ||
    multipartResponses ||
    jsonLines ||
    streams.events.some(usesJson) ||
    serializers;
  const auths = new Map<string, ServiceAuth | undefined>(
    services.map((s) => [s.id, runtime.auth ? serviceAuth(program, s) : undefined]),
  );
  const used = [...auths.values()].filter((a): a is ServiceAuth => a !== undefined);
  // Paging helpers by operation id, planned once per group below (their names avoid the group's methods).
  const paging = new Map<string, KtorPagingPlan>();
  if (options.features.paging) {
    for (const group of services.flatMap((s) => s.groups)) {
      const taken = new Set(
        group.operations.flatMap((op) => [op.name.replaceAll("`", ""), `${op.name.replaceAll("`", "")}Stream`]),
      );
      for (const op of group.operations) {
        if (webSockets.has(op.id)) continue;
        const plan = pagingPlan(op, taken, runtime.pageLinks);
        if (plan && "reason" in plan) {
          reportDiagnostic(program, {
            code: "unsupported-paging",
            format: { operation: op.id, reason: `${plan.reason} (Kotlin Ktor client)` },
            target: NoTarget,
          });
        } else if (plan) {
          paging.set(op.id, plan);
          if (plan.strategy && (op as HelpedOperation).conditions && !plan.conditions) {
            const reason = `the paging methods of '${op.id}': a required condition header cannot apply to the first page only, so every page sends it`;
            reportDiagnostic(program, {
              code: "unsupported-feature",
              format: { key: "request-helpers", reason },
              target: NoTarget,
            });
          }
        }
      }
    }
  }
  const pageLinks = [...paging.values()].some((p) => p.nextPage);
  const basic = used.some((a) => a.basic);
  const custom = used.some((a) => a.custom);
  const files: FileSpec[] = [
    {
      path: `${dir}/ClientSupport.kt`,
      template: "kotlin/file",
      data: {
        package: pkg,
        imports: organizeImports(
          [
            ...SUPPORT_IMPORTS,
            ...(rawStreams
              ? [
                  "io.ktor.utils.io.readAvailable",
                  "io.ktor.utils.io.writeFully",
                  "io.ktor.client.statement.bodyAsChannel",
                  "kotlinx.coroutines.flow.collect",
                ]
              : []),
            ...(multipartResponses
              ? ["io.ktor.client.call.body", "io.ktor.http.content.forEachPart", "io.ktor.utils.io.toByteArray"]
              : []),
            ...(jsonLines
              ? [
                  "io.ktor.utils.io.ByteReadChannel",
                  "io.ktor.utils.io.readLineTo",
                  "io.ktor.utils.io.writeStringUtf8",
                  "kotlinx.coroutines.flow.Flow",
                  "kotlinx.coroutines.flow.collect",
                  "kotlinx.serialization.KSerializer",
                ]
              : []),
            ...(webSockets.size > 0
              ? [
                  "io.ktor.client.plugins.websocket.DefaultClientWebSocketSession",
                  "io.ktor.client.plugins.websocket.webSocket",
                  "io.ktor.http.URLProtocol",
                ]
              : []),
            "io.ktor.client.HttpClient",
            "io.ktor.client.request.HttpRequestBuilder",
            "io.ktor.client.request.prepareRequest",
            "io.ktor.client.plugins.expectSuccess",
            "io.ktor.http.HttpMethod",
            "io.ktor.http.appendPathSegments",
            "io.ktor.http.takeFrom",
            ...(bounded
              ? [
                  "io.ktor.client.statement.bodyAsChannel",
                  "io.ktor.client.call.body",
                  "io.ktor.http.isSuccess",
                  "io.ktor.utils.io.readBuffer",
                  "kotlinx.io.readByteArray",
                  "kotlinx.io.Buffer",
                  "io.ktor.http.charset",
                  "io.ktor.utils.io.charsets.Charsets",
                  "io.ktor.utils.io.charsets.decode",
                  `${ir.apiPackage}.ApiException`,
                ]
              : []),
            ...(multipart ? ["io.ktor.http.Headers", "io.ktor.http.HttpHeaders", "io.ktor.http.headersOf"] : []),
            ...(fileParts
              ? [`${ir.modelsPackage}.HttpFile`, "io.ktor.http.ContentDisposition", "io.ktor.http.quote"]
              : []),
            ...supportImports(streams),
            ...(apiJson
              ? [
                  "io.ktor.client.HttpClient",
                  "io.ktor.client.plugins.api.ClientPlugin",
                  "io.ktor.client.plugins.api.createClientPlugin",
                  "io.ktor.util.AttributeKey",
                ]
              : []),
            ...(used.length > 0
              ? [
                  "io.ktor.client.request.HttpRequestBuilder",
                  "io.ktor.client.request.cookie",
                  "io.ktor.http.HttpHeaders",
                ]
              : []),
            ...(allOps.some(readsXml) ? ["io.ktor.http.charset"] : []),
            ...(jsonPartSerializers ? ["kotlinx.serialization.KSerializer"] : []),
            ...(pageLinks ? ["io.ktor.http.URLBuilder"] : []),
            ...(mergePatch
              ? [
                  "io.ktor.http.content.TextContent",
                  "kotlinx.serialization.json.JsonElement",
                  "kotlinx.serialization.json.JsonNull",
                  "kotlinx.serialization.json.JsonObject",
                ]
              : []),
            ...(ir.serializersModule ? [ir.serializersModule] : []),
          ],
          pkg,
        ),
        body: "ktor-client/support",
        jsonLines,
        jsonLinesLimit:
          runtime.maxResponseSize && runtime.maxResponseSize > 0
            ? Math.min(runtime.maxResponseSize, 2147483647)
            : 16 * 1024 * 1024,
        rawStreams,
        webSockets: webSockets.size > 0,
        multipart,
        multipartResponses,
        bounded,
        maxResponseSize: runtime.maxResponseSize ?? 0,
        maxErrorSize: runtime.maxErrorSize ?? 0,
        jsonPartSerializers,
        xml: allOps.some(readsXml),
        pageLinks,
        mergePatch,
        ...(ir.versionSegment ? { versionSegment: ir.versionSegment } : {}),
        retry: runtime.retry,
        fileParts,
        apiJson,
        ...(ir.serializersModule
          ? { serializersModule: ir.serializersModule.slice(ir.serializersModule.lastIndexOf(".") + 1) }
          : {}),
        defaultJson: `${services[0].name}Json`,
        ...(streams.any
          ? {
              sse: {
                json: streams.events.some(usesJson),
                functions: streams.events.flatMap(eventFunctions),
                maxSize: runtime.sseMaxSize,
              },
            }
          : {}),
        ...(used.length > 0 ? { auth: { basic, custom } } : {}),
      },
    },
  ];
  if (conditions.length > 0) {
    const date = conditionDateImports(allOps);
    files.push({
      path: `${dir}/RequestConditions.kt`,
      template: "kotlin/file",
      data: {
        package: pkg,
        imports: organizeImports(date ?? [], pkg),
        body: "ktor-client/request-conditions",
        dates: date !== undefined,
      },
    });
    if (!date)
      for (const op of allOps as HelpedOperation[])
        if (op.conditions) op.conditions.undeclared = op.conditions.undeclared.filter((f) => !f.endsWith("Since"));
  }
  // Groups with a single server-sent event stream take the API client's `sseReconnect`.
  const sseGroup = (group: (typeof services)[number]["groups"][number]) =>
    group.operations.some((op) => isSse(op) && !webSockets.has(op.id) && op.result.kind === "single");
  for (const service of services) {
    const auth = auths.get(service.id);
    for (const group of service.groups) {
      const extras = Object.fromEntries(
        group.operations.map((op) => [
          op.id,
          {
            annotations: metaStrings(program, op.meta["kotlin:ktor-client"] ?? {}, "annotations", op.id),
            webSocket: webSockets.has(op.id),
            streamName: `${op.name.replaceAll("`", "")}Stream`,
            ...(paging.has(op.id) ? { paging: paging.get(op.id) } : {}),
            ...(auth ? { auth: auth.op(op, `${group.name}Client`) } : {}),
          },
        ]),
      );
      const takenMethods = new Set(group.operations.map((op) => op.name.replaceAll("`", "")));
      for (const extra of Object.values(extras)) {
        const preferred = extra.streamName;
        for (let suffix = 2; takenMethods.has(extra.streamName); suffix++) extra.streamName = `${preferred}${suffix}`;
        takenMethods.add(extra.streamName);
      }
      const authPlans: { name: string; alternatives: string }[] = [];
      for (const extra of Object.values(extras)) {
        if (!extra.auth) continue;
        const alternatives = extra.auth.alternatives;
        let plan = authPlans.find((p) => p.alternatives === alternatives);
        if (!plan) {
          plan = {
            name: `authPlan${authPlans.length + 1}`,
            alternatives,
          };
          authPlans.push(plan);
        }
        extra.auth.alternatives = `this@${group.name}Client.${plan.name}`;
      }
      files.push({
        path: `${dir}/${group.name}Client.kt`,
        template: "kotlin/file",
        data: {
          package: pkg,
          imports: organizeImports(
            [
              ...groupImports(ir, group, runtime, webSockets, apiVersionOf(ir, options, service, group)),
              ...group.operations.flatMap((op) => paging.get(op.id)?.imports ?? []),
              ...(group.operations.some((op) => paging.get(op.id)?.nextPage)
                ? [
                    "io.ktor.http.HttpMethod",
                    "io.ktor.client.call.body",
                    `${ir.apiPackage}.ApiException`,
                    "io.ktor.http.isSuccess",
                  ]
                : []),
            ],
            pkg,
          ),
          body: "ktor-client/client",
          group,
          extras,
          authPlans,
          bounded,
          streaming: runtime.streaming,
          auth: auth?.className,
          apiVersion: apiVersionOf(ir, options, service, group),
          sseReconnect: sseGroup(group),
          retry: runtime.retry,
        },
      });
    }
    files.push({
      path: `${dir}/${service.name}ApiClient.kt`,
      template: "kotlin/file",
      data: {
        package: pkg,
        imports: organizeImports(
          [
            ...API_CLIENT_IMPORTS,
            ...(auth ? ["io.ktor.client.request.HttpRequestBuilder", "io.ktor.client.statement.HttpResponse"] : []),
            ...(service.groups.some((group) => group.operations.some((op) => webSockets.has(op.id)))
              ? [
                  "io.ktor.client.plugins.websocket.WebSockets",
                  "io.ktor.serialization.kotlinx.KotlinxWebsocketSerializationConverter",
                ]
              : []),
            ...(ir.serializersModule ? [ir.serializersModule] : []),
            ...(runtime.openTelemetry ? OPEN_TELEMETRY_IMPORTS : []),
          ],
          pkg,
        ),
        body: "ktor-client/api-client",
        openTelemetry: runtime.openTelemetry === true,
        webSockets: service.groups.some((group) => group.operations.some((op) => webSockets.has(op.id))),
        json: clientJsonExpr(ir, runtime),
        retry: runtime.retry,
        serverUrls: runtime.serverUrl === false ? undefined : serverUrls(service),
        jsonName: `${service.name}Json`,
        apiJson,
        auth,
        service,
        clientName: `${service.name}ApiClient`,
        sseGroups: service.groups.filter(sseGroup).map((group) => group.name),
        defaultsFn: `${camel(service.name)}Defaults`,
        apiVersion: apiVersionOf(ir, options, service),
      },
    });
  }
  return files;
}
