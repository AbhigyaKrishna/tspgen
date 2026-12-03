import type { FileSpec } from "@abhigyakrishna/tspgen-core";
import { pyString, validPackage, versionedPackage } from "./naming.js";
import { NoTarget, type Program } from "@typespec/compiler";
import { reportDiagnostic } from "./lib.js";
import type { PyGroup, PyIR, PyOperation, PyParam, PyPathPiece } from "./transform/index.js";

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
  const modules = ["_runtime as _rt", "api as _api", "models as _m", ...(ir.hasOperations ? ["operations as _ops"] : [])];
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
  const type = body.kind === "jsonl" || body.kind === "raw-bytes" || body.kind === "raw-text"
    ? `_t.Iterator[${body.annotation}] | _t.AsyncIterator[${body.annotation}]` : body.annotation;
  return body.optional ? `${type} | None = None` : type;
}

/** Return annotation of a service method: the success value, or a `Reply` choosing status and headers. */
export function serviceReturn(op: PyOperation): string {
  if (op.webSocket) return "None";
  if (op.stream) return `_t.Iterable[${op.successAnnotation}] | _t.AsyncIterable[${op.successAnnotation}] | _api.Reply[_t.Any]`;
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
export function packageFiles(pkg: { name: string; path: string }, title: string, exports: string[], pyTyped: boolean): FileSpec[] {
  return [
    { path: `${pkg.path}/__init__.py`, template: "python/file", data: { body: "python/init", title, imports: exports } },
    ...(pyTyped ? [{ path: `${pkg.path}/py.typed`, template: "python/empty", data: {} }] : []),
  ];
}

/** Group class names of every service (a server or client exposes all groups). */
export function groupsOf(ir: PyIR) {
  return ir.services.flatMap((s) => s.groups);
}


/** One server route of an operation: literal text and parameters (`catchAll`: a trailing reserved `{+path}`). */
export type RoutePiece = { kind: "literal"; text: string } | { kind: "param"; text: string; catchAll: boolean };

/**
 * The server routes of an operation: one per combination of present optional parameters, reserved expansions and
 * exploded path segments as catch-alls. Throws for fragments, which clients do not send.
 */
export function routeVariants(op: PyOperation): RoutePiece[][] | string {
  let variants: RoutePiece[][] = [[]];
  const add = (pieces: RoutePiece[]) => { variants = variants.map((v) => [...v, ...pieces]); };
  op.pieces.forEach((piece) => {
    if (piece.kind === "literal") return add([{ kind: "literal", text: piece.text }]);
    const op_ = piece.operator ?? "";
    if (op_ === "#") throw new Error(`path expression '{#${piece.wire ?? piece.text}}'`);
    const param: RoutePiece = { kind: "param", text: piece.text, catchAll: op_ === "+" || (op_ === "/" && piece.exploded !== undefined) };
    // What the client writes before the value (see `OperationSpec.url_path`).
    const prefix = op_ === ";" ? (piece.exploded === "record" ? ";" : `;${piece.wire ?? piece.text}=`)
      : op_ === "/" || op_ === "." ? op_ : piece.continued ? "," : "";
    const present: RoutePiece[] = prefix ? [{ kind: "literal", text: prefix }, param] : [param];
    if (!piece.optional) return add(present);
    variants = variants.flatMap((v) => [[...v, ...present], v]);
  });
  // Merge literals and drop doubled or trailing slashes left by absent optional segments.
  return variants.map((v) => {
    const merged: RoutePiece[] = [];
    for (const piece of v) {
      const prev = merged[merged.length - 1];
      if (piece.kind === "literal" && prev?.kind === "literal") prev.text += piece.text;
      else merged.push({ ...piece });
    }
    for (const piece of merged) if (piece.kind === "literal") piece.text = piece.text.replace(/\/{2,}/g, "/");
    if (merged.length === 0) merged.push({ kind: "literal", text: "/" });
    return merged;
  });
}

function safeVariants(op: PyOperation): RoutePiece[][] | string {
  try {
    return routeVariants(op);
  } catch (error) {
    return (error as Error).message;
  }
}

/** Path segments of a route, ranked 0 (literal), 1 (literal with a parameter) or 2 (a whole parameter); 3 catch-all. */
function segmentRanks(pieces: RoutePiece[]): { text: string; rank: number }[] {
  const segments: { text: string; literal: boolean; param: boolean; catchAll: boolean }[] = [{ text: "", literal: false, param: false, catchAll: false }];
  for (const piece of pieces) {
    if (piece.kind === "param") {
      const last = segments[segments.length - 1]!;
      last.text += "{}";
      last.param = true;
      last.catchAll ||= piece.catchAll;
      continue;
    }
    piece.text.split("/").forEach((chunk, i) => {
      if (i > 0) segments.push({ text: "", literal: false, param: false, catchAll: false });
      const last = segments[segments.length - 1]!;
      last.text += chunk;
      if (chunk) last.literal = true;
    });
  }
  return segments.filter((s) => s.text !== "").map((s) => ({ text: s.text, rank: s.catchAll ? 3 : !s.param ? 0 : s.literal ? 1 : 2 }));
}

/**
 * Compares routes for routers that try them in order (Starlette, Django): at the first segment where two routes
 * differ, a literal sorts before a partial parameter, a whole-segment parameter, then a catch-all; otherwise longer
 * routes first. `/pets/failure` thus precedes `/pets/{id}`.
 */
export function compareRoutes(a: RoutePiece[], b: RoutePiece[]): number {
  const x = segmentRanks(a);
  const y = segmentRanks(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i]!.text === y[i]!.text && x[i]!.rank === y[i]!.rank) continue;
    const diff = x[i]!.rank - y[i]!.rank;
    if (diff !== 0) return diff;
    // Of two partly literal segments, the longer literal start (then the longer segment) is the more specific.
    if (x[i]!.rank === 1) {
      const longer = y[i]!.text.indexOf("{}") - x[i]!.text.indexOf("{}") || y[i]!.text.length - x[i]!.text.length;
      if (longer !== 0) return longer;
    }
    break;
  }
  const catchAll = (s: { rank: number }[]) => (s.some((r) => r.rank === 3) ? 1 : 0);
  return catchAll(x) - catchAll(y) || y.length - x.length;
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
          reportDiagnostic(program, { code: "unsupported-server-route", format: { target, id: op.id, reason: reason ?? "" }, target: NoTarget });
          continue;
        }
        variants.forEach((route, variant) => all.push({ group, op, authTable: service.authTable, route, variant }));
      }
    }
  }
  return all.map((entry, index) => ({ entry, index }))
    .sort((a, b) => compareRoutes(a.entry.route, b.entry.route) || a.index - b.index)
    .map(({ entry }) => entry);
}

