import { NoTarget } from "@typespec/compiler";
import { pathTemplateSegments, type PathPiece, type TargetContext } from "@abhigyakrishna/tspgen-core";
import { defaultContentType } from "../http/operations.js";
import { reportDiagnostic } from "../lib.js";
import type { GoOperation } from "../transform/model.js";
import { expansionMatcher, matcherRelation, segmentMatcher, type SegmentMatcher } from "./segments.js";
import type { GoServerTransport } from "./transport.js";

export interface GoServerRoute {
  op: GoOperation;
  path: string;
  keys: Map<string, string>;
  /** Path parameters matched by a catch-all (`{+path}`) segment. */
  rest: Set<string>;
  /** Other operations have the same route and segments: dispatched by media type. */
  sharedMedia?: boolean;
  /** Every pattern of the operation (optional path parameters register one route per combination). */
  paths: string[];
  /** The first route of its operation: declares the service method. */
  primary: boolean;
  /** Wildcard segments matched in the handler, by key (see `segmentMatcher`). */
  matchers: Map<string, SegmentMatcher>;
  /** Another operation has the same route: one registration dispatches by path segment and media type. */
  shared?: boolean;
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
      reason =
        "HTTP routers require path parameters to occupy a whole segment; literal colons and wildcards are not supported";
    }
    return segment;
  });
  const route = segments.join("/");
  return { path: transport.finishRoute(route), keys, reason };
}

/** A route segment of a URI template: literal text, text matched in the handler, a whole-segment parameter, or a trailing reserved catch-all. */
type RouteSegment =
  | { literal: string }
  | { mixed: SegmentMatcher }
  | { param: string; optional: boolean; rest: boolean; segment: boolean; match?: SegmentMatcher };

