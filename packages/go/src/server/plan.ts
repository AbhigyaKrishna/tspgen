import type { FileSpec, TargetContext } from "@abhigyakrishna/tspgen-core";
import { checkHTTPConfiguration, httpTargetOptions, operationUnits, type OperationUnit } from "../http.js";
import {
  authSchemes,
  operationApiVersion,
  WEBSOCKET_GO_VERSION,
  WEBSOCKET_MODULE,
  type GoAuthScheme,
} from "../http/auth.js";
import { httpModuleFile, readmeFile } from "../http/files.js";
import { GO_LIBRARIES, OPENTELEMETRY_GO_VERSION, OTELHTTP_IMPORT } from "../libraries.js";
import { wireOptions, type GoServerOptions, type GoWireOptions } from "../options.js";
import { goSourceFile, type GoSourceSection } from "../source.js";
import { goOperations, type GoIR } from "../transform.js";
import type { GoOperation } from "../transform/model.js";
import { atLeastGo } from "../version.js";
import { serverDocs } from "./docs.js";
import { dispatchLines } from "./handler.js";
import { mockMethods } from "./mocks.js";
import { serverOperationPlan, type GoServerOperation } from "./operations.js";
import { serverRoutes } from "./routes.js";
import type { GoServerTransport } from "./transport.js";

const DEFAULT_MAX_BODY_SIZE = 1024 * 1024;
const RUNTIME_NAMES = [
  "HTTPError",
  "NewHandler",
  "RegisterRoutes",
  "rejectHTTP",
  "writeHTTPJSON",
  "isNil",
  "serviceHTTPError",
  "readHTTPJSON",
  "Option",
  "File",
  "SSEMessage",
  "LastEventID",
  "WithoutAPIVersionValidation",
  "WithWebSocketOptions",
];

function serverConfiguration(
  ir: GoIR,
  ctx: TargetContext,
  options: GoServerOptions,
  transport: GoServerTransport,
  operations: GoOperation[],
) {
  const packageName = options.package ?? "server";
  const usesWebSockets = operations.some((op) => op.webSocket);
  const opentelemetry = ctx.features.values.opentelemetry;
  const minimum = [
    transport.minimumVersion,
    ...(usesWebSockets ? [WEBSOCKET_GO_VERSION] : []),
    ...(opentelemetry ? [OPENTELEMETRY_GO_VERSION] : []),
  ].reduce((highest, version) => (atLeastGo(version, highest) ? version : highest));
  const version = checkHTTPConfiguration(ir, ctx, options, packageName, minimum);
  for (const dependency of transport.dependencies) {
    if (options.module === dependency)
      throw new Error(`The server module must differ from its dependency ${dependency}.`);
  }
  const service = options["service-name"] ?? "Service";
  const schemes = authSchemes(ir, operations);
  const bodies = operations.flatMap((op) => [op.body, ...op.successes.map((success) => success.body)]);
  const kinds = new Set(bodies.flatMap((body) => (body ? [body.kind] : [])));
  return {
    packageName,
    version,
    service,
    wire: wireOptions(ctx, ir),
    schemes,
    usesWebSockets,
    opentelemetry,
    features: {
      usesWebSockets,
      opentelemetry,
      xml: ir.xml,
      apiVersion: operations.some((op) => operationApiVersion(op, ir, options["api-version"])),
      auth: { schemes },
      usesFiles: kinds.has("file") || kinds.has("multipart"),
      usesSSE: kinds.has("sse"),
      usesStreams: operations.some((op) =>
        op.successes.some((success) => success.body && ["sse", "jsonl"].includes(success.body.kind)),
      ),
      usesRaw: operations.some((op) => op.successes.some((success) => success.body?.kind.startsWith("raw"))),
      usesJSONLinesRequests: operations.some((op) => op.body?.kind === "jsonl"),
    },
  };
}

function reserveServerIdentifiers(
  plans: GoServerOperation[],
  units: OperationUnit[],
  service: string,
  schemes: GoAuthScheme[],
  transport: GoServerTransport,
  mocks: boolean,
  docs: boolean,
): void {
  const reserved = new Set([...RUNTIME_NAMES, ...transport.reservedNames]);
  const reserve = (name: string) => {
    if (reserved.has(name))
      throw new Error(`Generated Go server identifier ${name} conflicts with another declaration.`);
    reserved.add(name);
  };
  reserve(service);
  if (mocks) reserve("MockService");
  if (docs) reserve("RegisterDocs");
  for (const scheme of schemes) reserve(`With${scheme.field}`);
  for (const plan of plans.filter((item) => item.primary)) {
    reserve(plan.request.name);
    if (plan.response) reserve(plan.response.name);
    for (const form of plan.forms) reserve(form.name);
    for (const event of plan.events) reserve(event.name);
    for (const error of plan.errors) reserve(error.name);
  }
  for (const unit of units) {
    reserve(`${unit.name}${service}`);
    reserve(`Register${unit.name}Routes`);
  }
}

