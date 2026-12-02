import type { FileSpec, TargetContext } from "@abhigyakrishna/tspgen-core";
import { checkHTTPConfiguration, operationUnits, type OperationUnit } from "../http.js";
import { httpModuleFile } from "../http/files.js";
import { wireOptions, type GoServerOptions, type GoWireOptions } from "../options.js";
import { goSourceFile, type GoSourceSection } from "../source.js";
import { goOperations, type GoIR } from "../transform.js";
import { referencesModels } from "../http/operations.js";
import { serverOperationPlan, type GoServerOperation } from "./operations.js";
import { authSchemes, operationApiVersion, WEBSOCKET_GO_VERSION, WEBSOCKET_MODULE, type GoAuthScheme } from "../http/auth.js";
import { atLeastGo } from "../version.js";
import { GO_LIBRARIES, OPENTELEMETRY_GO_VERSION, OTELHTTP_IMPORT } from "../libraries.js";
import type { GoOperation } from "../transform/model.js";
import { serverRoutes } from "./routes.js";
import type { GoServerTransport } from "./transport.js";

const DEFAULT_MAX_BODY_SIZE = 1024 * 1024;
const RUNTIME_NAMES = [
  "HTTPError", "NewHandler", "RegisterRoutes", "rejectHTTP", "writeHTTPJSON", "isNil", "serviceHTTPError",
  "readHTTPJSON", "Option", "File", "SSEMessage", "LastEventID",
  "WithoutAPIVersionValidation", "WithWebSocketOptions",
];

function serverConfiguration(ir: GoIR, ctx: TargetContext, options: GoServerOptions, transport: GoServerTransport, operations: GoOperation[]) {
  const packageName = options.package ?? "server";
  const usesWebSockets = operations.some((op) => op.webSocket);
  const opentelemetry = ctx.features.values.opentelemetry === true;
  const minimum = [transport.minimumVersion, ...(usesWebSockets ? [WEBSOCKET_GO_VERSION] : []), ...(opentelemetry ? [OPENTELEMETRY_GO_VERSION] : [])]
    .reduce((highest, version) => atLeastGo(version, highest) ? version : highest);
  const version = checkHTTPConfiguration(ir, ctx, options, packageName, minimum);
  for (const dependency of transport.dependencies) {
    if (options.module === dependency) throw new Error(`The server module must differ from its dependency ${dependency}.`);
  }
  const service = options["service-name"] ?? "Service";
  const schemes = authSchemes(ir, operations);
  const bodies = operations.flatMap((op) => [op.body, ...op.successes.map((success) => success.body)]);
  const kinds = new Set(bodies.flatMap((body) => body ? [body.kind] : []));
  return {
    packageName, version, service, wire: wireOptions(ctx, ir), schemes, usesWebSockets, opentelemetry,
    features: {
      usesWebSockets,
      opentelemetry,
      apiVersion: operations.some((op) => operationApiVersion(op, ir, options["api-version"])),
      auth: { schemes },
      usesFiles: kinds.has("file") || kinds.has("multipart"),
      usesSSE: kinds.has("sse"),
      usesStreams: operations.some((op) => op.successes.some((success) => success.body && ["sse", "jsonl"].includes(success.body.kind))),
      usesRaw: operations.some((op) => op.successes.some((success) => success.body?.kind.startsWith("raw"))),
      usesJSONLinesRequests: operations.some((op) => op.body?.kind === "jsonl"),
    },
  };
}