/** Routes of one HTTP method and path shape; several are dispatched by media type. */
export type RouteSet = ServerRoute[];

function shapeKey(entry: ServerRoute): string {
  return `${entry.op.webSocket ? "ws" : entry.op.verb} ${entry.route.map((p) => (p.kind === "literal" ? p.text : p.catchAll ? "{*}" : "{}")).join("")}`;
}

function media(type: string | null): string {
  return type === null ? "" : type.split(";")[0]!.trim().toLowerCase();
}

function disjoint(a: (string | null)[], b: (string | null)[]): boolean {
  const left = new Set(a.map(media));
  return !b.some((type) => left.has(media(type)));
}

/** Whether the request's Content-Type or Accept header tells two operations apart. */
function distinguishable(a: PyOperation, b: PyOperation): boolean {
  if (disjoint(a.consumes ?? [null], b.consumes ?? [null])) return true;
  return a.produces.length > 0 && b.produces.length > 0 && disjoint(a.produces, b.produces);
}

/**
 * Groups routes (ordered by `orderedRoutes`) sharing a method and path shape. An operation no header tells apart
 * from an earlier one is reported (`unsupported-server-route`) and dropped.
 */
export function routeSets(routes: ServerRoute[], program: Program, target: string): RouteSet[] {
  const sets = new Map<string, RouteSet>();
  const reported = new Set<string>();
  for (const entry of routes) {
    const key = shapeKey(entry);
    const set = sets.get(key);
    if (!set) {
      sets.set(key, [entry]);
      continue;
    }
    // Another variant of an operation already served here.
    if (set.some((other) => other.op === entry.op)) continue;
    const clash = entry.op.webSocket ? set[0] : set.find((other) => !distinguishable(other.op, entry.op));
    if (!clash) {
      set.push(entry);
    } else if (!reported.has(entry.op.id)) {
      reported.add(entry.op.id);
      reportDiagnostic(program, {
        code: "unsupported-server-route",
        format: { target, id: entry.op.id, reason: `it shares its method and path with '${clash.op.id}' and no Accept or Content-Type tells them apart` },
        target: NoTarget,
      });
    }
  }
  return [...sets.values()];
}

/** Python tuple expressions of the media types `_api.negotiate` chooses by. */
export function negotiated(op: PyOperation): { consumes: string; produces: string } {
  const tuple = (values: (string | null)[]) => `(${values.map((v) => `${v === null ? "None" : pyString(v)},`).join(" ")})`;
  return { consumes: tuple(op.consumes ?? [null]), produces: tuple(op.produces) };
}

/** The API version constant of a service, when the service is versioned and the target sends/validates it. */
export function apiVersionOf(ir: PyIR, serviceId: string): string | undefined {
  return ir.apiVersions.find((v) => v.serviceId === serviceId)?.name;
}