interface ServerFileContext {
  ir: GoIR;
  opentelemetry: boolean;
  packageName: string;
  transport: GoServerTransport;
  wire: GoWireOptions;
}

interface ServerOperationUnit {
  operations: GoServerOperation[];
  /** Registered routes; a shared route is registered once, with the first of its operations. */
  routes: GoServerOperation[];
  /** Type of Register's service argument, when shared routes call other groups' methods. */
  registerService?: string;
  service: string;
  register: string;
}

function operationSection(unit: ServerOperationUnit, context: ServerFileContext): GoSourceSection {
  return {
    template: "go/server/operations",
    data: {
      ...unit,
      errors: unit.operations.filter((op) => op.primary).flatMap((op) => op.errors),
      role: "server",
      transport: context.transport,
      wire: context.wire,
      opentelemetry: context.opentelemetry,
    },
  };
}

/** Registrations in order: shared routes merge into one dispatching route. */
function registrations(
  plans: GoServerOperation[],
  transport: GoServerTransport,
): { route: GoServerOperation; members: GoServerOperation[] }[] {
  const byRoute = new Map<string, GoServerOperation[]>();
  for (const plan of plans) byRoute.set(plan.route, [...(byRoute.get(plan.route) ?? []), plan]);
  return [...byRoute.values()].map((members) => ({
    route: members.length === 1 ? members[0] : { ...members[0], handler: dispatchLines(members, transport).join("\n") },
    members,
  }));
}

function serverOperationImports(plans: GoServerOperation[], context: ServerFileContext): string[] {
  const { ir, transport, opentelemetry } = context;
  const errors = plans.flatMap((op) => op.errors);
  return [
    "bytes",
    "context",
    "errors",
    "fmt",
    "io",
    "mime/multipart",
    "net/http",
    "net/url",
    "strings",
    "github.com/coder/websocket",
    ...(opentelemetry ? [OTELHTTP_IMPORT] : []),
    ...transport.imports,
    ir.module,
    ...plans.flatMap((op) => op.imports),
    ...errors.flatMap((error) => error.imports),
  ];
}

function runtimeSections(
  ctx: TargetContext,
  options: GoServerOptions,
  service: string,
  wire: GoWireOptions,
  transport: GoServerTransport,
  features: Record<string, unknown>,
): GoSourceSection[] {
  const runtime = {
    ...features,
    service,
    wire,
    handler: ctx.features.values.handler,
    errorBody: options["error-body"] ?? "json",
    maxBodySize: options["max-body-size"] ?? DEFAULT_MAX_BODY_SIZE,
  };
  return [
    { template: "go/server/http-runtime", data: runtime },
    { template: transport.runtimeTemplate, data: runtime },
  ];
}

function groupedOperationFiles(
  units: OperationUnit[],
  plans: GoServerOperation[],
  service: string,
  context: ServerFileContext,
): FileSpec[] {
  const registered = registrations(plans, context.transport);
  const unitService = (plan: GoServerOperation) =>
    `${units.find((unit) => unit.operations.some((op) => op.id === plan.id))!.name}${service}`;
  return units.map((unit) => {
    const ids = new Set(unit.operations.map((op) => op.id));
    const operations = plans.filter((plan) => ids.has(plan.id));
    const own = registered.filter((item) => ids.has(item.route.id));
    const services = [...new Set([`${unit.name}${service}`, ...own.flatMap((item) => item.members.map(unitService))])];
    const contract: ServerOperationUnit = {
      operations,
      routes: own.map((item) => item.route),
      service: `${unit.name}${service}`,
      register: `Register${unit.name}Routes`,
      ...(services.length > 1 ? { registerService: `interface {\n${services.join("\n")}\n}` } : {}),
    };
    return goSourceFile(
      `server/${unit.file}_operations.go`,
      [operationSection(contract, context)],
      serverOperationImports([...operations, ...own.flatMap((item) => item.members)], context),
      context.ir,
      context.packageName,
    );
  });
}

