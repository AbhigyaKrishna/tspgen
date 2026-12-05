import {
  apiVersionOptionSchema,
  defineFeatures,
  type FileSpec,
} from "@abhigyakrishna/tspgen-core";
import { NoTarget, type Program } from "@typespec/compiler";
import { reportDiagnostic } from "./lib.js";
import { javaString, packagePath, validPackage, versionedPackage } from "./naming.js";
import { swaggerOptionSchemas } from "./swagger.js";
import type { JavaGroup, JavaIR, JavaOperation, JavaParam } from "./transform/index.js";

/** JSON-schema property of a Java target's `package` option. */
export function packageOptionSchema(fallback: string): object {
  return {
    type: "string",
    default: fallback,
    description: "Java package of the generated target classes (files go to the matching directory).",
  };
}

/** Shared server target features (`mocks`, `swagger-ui`, `opentelemetry`). */
export const javaServerFeatures = defineFeatures({
  mocks: {
    default: false,
    description: "Generate Mock<Group>Service implementations answering with sample values and MockAuthenticator.",
  },
  "swagger-ui": {
    default: false,
    description: "Serve a Swagger UI page and the OpenAPI document (options openapi-path, docs-route, openapi-route).",
  },
  opentelemetry: {
    default: false,
    description: "Record an OpenTelemetry server span per request using the global OpenTelemetry tracer and propagators (requires io.opentelemetry:opentelemetry-api).",
  },
});

/** Shared server target options schema properties. */
export function serverOptionsSchema(defaultSuffix: string) {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      package: packageOptionSchema(`generated.${defaultSuffix}`),
      "max-body-size": {
        type: "integer",
        minimum: 0,
        default: 1048576,
        description: "Maximum buffered request body size in bytes (0 for unlimited; bodies exceeding it answer 413).",
      },
      "api-version": apiVersionOptionSchema,
      ...swaggerOptionSchemas,
    },
  } as const;
}

/** Resolves a Java target's package, appending the version segment when `version: all` is active. */
export function targetPackage(ir: JavaIR, value: unknown, defaultSuffix: string): { name: string; path: string } {
  const baseModels = ir.allVersions ? ir.packageName.replace(/\.[^.]+$/, "") : ir.packageName;
  const stem = baseModels.endsWith(".models") ? baseModels.slice(0, -".models".length) : baseModels;
  const fallback = `${stem}.${defaultSuffix}`;
  const raw = typeof value === "string" && value.trim() ? value.trim() : fallback;
  const name = versionedPackage(raw, ir.allVersions);
  if (!validPackage(name)) throw new Error(`'${name}' is not a valid Java package name`);
  if (name === ir.packageName || name === ir.runtimePackage) {
    throw new Error(`package '${name}' conflicts with the models package`);
  }
  return { name, path: packagePath(name) };
}

/** Parameter list for a Java service method (after `RequestContext ctx`). */
export function serviceMethodParams(op: JavaOperation, ir: JavaIR, wsSessionType = "java.lang.Object"): { type: string; name: string }[] {
  const out: { type: string; name: string }[] = [{ type: `${ir.runtimePackage}.RequestContext`, name: "ctx" }];
  if (op.webSocket) out.push({ type: wsSessionType, name: "session" });
  for (const p of op.params) {
    out.push({ type: p.type, name: p.name });
  }
  if (op.body) {
    const b = op.body;
    let bodyType = b.type;
    if (b.kind === "jsonl" || b.kind === "raw-bytes" || b.kind === "raw-text") {
      bodyType = `${ir.runtimePackage}.ApiStream<${b.type}>`;
    }
    out.push({ type: bodyType, name: b.name });
  }
  return out;
}

/** Return type of a Java service method. */
export function serviceMethodReturn(op: JavaOperation, ir: JavaIR): string {
  if (op.webSocket) return "void";
  if (op.reply) return `${ir.runtimePackage}.Reply<${op.successType}>`;
  if (op.stream) return `java.lang.Iterable<${op.successType}>`;
  if (op.successType === "java.lang.Void") return "void";
  return op.successType;
}

/** Generates one `<Group>Service.java` interface file per operation group. */
export function serviceFiles(ir: JavaIR, pkg: { name: string; path: string }, wsSessionType = "java.lang.Object"): FileSpec[] {
  return ir.services.flatMap((service) =>
    service.groups.map((group): FileSpec => ({
      path: `${pkg.path}/${group.name}Service.java`,
      template: "java/file",
      data: {
        body: "java/server/service",
        packageName: pkg.name,
        ir,
        group,
        wsSessionType,
      },
    })),
  );
}

/** All operation groups across every service. */
export function groupsOf(ir: JavaIR): JavaGroup[] {
  return ir.services.flatMap((s) => s.groups);
}

/** Parameters read from the request by location. */
export function paramsAt(op: JavaOperation, location: JavaParam["location"]): JavaParam[] {
  return op.params.filter((p) => p.location === location);
}

/** One piece of an expanded server route. */
export type RoutePiece = { kind: "literal"; text: string } | { kind: "param"; text: string; wire: string; catchAll: boolean };

