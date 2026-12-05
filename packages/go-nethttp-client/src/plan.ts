import { pagingStrategy, statusRank, type FileSpec, type TargetContext } from "@abhigyakrishna/tspgen-core";
import {
  atLeastGo,
  authSchemes,
  checkHTTPConfiguration,
  GO_LIBRARIES,
  OPENTELEMETRY_GO_VERSION,
  OTELHTTP_IMPORT,
  WEBSOCKET_GO_VERSION,
  WEBSOCKET_MODULE,
  goOperations,
  goSourceFile,
  httpModuleFile,
  httpTargetOptions,
  readmeFile,
  httpOperationPlan,
  matchesStatus,
  MINIMUM_GO_VERSION,
  operationApiVersion,
  operationUnits,
  requestName,
  wireOptions,
  type GoIR,
  type GoOperation,
  type GoSourceSection,
} from "@abhigyakrishna/tspgen-go";
import { booleanHead, clientMethod, requestBuilder, type ClientMethodContext } from "./method.js";
import type { GoClientOptions } from "./options.js";
import { pagingMethods } from "./paging.js";
import {
  conditionMethods,
  mergePatch,
  NULL_PROPERTIES,
  repeatabilityLines,
  usesRepeatability,
} from "./request-helpers.js";
import { serverURLNames, serverURLs } from "./server-url.js";

const DEFAULT_MAX_RESPONSE_SIZE = 1024 * 1024;
const CLIENT_FIELDS = ["BaseURL", "HTTPClient", "APIVersion", "CustomAuth", "OnUnauthorized", "SSEReconnect", "Retry"];
const RUNTIME_NAMES = [
  "HTTPError",
  "TokenSource",
  "StaticToken",
  "BasicCredentials",
  "StaticBasic",
  "File",
  "Stream",
  "SSEMessage",
  "SSEReconnect",
];

type ReserveName = (identifier: string) => void;

function clientConfiguration(ir: GoIR, ctx: TargetContext, options: GoClientOptions, operations: GoOperation[]) {
  const packageName = options.package ?? "client";
  const usesWebSockets = operations.some((op) => op.webSocket);
  const opentelemetry = ctx.features.values.opentelemetry;
  const minimum = opentelemetry ? OPENTELEMETRY_GO_VERSION : usesWebSockets ? WEBSOCKET_GO_VERSION : MINIMUM_GO_VERSION;
  const version = checkHTTPConfiguration(ir, ctx, options, packageName, minimum);
  const name = options["client-name"] ?? "Client";
  const usesGenericMethods = ctx.features.values["generic-methods"];
  const hasConstructor = ctx.features.values["client-constructor"];
  if (usesGenericMethods && !atLeastGo(version, "1.27")) {
    throw new Error("features.generic-methods requires Go 1.27 or newer; set go-version to at least 1.27.");
  }
  const schemes = authSchemes(ir, operations, CLIENT_FIELDS);
  const bodies = operations.flatMap((op) => [op.body, ...op.successes.map((success) => success.body)]);
  const kinds = new Set(bodies.flatMap((body) => (body ? [body.kind] : [])));
  return {
    packageName,
    version,
    name,
    usesGenericMethods,
    hasConstructor,
    wire: wireOptions(ctx, ir),
    timeout: options["timeout-ms"] ?? 0,
    maxResponseSize: options["max-response-size"] ?? DEFAULT_MAX_RESPONSE_SIZE,
    apiVersion: operations.some((op) => operationApiVersion(op, ir, options["api-version"])),
    auth: {
      schemes: schemes
        .filter((scheme) => scheme.kind !== "custom")
        .map((scheme) => ({
          ...scheme,
          goType: scheme.kind === "basic" ? "BasicCredentials" : "TokenSource",
        })),
      customIds: schemes.filter((scheme) => scheme.kind === "custom").map((scheme) => scheme.id),
      custom: schemes.some((scheme) => scheme.kind === "custom"),
      usesToken: schemes.some((scheme) => scheme.kind === "bearer" || scheme.kind === "apiKey"),
      usesBasic: schemes.some((scheme) => scheme.kind === "basic"),
    },
    retry: ctx.features.values.retry,
    servers: !ctx.features.values["server-url"] ? [] : serverURLs(ir),
    pageLinks: ctx.features.values["page-links"],
    headAsBoolean: ctx.features.values["head-as-boolean"],
    usesPageHelpers: ctx.features.values["page-links"] && operations.some(hasPageLinks),
    requestHelpers: ctx.features.values["request-helpers"],
    usesRepeatability: ctx.features.values["request-helpers"] && operations.some(usesRepeatability),
    usesPathExpansion: operations.some((op) =>
      op.params.some(
        (param) => param.location === "path" && (param.type.kind === "array" || param.type.kind === "map"),
      ),
    ),
    usesMergePatch:
      ctx.features.values["request-helpers"] &&
      operations.some((op) => op.body?.kind === "json" && mergePatch(op.body.contentTypes[0])),
    usesWebSockets,
    opentelemetry,
    usesFiles: kinds.has("file") || kinds.has("multipart"),
    usesSSE: kinds.has("sse"),
    usesJSONLines: operations.some((op) => op.successes.some((success) => success.body?.kind === "jsonl")),
    usesStreams: operations.some((op) =>
      op.successes.some((success) => success.body && ["sse", "jsonl"].includes(success.body.kind)),
    ),
    usesPagingLinks: operations.some(
      (op) =>
        op.paging && (pagingStrategy(op.paging) === "link" || (ctx.features.values["page-links"] && hasPageLinks(op))),
    ),
  };
}