/** Files of a Go server target: the shared server kit rendered for the target's router (`transport`). */
export function planServerFiles(ir: GoIR, ctx: TargetContext, transport: GoServerTransport): FileSpec[] {
  const options = httpTargetOptions(ctx, "server") as GoServerOptions;
  const routes = serverRoutes(goOperations(ctx.program, ir), ctx, transport);
  const routed = new Set(routes.map((route) => route.op));
  const operations = goOperations(ctx.program, ir).filter((op) => routed.has(op));
  const { packageName, version, service, wire, schemes, features, usesWebSockets, opentelemetry } = serverConfiguration(
    ir,
    ctx,
    options,
    transport,
    operations,
  );
  const fileContext: ServerFileContext = { ir, packageName, transport, wire, opentelemetry };
  const isGrouped = !!options.grouping && options.grouping !== "single-file";
  const units = isGrouped ? operationUnits(operations, ir, options.grouping) : [];
  const plans = routes.map((route) => serverOperationPlan(route, ir, ctx, options, transport, wire, schemes));
  const mocks = ctx.features.values.mocks;
  reserveServerIdentifiers(plans, units, service, schemes, transport, mocks, ctx.features.values["swagger-ui"]);
  const files: FileSpec[] = [];
  if (ctx.features.values["go-mod"]) {
    const requires = [
      ...(usesWebSockets ? [WEBSOCKET_MODULE] : []),
      ...(opentelemetry ? [GO_LIBRARIES[OTELHTTP_IMPORT]] : []),
    ];
    files.push(httpModuleFile("server", ir, ctx, options, version, transport.moduleTemplate, requires));
  }
  const imports = [
    "bufio",
    "bytes",
    "context",
    "encoding/json",
    "errors",
    "fmt",
    "io",
    "mime",
    "mime/multipart",
    "net/http",
    "net/textproto",
    "net/url",
    "os",
    "path/filepath",
    "reflect",
    "regexp",
    "strconv",
    "strings",
    "sync",
    "github.com/coder/websocket",
    OTELHTTP_IMPORT,
    ir.module,
    ...transport.imports,
  ];
  const docs = ctx.features.values["swagger-ui"] ? serverDocs(options, ir, routes, transport) : undefined;
  const sections = runtimeSections(ctx, options, service, wire, transport, {
    ...features,
    sharedRoutes: routes.some((route) => route.sharedMedia),
    segments: routes.some((route) => route.matchers.size),
    docs,
  });
  if (isGrouped) {
    const groups = units.map((unit) => ({ service: `${unit.name}${service}`, register: `Register${unit.name}Routes` }));
    sections.push({ template: "go/server/groups", data: { service, transport, groups } });
    files.push(...groupedOperationFiles(units, plans, service, fileContext));
  } else {
    sections.push(
      operationSection(
        {
          operations: plans,
          routes: registrations(plans, transport).map((item) => item.route),
          service,
          register: "RegisterRoutes",
        },
        fileContext,
      ),
    );
    imports.push(...serverOperationImports(plans, fileContext));
  }
  files.push(goSourceFile("server/server.go", sections, imports, ir, packageName));
  const handler = ctx.features.values.handler;
  if (mocks) {
    const section = {
      template: "go/server/mocks",
      data: { service, methods: mockMethods(plans, operations, ir, ctx) },
    };
    files.push(
      goSourceFile(
        "server/mocks.go",
        [section],
        [...imports, ...serverOperationImports(plans, fileContext)],
        ir,
        packageName,
      ),
    );
    if (handler) {
      const mainImports = ["context", "flag", "log", "net/http"].map((path) => ({ path, alias: "" }));
      files.push({
        path: "server/cmd/mockserver/main.go",
        template: "go/file",
        data: {
          package: "main",
          imports: [...mainImports, { path: options.module, alias: "server" }],
          sections: [{ template: "go/server/mock-main", data: { schemes } }],
        },
      });
    }
  }
  if (ctx.features.values["package-files"]) {
    const usage = [
      `import server "${options.module}"`,
      "",
      handler
        ? `log.Fatal(http.ListenAndServe(":8080", server.NewHandler(service)))`
        : "server.RegisterRoutes(router, service)",
    ];
    files.push(readmeFile("server", options.module, "server", options.module, usage.join("\n")));
  }
  if (ctx.program.hasError()) throw new Error("Cannot generate Go server; see the reported diagnostics.");
  return files;
}