function reserveServerIdentifiers(
  plans: GoServerOperation[], units: OperationUnit[], service: string, schemes: GoAuthScheme[], transport: GoServerTransport,
): void {
  const reserved = new Set([...RUNTIME_NAMES, ...transport.reservedNames]);
  const reserve = (name: string) => {
    if (reserved.has(name)) throw new Error(`Generated Go server identifier ${name} conflicts with another declaration.`);
    reserved.add(name);
  };
  reserve(service);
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

function serverOperationImports(plans: GoServerOperation[], context: ServerFileContext): string[] {
  const { ir, transport, opentelemetry } = context;
  const errors = plans.flatMap((op) => op.errors);
  return [
    "bytes", "context", "errors", "fmt", "io", "mime/multipart", "net/http", "strings", "github.com/coder/websocket",
    ...(opentelemetry ? [OTELHTTP_IMPORT] : []),
    ...transport.imports,
    ir.module,
    ...plans.flatMap((op) => op.imports),
    ...errors.flatMap((error) => error.imports),
  ];
}

function runtimeSections(
  ctx: TargetContext, options: GoServerOptions, service: string, wire: GoWireOptions, transport: GoServerTransport,
  features: Record<string, unknown>,
): GoSourceSection[] {
  const runtime = {
    ...features,
    service, wire,
    handler: ctx.features.values.handler === true,
    errorBody: options["error-body"] ?? "json",
    maxBodySize: options["max-body-size"] ?? DEFAULT_MAX_BODY_SIZE,
  };
  return [
    { template: "go/server/http-runtime", data: runtime },
    { template: transport.runtimeTemplate, data: runtime },
  ];
}

function groupedOperationFiles(
  units: OperationUnit[], plans: GoServerOperation[], service: string, context: ServerFileContext,
): FileSpec[] {
  return units.map((unit) => {
    const ids = new Set(unit.operations.map((op) => op.id));
    const operations = plans.filter((plan) => ids.has(plan.id));
    const contract = { operations, service: `${unit.name}${service}`, register: `Register${unit.name}Routes` };
    return goSourceFile(
      `server/${unit.file}_operations.go`,
      [operationSection(contract, context)],
      serverOperationImports(operations, context),
      context.ir,
      context.packageName,
    );
  });
}

/** Files of a Go server target: the shared server kit rendered for the target's router (`transport`). */
export function planServerFiles(ir: GoIR, ctx: TargetContext, transport: GoServerTransport): FileSpec[] {
  const options = ctx.options as unknown as GoServerOptions;
  const operations = goOperations(ctx.program, ir);
  const routes = serverRoutes(operations, ctx, transport);
  const { packageName, version, service, wire, schemes, features, usesWebSockets, opentelemetry } = serverConfiguration(ir, ctx, options, transport, operations);
  const fileContext: ServerFileContext = { ir, packageName, transport, wire, opentelemetry };
  const isGrouped = !!options.grouping && options.grouping !== "single-file";
  const units = isGrouped ? operationUnits(operations, ir, options.grouping) : [];
  const plans = routes.map((route) => serverOperationPlan(route, ir, ctx, options, transport, wire, schemes));
  reserveServerIdentifiers(plans, units, service, schemes, transport);
  const files: FileSpec[] = [];
  if (ctx.features.values["go-mod"]) {
    const requires = [
      ...(usesWebSockets ? [WEBSOCKET_MODULE] : []),
      ...(opentelemetry ? [GO_LIBRARIES[OTELHTTP_IMPORT]!] : []),
    ];
    files.push(httpModuleFile("server", ir, ctx, options, version, transport.moduleTemplate, requires));
  }
  const imports = [
    "bufio", "bytes", "context", "encoding/json", "errors", "fmt", "io", "mime", "mime/multipart", "net/http", "net/textproto", "reflect",
    "strconv", "strings", "github.com/coder/websocket", OTELHTTP_IMPORT, ir.module, ...transport.imports,
  ];
  const sections = runtimeSections(ctx, options, service, wire, transport, features);
  if (isGrouped) {
    const groups = units.map((unit) => ({ service: `${unit.name}${service}`, register: `Register${unit.name}Routes` }));
    sections.push({ template: "go/server/groups", data: { service, transport, groups } });
    files.push(...groupedOperationFiles(units, plans, service, fileContext));
  } else {
    sections.push(operationSection({ operations: plans, service, register: "RegisterRoutes" }, fileContext));
    imports.push(...serverOperationImports(plans, fileContext));
  }
  files.push(goSourceFile("server/server.go", sections, imports, ir, packageName));
  if (ctx.program.hasError()) throw new Error("Cannot generate Go server; see the reported diagnostics.");
  return files;
}