function hasPageLinks(op: GoOperation): boolean {
  return Boolean(op.paging?.prevLink ?? op.paging?.firstLink ?? op.paging?.lastLink);
}

type ClientConfiguration = ReturnType<typeof clientConfiguration>;

function clientIdentifiers(
  operations: GoOperation[],
  options: GoClientOptions,
  config: ClientConfiguration,
): ReserveName {
  const reserved = new Set(RUNTIME_NAMES);
  const reserve: ReserveName = (identifier) => {
    if (reserved.has(identifier))
      throw new Error(`Generated Go client identifier ${identifier} conflicts with another declaration.`);
    reserved.add(identifier);
  };
  reserve(config.name);
  if (config.hasConstructor) reserve(`New${config.name}`);
  for (const name of serverURLNames(config.servers, config.name)) reserve(name);
  if (config.retry) reserve("RetryPolicy");
  if (config.usesPageHelpers) reserve("ErrNoPage");
  const members = new Set([
    ...CLIENT_FIELDS.filter((field) => field !== "Retry" || config.retry),
    ...config.auth.schemes.map((scheme) => scheme.field),
    ...(config.usesGenericMethods ? ["Do"] : []),
  ]);
  for (const op of operations) {
    if (members.has(op.name)) throw new Error(`Operation ${op.name} conflicts with the client runtime.`);
    reserve(requestName(op, options));
  }
  return reserve;
}

function clientOperation(
  op: GoOperation,
  ir: GoIR,
  ctx: TargetContext,
  options: GoClientOptions,
  config: ClientConfiguration,
) {
  const plan = httpOperationPlan(op, ir, ctx, options, "client");
  const errors = [...plan.errors].toSorted(
    (a, b) => statusRank(a.response.statusCodes) - statusRank(b.response.statusCodes),
  );
  const version = operationApiVersion(op, ir, options["api-version"]);
  const patch = config.requestHelpers && plan.body?.kind === "json" && mergePatch(plan.body.contentType);
  if (patch) plan.request.fields.push(NULL_PROPERTIES);
  const methodContext: ClientMethodContext = {
    client: config.name,
    wire: config.wire,
    maxResponseSize: config.maxResponseSize,
    usesGenericMethods: config.usesGenericMethods,
    ...(version ? { apiVersion: { in: version.in, name: version.name, constant: JSON.stringify(version.value) } } : {}),
    ...(op.auth ? { auth: op.auth.options } : {}),
    headAsBoolean: config.headAsBoolean,
    pageLinks: config.pageLinks,
    prepare: config.requestHelpers ? repeatabilityLines(op, plan) : [],
    mergePatch: patch,
  };
  const operation = {
    ...plan,
    ...(booleanHead(plan, methodContext) ? { response: undefined, responseType: undefined } : {}),
    errors: errors.map((error) => ({ ...error, condition: matchesStatus(error, "rawError.StatusCode") })),
  };
  const paging = pagingMethods(op, operation, ir, config.name, methodContext);
  return {
    ...operation,
    code: [
      ...(config.requestHelpers ? conditionMethods(op, plan) : []),
      ...requestBuilder(operation, methodContext),
      "",
      ...clientMethod(operation, methodContext),
      ...(paging ? ["", ...paging.lines] : []),
    ].join("\n"),
    pagingNames: paging ? [paging.pages, paging.items, ...(paging.link ? [paging.link] : []), ...paging.helpers] : [],
  };
}

