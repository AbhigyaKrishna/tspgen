import { pathTemplateSegments, type PathPiece, type TargetContext } from "@abhigyakrishna/tspgen-core";
import { NoTarget } from "@typespec/compiler";
import { reportDiagnostic } from "../lib.js";
import type { GoOperation } from "../transform/model.js";
import type { GoServerTransport } from "./transport.js";

export interface GoServerRoute {
  op: GoOperation;
  path: string;
  keys: Map<string, string>;
  /** Path parameters matched by a catch-all (`{+path}`) segment. */
  rest: Set<string>;
  /** Every pattern of the operation (optional path parameters register one route per combination). */
  paths: string[];
  /** The first route of its operation: declares the service method. */
  primary: boolean;
}

function routePattern(path: string, transport: GoServerTransport) {
  const keys = new Map<string, string>();
  let reason: string | undefined;
  const segments = path.split("/").map((segment, index) => {
    const placeholder = /^\{([^{}]+)\}$/.exec(segment);
    if (placeholder) {
      const name = placeholder[1];
      if (keys.has(name)) reason = "repeated path parameters are not supported";
      keys.set(name, `p${index}`);
      return transport.routeParam(`p${index}`, false);
    }
    if (/[{}:*]/.test(segment)) {
      reason = "HTTP routers require path parameters to occupy a whole segment; literal colons and wildcards are not supported";
    }
    return segment;
  });
  const route = segments.join("/");
  return { path: transport.finishRoute(route), keys, reason };
}

/** A route segment of a URI template: literal text, a whole-segment parameter, or a trailing reserved catch-all. */
type RouteSegment = { literal: string } | { param: string; optional: boolean; rest: boolean; segment: boolean };

/** Route segments of templates with optional or operator expressions; a string explains an unroutable template. */
function templateSegments(op: GoOperation): RouteSegment[] | string | undefined {
  const template = op.uriTemplate ?? op.path;
  const optional = op.params.some((param) => param.location === "path" && param.optional);
  if (!optional && !/\{[+#./;][^}]*\}/.test(template.replace(/\{[?&][^}]*\}/g, ""))) return undefined;
  const pieces = pathTemplateSegments(template);
  const result: RouteSegment[] = [];
  for (const [index, segment] of pieces.entries()) {
    const describe = (piece: PathPiece) => piece.kind === "literal" ? piece.text : `{${piece.operator}${piece.name}}`;
    if (segment.every((piece) => piece.kind === "literal")) {
      const literal = segment.map((piece) => (piece as { text: string }).text).join("");
      if (/[{}:*]/.test(literal)) return "HTTP routers do not support literal colons and wildcards in paths";
      result.push({ literal });
      continue;
    }
    const only = segment[0]!;
    if (segment.length !== 1 || only.kind !== "param") {
      return `path segment '${segment.map(describe).join("")}' mixes text and parameters, which Go routers cannot match`;
    }
    const param = op.params.find((item) => item.location === "path" && item.wireName === only.name);
    if (!param) return `path expression '${describe(only)}' has no parameter`;
    if (only.operator === "" || only.operator === "/") {
      result.push({ param: only.name, optional: param.optional, rest: false, segment: only.operator === "/" });
    } else if (only.operator === "+" && index === pieces.length - 1) {
      result.push({ param: only.name, optional: param.optional, rest: true, segment: false });
    } else {
      return `path expression '${describe(only)}' (label, matrix, fragment or non-trailing reserved expansion) is not supported by Go server routers`;
    }
  }
  return result;
}

/** One route per combination of present/absent optional path parameters. */
function templateRoutes(segments: RouteSegment[], transport: GoServerTransport) {
  const optional = segments.filter((segment) => "param" in segment && segment.optional);
  const routes: { path: string; keys: Map<string, string>; rest: Set<string> }[] = [];
  for (let mask = (1 << optional.length) - 1; mask >= 0; mask--) {
    const keys = new Map<string, string>();
    const rest = new Set<string>();
    const parts: string[] = [""];
    for (const segment of segments) {
      if ("literal" in segment) {
        parts.push(segment.literal);
        continue;
      }
      if (segment.optional && !(mask & (1 << optional.indexOf(segment)))) {
        // An absent {/name} drops its segment; an absent {name} or {+name} leaves it empty.
        if (!segment.segment) parts.push("");
        continue;
      }
      const key = `p${parts.length}`;
      keys.set(segment.param, key);
      if (segment.rest) rest.add(segment.param);
      parts.push(transport.routeParam(key, segment.rest));
    }
    const path = parts.length === 1 ? "/" : parts.join("/");
    routes.push({ path: transport.finishRoute(path), keys, rest });
  }
  return routes;
}

function unmatchedPathParameter(op: GoOperation, keys: Map<string, string>): string | undefined {
  const params = op.params.filter((param) => param.location === "path");
  if (params.some((param) => !keys.has(param.wireName))) {
    return "path parameters must have a matching route segment";
  }
  if ([...keys.keys()].some((name) => !params.some((param) => param.wireName === name))) {
    return "route placeholders must have a matching path parameter";
  }
  return undefined;
}

/** Routes for every operation; unroutable operations are diagnosed so planning stops before rendering. */
export function serverRoutes(operations: GoOperation[], ctx: TargetContext, transport: GoServerTransport): GoServerRoute[] {
  const seen = new Set<string>();
  const accepted: GoServerRoute[] = [];
  const result: GoServerRoute[] = [];
  for (const op of operations) {
    const template = templateSegments(op);
    const patterns = typeof template === "object"
      ? templateRoutes(template, transport).map((route) => ({ ...route, reason: undefined as string | undefined }))
      : [{ ...routePattern(op.path, transport), rest: new Set<string>() }];
    let reason = typeof template === "string" ? template : undefined;
    const routes = patterns.map((pattern, index) => {
      reason ??= pattern.reason;
      if (typeof template !== "object") reason ??= unmatchedPathParameter(op, pattern.keys);
      const key = `${op.verb} ${pattern.path}`;
      if (seen.has(key)) reason ??= `duplicate ${transport.name} route ${key}`;
      seen.add(key);
      return { op, path: pattern.path, keys: pattern.keys, rest: pattern.rest, paths: patterns.map((item) => item.path), primary: index === 0 };
    });
    if (!reason && transport.conflicts) {
      for (const route of routes) {
        const conflict = accepted.find((previous) => previous.op !== op && transport.conflicts!(previous, route));
        if (conflict) reason ??= `${transport.name} route ${op.verb} ${route.path} conflicts with ${conflict.op.verb} ${conflict.path}`;
      }
    }
    if (reason) {
      reportDiagnostic(ctx.program, { code: "unsupported-operation", format: { id: op.id, reason }, target: NoTarget });
    } else {
      accepted.push(...routes);
    }
    result.push(...routes);
  }
  return result;
}
