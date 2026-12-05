import { NoTarget, type Program } from "@typespec/compiler";
import {
  compareRoutes,
  groupRouteSets,
  routeVariants as expandRouteVariants,
  sortRoutes,
  type FileSpec,
  type RoutePiece,
} from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic } from "./lib.js";
import { pyString, validPackage, versionedPackage } from "./naming.js";
import type { PyGroup, PyIR, PyOperation, PyParam } from "./transform/index.js";

/** JSON-schema property of a Python target's `package` option. */
export function packageOptionSchema(fallback: string): object {
  return {
    type: "string",
    default: fallback,
    description: "Import path of the generated package (dotted paths allowed); files go to the matching directory.",
  };
}

/** The target's package path, or throws (`target-failed`) for an invalid one. */
export function targetPackage(ir: PyIR, value: unknown, fallback: string): { name: string; path: string } {
  const name = versionedPackage(typeof value === "string" && value ? value : fallback, ir.allVersions);
  if (!validPackage(name)) throw new Error(`'${name}' is not a valid Python package import path`);
  if (name === ir.packageName) throw new Error(`package '${name}' is the models package`);
  return { name, path: name.split(".").join("/") };
}

/** Imports every target module starts with: typing helpers plus the models package's modules. */
export function targetImports(ir: PyIR): string[] {
  const modules = [
    "_runtime as _rt",
    "api as _api",
    "models as _m",
    ...(ir.hasOperations ? ["operations as _ops"] : []),
  ];
  return [
    "import datetime as _dt",
    "import decimal as _decimal",
    "import typing as _t",
    "import uuid as _uuid",
    "",
    "import annotated_types as _at",
    "import pydantic as _p",
    "",
    ...modules.map((m) => `from ${ir.packageName} import ${m}`),
  ];
}

/**
 * Keyword-only service arguments (after `ctx`): parameters and the body in declaration order, optional ones
 * defaulting to None.
 */
export function serviceArguments(op: PyOperation): string[] {
  const head = op.webSocket ? ["websocket: _t.Any"] : [];
  const args = op.params.map((p) => `${p.name}: ${p.optional ? `${p.annotation} | None = None` : p.annotation}`);
  if (op.body) args.push(`${op.body.name}: ${bodyArgument(op)}`);
  return [...head, ...args];
}

/** Service argument annotation of the request body (a stream of elements for streamed bodies). */
function bodyArgument(op: PyOperation): string {
  const body = op.body!;
  const type =
    body.kind === "jsonl" || body.kind === "raw-bytes" || body.kind === "raw-text"
      ? `_t.Iterator[${body.annotation}] | _t.AsyncIterator[${body.annotation}]`
      : body.annotation;
  return body.optional ? `${type} | None = None` : type;
}

/** Return annotation of a service method: the success value, or a `Reply` choosing status and headers. */
export function serviceReturn(op: PyOperation): string {
  if (op.webSocket) return "None";
  if (op.stream)
    return `_t.Iterable[${op.successAnnotation}] | _t.AsyncIterable[${op.successAnnotation}] | _api.Reply[_t.Any]`;
  return `${op.successAnnotation} | _api.Reply[_t.Any]`;
}

/** Parameters read from the request, by location. */
export function paramsAt(op: PyOperation, location: PyParam["location"]): PyParam[] {
  return op.params.filter((p) => p.location === location);
}

/** The shared `service.py`: one abstract class per operation group. */
export function serviceFile(ir: PyIR, pkgPath: string, asyncMethods: boolean): FileSpec {
  return {
    path: `${pkgPath}/service.py`,
    template: "python/file",
    data: { body: "python/server/service", services: ir.services, imports: targetImports(ir), async: asyncMethods },
  };
}

/** `__init__.py` and `py.typed` of a target package (parents of a dotted package stay namespace packages). */
export function packageFiles(
  pkg: { name: string; path: string },
  title: string,
  exports: string[],
  pyTyped: boolean,
): FileSpec[] {
  return [
    {
      path: `${pkg.path}/__init__.py`,
      template: "python/file",
      data: { body: "python/init", title, imports: exports },
    },
    ...(pyTyped ? [{ path: `${pkg.path}/py.typed`, template: "python/empty", data: {} }] : []),
  ];
}

/** Group class names of every service (a server or client exposes all groups). */
export function groupsOf(ir: PyIR) {
  return ir.services.flatMap((s) => s.groups);
}

export { compareRoutes, type RoutePiece };

/**
 * The server routes of an operation: one per combination of present optional parameters, reserved expansions and
 * exploded path segments as catch-alls. Throws for fragments, which clients do not send.
 */
export function routeVariants(op: PyOperation): RoutePiece[][] {
  return expandRouteVariants(op.pieces);
}

function safeVariants(op: PyOperation): RoutePiece[][] | string {
  try {
    return routeVariants(op);
  } catch (error) {
    return (error as Error).message;
  }
}

export interface ServerRoute {
  group: PyGroup;
  op: PyOperation;
  authTable: string;
  route: RoutePiece[];
  /** Index of the route among the operation's routes. */
  variant: number;
}

/**
 * Every routable operation route, most specific first (stable for equal routes). Operations a server cannot route
 * are reported (`unsupported-server-route`, warning) and skipped; `skip` adds target-specific reasons.
 */
export function orderedRoutes(
  ir: PyIR,
  program: Program,
  target: string,
  skip: (op: PyOperation) => string | undefined = () => undefined,
): ServerRoute[] {
  const all: ServerRoute[] = [];
  for (const service of ir.services) {
    for (const group of service.groups) {
      for (const op of group.operations) {
        const variants = safeVariants(op);
        const reason = typeof variants === "string" ? variants : skip(op);
        if (reason !== undefined || typeof variants === "string") {
          reportDiagnostic(program, {
            code: "unsupported-server-route",
            format: { target, id: op.id, reason: reason ?? "" },
            target: NoTarget,
          });
          continue;
        }
        variants.forEach((route, variant) => all.push({ group, op, authTable: service.authTable, route, variant }));
      }
    }
  }
  return sortRoutes(all);
}

/** Routes of one HTTP method and path shape; several are dispatched by media type. */
export type RouteSet = ServerRoute[];

/**
 * Groups routes (ordered by `orderedRoutes`) sharing a method and path shape. An operation no header tells apart
 * from an earlier one is reported (`unsupported-server-route`) and dropped.
 */
export function routeSets(routes: ServerRoute[], program: Program, target: string): RouteSet[] {
  return groupRouteSets(routes, (entry, clash) => {
    reportDiagnostic(program, {
      code: "unsupported-server-route",
      format: {
        target,
        id: entry.op.id,
        reason: `it shares its method and path with '${clash.op.id}' and no Accept or Content-Type tells them apart`,
      },
      target: NoTarget,
    });
  });
}

/** Python tuple expressions of the media types `_api.negotiate` chooses by. */
export function negotiated(op: PyOperation): { consumes: string; produces: string } {
  const tuple = (values: (string | null)[]) =>
    `(${values.map((v) => `${v === null ? "None" : pyString(v)},`).join(" ")})`;
  return { consumes: tuple(op.consumes ?? [null]), produces: tuple(op.produces) };
}

/** The API version constant of a service, when the service is versioned and the target sends/validates it. */
export function apiVersionOf(ir: PyIR, serviceId: string): string | undefined {
  return ir.apiVersions.find((v) => v.serviceId === serviceId)?.name;
}