/** Route segments of templates with optional, operator or partial-segment expressions; a string explains an unroutable template. */
function templateSegments(op: GoOperation): RouteSegment[] | string | undefined {
  const template = op.uriTemplate ?? op.path;
  const optional = op.params.some((param) => param.location === "path" && param.optional);
  const pieces = pathTemplateSegments(template);
  const mixed = pieces.some((segment) => segment.length > 1 && segment.some((piece) => piece.kind === "param"));
  const records = op.params.some((param) => param.location === "path" && param.type.kind === "map");
  if (!optional && !mixed && !records && !/\{[+#./;][^}]*\}/.test(template.replaceAll(/\{[?&][^}]*\}/g, "")))
    return undefined;
  const result: RouteSegment[] = [];
  for (const [index, segment] of pieces.entries()) {
    const describe = (piece: PathPiece) => (piece.kind === "literal" ? piece.text : `{${piece.operator}${piece.name}}`);
    if (segment.every((piece) => piece.kind === "literal")) {
      const literal = segment.map((piece) => (piece as { text: string }).text).join("");
      if (/[{}:*]/.test(literal)) return "HTTP routers do not support literal colons and wildcards in paths";
      result.push({ literal });
      continue;
    }
    const only = segment[0];
    if (segment.length !== 1 || only.kind !== "param" || only.operator === "." || only.operator === ";") {
      const match = segmentMatcher(segment, op);
      if (typeof match === "string") return match;
      result.push({ mixed: match });
      continue;
    }
    const param = op.params.find((item) => item.location === "path" && item.wireName === only.name);
    if (!param) return `path expression '${describe(only)}' has no parameter`;
    if (only.operator === "" || only.operator === "/") {
      const match = expansionMatcher(only, param);
      if (match?.rest && index < pieces.length - 1)
        return `path expression '${describe(only)}' expands to several segments, so it must end the path`;
      result.push({
        param: only.name,
        optional: param.optional,
        rest: match?.rest === true,
        segment: only.operator === "/",
        ...(match ? { match } : {}),
      });
    } else if (only.operator === "+" && index === pieces.length - 1) {
      result.push({ param: only.name, optional: param.optional, rest: true, segment: false });
    } else {
      return `path expression '${describe(only)}' (fragment or non-trailing reserved expansion) is not supported by Go server routers`;
    }
  }
  return result;
}

/** One route per combination of present/absent optional path parameters. */
function templateRoutes(segments: RouteSegment[], transport: GoServerTransport) {
  const optional = segments.filter((segment) => "param" in segment && segment.optional);
  const routes: {
    path: string;
    keys: Map<string, string>;
    rest: Set<string>;
    matchers: Map<string, SegmentMatcher>;
  }[] = [];
  for (let mask = (1 << optional.length) - 1; mask >= 0; mask--) {
    const keys = new Map<string, string>();
    const rest = new Set<string>();
    const matchers = new Map<string, SegmentMatcher>();
    const parts: string[] = [""];
    for (const segment of segments) {
      if ("literal" in segment) {
        parts.push(segment.literal);
        continue;
      }
      if ("mixed" in segment) {
        const key = `p${parts.length}`;
        matchers.set(key, segment.mixed);
        for (const name of segment.mixed.params.keys()) keys.set(name, key);
        parts.push(transport.routeParam(key, false));
        continue;
      }
      if (segment.optional && !(mask & (1 << optional.indexOf(segment)))) {
        // An absent {/name} drops its segment; an absent {name} or {+name} leaves it empty.
        if (!segment.segment) parts.push("");
        continue;
      }
      const key = `p${parts.length}`;
      keys.set(segment.param, key);
      if (segment.match) matchers.set(key, segment.match);
      if (segment.rest) rest.add(segment.param);
      parts.push(transport.routeParam(key, segment.rest));
    }
    const path = parts.length === 1 ? "/" : parts.join("/");
    routes.push({ path: transport.finishRoute(path), keys, rest, matchers });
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

function consumes(op: GoOperation): string[] {
  return op.body ? (op.body.contentTypes.length ? op.body.contentTypes : [defaultContentType(op.body.kind)]) : [];
}

function produces(op: GoOperation): string[] {
  return op.successes.flatMap((success) =>
    success.body
      ? success.body.contentTypes.length
        ? success.body.contentTypes
        : [defaultContentType(success.body.kind)]
      : [],
  );
}

/** What a request to a shared route selects an operation by. */
export function routeMedia(op: GoOperation): { consumes: string[]; optional: boolean; produces: string[] } {
  return { consumes: consumes(op), optional: op.body?.optional ?? true, produces: [...new Set(produces(op))] };
}

function mediaOverlap(first: string[], second: string[]): boolean {
  const parse = (value: string) => value.split(";")[0].trim().toLowerCase().split("/");
  return first.some((a) =>
    second.some((b) => {
      const [left, right] = [parse(a), parse(b)];
      return [0, 1].every((index) => left[index] === right[index] || left[index] === "*" || right[index] === "*");
    }),
  );
}

/** Operations sharing a route: told apart by the request's Content-Type, or by Accept. */
function distinguishable(first: GoOperation, second: GoOperation): boolean {
  if (first.webSocket || second.webSocket) return false;
  const requests = [consumes(first), consumes(second)];
  if (requests[0].length && requests[1].length && !mediaOverlap(requests[0], requests[1])) return true;
  if (
    requests[0].length !== requests[1].length &&
    !requests.every((media) => media.length) &&
    !first.body?.optional &&
    !second.body?.optional
  )
    return true;
  const responses = [produces(first), produces(second)];
  return responses[0].length > 0 && responses[1].length > 0 && !mediaOverlap(responses[0], responses[1]);
}

/** Routes for every operation; unroutable operations are reported and skipped. */
export function serverRoutes(
  operations: GoOperation[],
  ctx: TargetContext,
  transport: GoServerTransport,
): GoServerRoute[] {
  const seen = new Map<string, GoServerRoute[]>();
  const accepted: GoServerRoute[] = [];
  for (const op of operations) {
    const template = templateSegments(op);
    const patterns =
      typeof template === "object"
        ? templateRoutes(template, transport).map((route) => ({ ...route, reason: undefined as string | undefined }))
        : [
            {
              ...routePattern(op.path, transport),
              rest: new Set<string>(),
              matchers: new Map<string, SegmentMatcher>(),
            },
          ];
    let reason = typeof template === "string" ? template : undefined;
    if (new Set(patterns.map((pattern) => pattern.path)).size !== patterns.length)
      reason ??= "its optional path parameters make two identical routes";
    const routes = patterns.map((pattern, index): GoServerRoute => {
      reason ??= pattern.reason;
      if (typeof template !== "object") reason ??= unmatchedPathParameter(op, pattern.keys);
      const key = `${op.verb} ${pattern.path}`;
      for (const previous of seen.get(key) ?? []) {
        const relation = matcherRelation(previous.matchers, pattern.matchers);
        if (relation === "overlap") {
          reason ??= `ambiguous ${transport.name} route ${key}: its path segments can match the same text as those of ${previous.op.id}`;
        } else if (relation === "same" && !distinguishable(previous.op, op)) {
          reason ??= `duplicate ${transport.name} route ${key}: neither the request content type nor the response media type tells the operations apart`;
        }
      }
      return {
        op,
        path: pattern.path,
        keys: pattern.keys,
        rest: pattern.rest,
        matchers: pattern.matchers,
        paths: patterns.map((item) => item.path),
        primary: index === 0,
      };
    });
    if (!reason && transport.conflicts) {
      for (const route of routes) {
        const conflict = accepted.find(
          (previous) =>
            previous.op !== op &&
            !(previous.op.verb === op.verb && previous.path === route.path) &&
            transport.conflicts!(previous, route),
        );
        if (conflict)
          reason ??= `${transport.name} route ${op.verb} ${route.path} conflicts with ${conflict.op.verb} ${conflict.path}`;
      }
    }
    if (reason) {
      reportDiagnostic(ctx.program, { code: "unsupported-operation", format: { id: op.id, reason }, target: NoTarget });
      continue;
    }
    for (const route of routes) {
      const key = `${op.verb} ${route.path}`;
      seen.set(key, [...(seen.get(key) ?? []), route]);
    }
    accepted.push(...routes);
  }
  for (const route of accepted) {
    const others = seen.get(`${route.op.verb} ${route.path}`)!.filter((other) => other !== route);
    if (others.length) route.shared = true;
    if (others.some((other) => matcherRelation(other.matchers, route.matchers) === "same")) route.sharedMedia = true;
  }
  return accepted;
}