/**
 * Expands an operation's RFC 6570 path pieces into concrete server routes (one per optional-parameter combination).
 * Throws for `#fragment` expressions.
 */
export function routeVariants(op: JavaOperation): RoutePiece[][] {
  let variants: RoutePiece[][] = [[]];
  const add = (pieces: RoutePiece[]) => { variants = variants.map((v) => [...v, ...pieces]); };
  for (const piece of op.pieces) {
    if (piece.kind === "literal") {
      add([{ kind: "literal", text: piece.text }]);
      continue;
    }
    const op_ = piece.operator ?? "";
    if (op_ === "#") throw new Error(`path expression '{#${piece.wire ?? piece.text}}'`);
    const param: RoutePiece = {
      kind: "param",
      text: piece.text,
      wire: piece.wire ?? piece.text,
      catchAll: op_ === "+" || (op_ === "/" && piece.exploded !== undefined),
    };
    const prefix =
      op_ === ";"
        ? piece.exploded === "record"
          ? ";"
          : `;${piece.wire ?? piece.text}=`
        : op_ === "/" || op_ === "."
          ? op_
          : piece.continued
            ? ","
            : "";
    const present: RoutePiece[] = prefix ? [{ kind: "literal", text: prefix }, param] : [param];
    if (!piece.optional) add(present);
    else variants = variants.flatMap((v) => [[...v, ...present], v]);
  }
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

function segmentRanks(pieces: RoutePiece[]): { text: string; rank: number }[] {
  const segments: { text: string; literal: boolean; param: boolean; catchAll: boolean }[] = [
    { text: "", literal: false, param: false, catchAll: false },
  ];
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
  return segments.filter((s) => s.text !== "").map((s) => ({
    text: s.text,
    rank: s.catchAll ? 3 : !s.param ? 0 : s.literal ? 1 : 2,
  }));
}

export function compareRoutes(a: RoutePiece[], b: RoutePiece[]): number {
  const x = segmentRanks(a);
  const y = segmentRanks(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i]!.text === y[i]!.text && x[i]!.rank === y[i]!.rank) continue;
    const diff = x[i]!.rank - y[i]!.rank;
    if (diff !== 0) return diff;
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
  group: JavaGroup;
  op: JavaOperation;
  serviceId: string;
  authTable: string;
  route: RoutePiece[];
  variant: number;
}

export type RouteSet = ServerRoute[];

/** Returns every routable server route sorted most-specific first; skips unsupported routes with warning diagnostics. */
export function orderedRoutes(
  ir: JavaIR,
  program: Program,
  target: string,
  skip: (op: JavaOperation) => string | undefined = () => undefined,
): ServerRoute[] {
  const all: ServerRoute[] = [];
  for (const service of ir.services) {
    for (const group of service.groups) {
      for (const op of group.operations) {
        let variants: RoutePiece[][];
        try {
          variants = routeVariants(op);
        } catch (error) {
          reportDiagnostic(program, {
            code: "unsupported-server-route",
            format: { target, id: op.id, reason: (error as Error).message },
            target: NoTarget,
          });
          continue;
        }
        const reason = skip(op);
        if (reason !== undefined) {
          reportDiagnostic(program, {
            code: "unsupported-server-route",
            format: { target, id: op.id, reason },
            target: NoTarget,
          });
          continue;
        }
        variants.forEach((route, variant) =>
          all.push({ group, op, serviceId: service.id, authTable: service.authTable, route, variant }),
        );
      }
    }
  }
  return all
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => compareRoutes(a.entry.route, b.entry.route) || a.index - b.index)
    .map(({ entry }) => entry);
}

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

function distinguishable(a: JavaOperation, b: JavaOperation): boolean {
  if (disjoint(a.consumes ?? [null], b.consumes ?? [null])) return true;
  return a.produces.length > 0 && b.produces.length > 0 && disjoint(a.produces, b.produces);
}

/** Groups routes sharing verb + path shape (`@sharedRoute`) so servers dispatch them by Content-Type / Accept. */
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

/** Compiles a `RoutePiece[]` into a Java regex pattern + ordered captured parameter names (used by both Spring & JAX-RS). */
export function routeRegex(route: RoutePiece[]): { regex: string; paramNames: string[]; displayPath: string } {
  let regex = "^";
  const paramNames: string[] = [];
  let displayPath = "";
  for (const piece of route) {
    if (piece.kind === "literal") {
      regex += piece.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      displayPath += piece.text;
    } else {
      paramNames.push(piece.text);
      regex += piece.catchAll ? "(.+)" : "([^/]+)";
      displayPath += `{${piece.wire}}`;
    }
  }
  regex += "$";
  return { regex, paramNames, displayPath };
}

/** Java `String[]` expression for negotiated consumes/produces arrays. */
export function javaNullableStringArray(values: (string | null)[]): string {
  return `new java.lang.String[] { ${values.map((v) => (v === null ? "null" : javaString(v))).join(", ")} }`;
}

/** API version constant name for a service, when versioned. */
export function apiVersionOf(ir: JavaIR, serviceId: string): string | undefined {
  return ir.apiVersions.find((v) => v.serviceId === serviceId)?.name;
}