interface ClientFileContext {
  ir: GoIR;
  ctx: TargetContext;
  options: GoClientOptions;
  config: ClientConfiguration;
  reserve: ReserveName;
}

const IMPORTS = [
  "bytes",
  "context",
  "errors",
  "fmt",
  "io",
  "mime",
  "net/http",
  "net/url",
  "reflect",
  "strconv",
  "strings",
  "time",
  "github.com/coder/websocket",
];

function clientOperationSection(operations: GoOperation[], context: ClientFileContext) {
  const { ir, ctx, options, config, reserve } = context;
  const plans = operations.map((op) => clientOperation(op, ir, ctx, options, config));
  const errors = plans.flatMap((op) => op.errors);
  const names = new Set(operations.map((op) => op.name));
  for (const name of plans.flatMap((op) => op.pagingNames)) {
    if (config.pageLinks && names.has(name))
      throw new Error(`Operation ${name} conflicts with a page helper (features.page-links).`);
  }
  for (const error of errors) reserve(error.name);
  for (const plan of plans) {
    for (const form of plan.forms) reserve(form.name);
    for (const event of plan.events) reserve(event.name);
    if (plan.response) reserve(plan.response.name);
  }
  const section: GoSourceSection = {
    template: "nethttp-client/operations",
    data: {
      operations: plans,
      errors,
      name: config.name,
      usesGenericMethods: config.usesGenericMethods,
      wire: config.wire,
      role: "client",
    },
  };
  const imports = [
    ...IMPORTS,
    "mime/multipart",
    ir.module,
    ...plans.flatMap((op) => op.imports),
    ...errors.flatMap((error) => error.imports),
  ];
  return { section, imports };
}

export function planClientFiles(ir: GoIR, ctx: TargetContext): FileSpec[] {
  const options = httpTargetOptions(ctx, "client") as GoClientOptions;
  const operations = goOperations(ctx.program, ir);
  const config = clientConfiguration(ir, ctx, options, operations);
  const reserve = clientIdentifiers(operations, options, config);
  const fileContext: ClientFileContext = { ir, ctx, options, config, reserve };
  const runtime: GoSourceSection = { template: "nethttp-client/runtime", data: config };
  const runtimeImports = [
    ...IMPORTS,
    "bufio",
    "encoding/json",
    "math/rand/v2",
    "net",
    "sort",
    "reflect",
    "strconv",
    "time",
    "mime/multipart",
    "net/textproto",
    OTELHTTP_IMPORT,
    ir.module,
  ];
  const files: FileSpec[] = [];
  if (ctx.features.values["go-mod"]) {
    const requires = [
      ...(config.usesWebSockets ? [WEBSOCKET_MODULE] : []),
      ...(config.opentelemetry ? [GO_LIBRARIES[OTELHTTP_IMPORT]] : []),
    ];
    files.push(httpModuleFile("client", ir, ctx, options, config.version, undefined, requires));
  }
  if (ctx.features.values["package-files"]) {
    const usage = [
      `import client "${options.module}"`,
      "",
      config.hasConstructor
        ? `api := client.New${config.name}(${config.servers[0]?.fallback !== undefined ? "client.DefaultBaseURL" : '"https://api.example.com"'})`
        : `api := &client.${config.name}{BaseURL: "https://api.example.com"}`,
      ...(operations[0] ? [`// api.${operations[0].name}(ctx, client.${requestName(operations[0], options)}{})`] : []),
    ];
    files.push(readmeFile("client", options.module, "client", options.module, usage.join("\n")));
  }
  if (!options.grouping || options.grouping === "single-file") {
    const all = clientOperationSection(operations, fileContext);
    files.push(
      goSourceFile(
        "client/client.go",
        [runtime, all.section],
        [...runtimeImports, ...all.imports],
        ir,
        config.packageName,
      ),
    );
  } else {
    files.push(goSourceFile("client/client.go", [runtime], runtimeImports, ir, config.packageName));
    for (const unit of operationUnits(operations, ir, options.grouping)) {
      const part = clientOperationSection(unit.operations, fileContext);
      files.push(
        goSourceFile(`client/${unit.file}_operations.go`, [part.section], part.imports, ir, config.packageName),
      );
    }
  }
  if (ctx.program.hasError()) throw new Error("Cannot generate Go client; see the reported diagnostics.");
  return files;
}
