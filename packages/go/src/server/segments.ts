import type { PathPiece } from "@abhigyakrishna/tspgen-core";
import type { GoOperation } from "../transform/model.js";

/** Where a path parameter sits in a matched segment, and how its value was expanded. */
export interface SegmentParam {
  /** Regular expression group holding the escaped value. */
  group: number;
  kind: "scalar" | "list" | "map";
  /** Separator of list and record items: ",", "." (an exploded label) or "/" (exploded path segments). */
  separator: string;
  explode: boolean;
  /** Parameter name written before each value (matrix expansion). */
  matrix?: string;
}

/**
 * A path segment the router cannot match itself (`report{id}.json`, `{.ext}`, `{;color}`): registered as a
 * whole-segment wildcard and matched with a regular expression on the escaped segment.
 */
export interface SegmentMatcher {
  pattern: string;
  params: Map<string, SegmentParam>;
  /** Literal text every match starts and ends with, and literal text in between. */
  prefix: string;
  suffix: string;
  inner: string;
  /** The wildcard matches the rest of the path. */
  rest?: boolean;
}

const UNRESERVED = /[A-Za-z0-9_~-]/;

/** A pattern for literal text as clients may escape it. */
function literalPattern(text: string): string {
  let decoded = text;
  try {
    decoded = decodeURIComponent(text);
  } catch {
    // Not percent-encoded text.
  }
  return Array.from(decoded, (char) => {
    if (UNRESERVED.test(char)) return char;
    const escaped = [...Buffer.from(char)].map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");
    return /[\x21-\x7e]/.test(char) && !"/?#%".includes(char) ? `(?:\\${char}|(?i:${escaped}))` : `(?i:${escaped})`;
  }).join("");
}

/** The matcher of a segment that mixes pieces; a string explains a segment nothing can match unambiguously. */
export function segmentMatcher(pieces: PathPiece[], op: GoOperation): SegmentMatcher | string {
  const find = (name: string) => op.params.find((item) => item.location === "path" && item.wireName === name);
  const params = new Map<string, SegmentParam>();
  let pattern = "";
  let prefix = "";
  let trailing = "";
  let inner = "";
  for (const [index, piece] of pieces.entries()) {
    if (piece.kind === "literal") {
      pattern += literalPattern(piece.text);
      if (params.size) trailing += piece.text;
      else prefix += piece.text;
      continue;
    }
    const describe = `{${piece.operator}${piece.name}}`;
    const param = find(piece.name);
    if (!param) return `path expression '${describe}' has no parameter`;
    if (params.has(piece.name)) return "repeated path parameters are not supported";
    if (!["", ".", ";"].includes(piece.operator))
      return `path expression '${describe}' is not supported inside a path segment`;
    const before = pieces[index - 1];
    const after = pieces.slice(index + 1);
    const list = param.type.kind === "array";
    const record = param.type.kind === "map";
    const info: SegmentParam = {
      group: params.size + 1,
      kind: list ? "list" : record ? "map" : "scalar",
      separator: piece.operator === "." && param.explode ? "." : ",",
      explode: param.explode,
      ...(piece.operator === ";" ? { matrix: piece.name } : {}),
    };
    if (params.size) inner += trailing;
    trailing = "";
    // Values stop before a following matrix parameter; a lazy match leaves text to a following optional label.
    const labelled = after.some((item) => item.kind === "param" && item.operator === ".");
    const any = after.some((item) => item.kind === "param" && item.operator === ";") ? "[^;]" : ".";
    const lazy = labelled && after.some((item) => item.kind === "param" && find(item.name)?.optional) ? "?" : "";
    if (piece.operator === "") {
      if (before?.kind === "param" && !piece.continued)
        return `path parameters '{${before.name}}' and '{${piece.name}}' are adjacent, so their values cannot be told apart`;
      const next = after[0];
      const grouped = piece.continued || (next?.kind === "param" && next.continued);
      if (grouped && (list || record || param.optional))
        return `path expression '${describe}' shares its separator with other variables`;
      const value = grouped ? "[^,;]" : any;
      pattern += `${piece.continued ? "," : ""}(${value}${param.optional ? "*" : "+"}${lazy})`;
      if (piece.continued) inner += ",";
    } else if (piece.operator === ".") {
      const several = pieces.filter((item) => item.kind === "param" && item.operator === ".").length > 1;
      if (several && (list || record)) return `path expression '${describe}' shares its separator with other variables`;
      const value = `(${param.optional && !list && !record ? "[^.;]" : any}+${lazy})`;
      pattern += param.optional ? `(?:\\.${value})?` : `\\.${value}`;
      if (!param.optional) {
        if (params.size) inner += ".";
        else prefix += ".";
      }
    } else {
      const name = literalPattern(piece.name);
      if (record && after.length) return `path expression '${describe}' must end its path segment`;
      const value = list ? `((?:;${name}(?:=[^;]*)?)+)` : record ? "((?:;[^;=]+=[^;]*)+)" : `;${name}(?:=([^;]*))?`;
      pattern += param.optional ? `(?:${value})?` : value;
      if (!param.optional) {
        const text = record ? ";" : `;${piece.name}`;
        if (params.size) inner += text;
        else prefix += text;
      }
    }
    params.set(piece.name, info);
  }
  return { pattern: `^${pattern}$`, params, prefix, suffix: trailing, inner };
}

/** The matcher of a whole-segment list or record whose expansion the router's parameter text cannot represent. */
export function expansionMatcher(
  piece: Extract<PathPiece, { kind: "param" }>,
  param: GoOperation["params"][number],
): SegmentMatcher | undefined {
  const exploded = piece.operator === "/" && param.explode;
  if (param.type.kind !== "map" && !(param.type.kind === "array" && exploded)) return undefined;
  const info: SegmentParam = {
    group: 1,
    kind: param.type.kind === "map" ? "map" : "list",
    separator: exploded ? "/" : ",",
    explode: param.explode,
  };
  return {
    pattern: "^(.+)$",
    params: new Map([[piece.name, info]]),
    prefix: "",
    suffix: "",
    inner: "",
    ...(exploded ? { rest: true } : {}),
  };
}

type Relation = "disjoint" | "same" | "before" | "after" | "overlap";

const ANY: SegmentMatcher = { pattern: "", params: new Map(), prefix: "", suffix: "", inner: "" };

function segmentRelation(first: SegmentMatcher, second: SegmentMatcher): Relation {
  if (!first.prefix.startsWith(second.prefix) && !second.prefix.startsWith(first.prefix)) return "disjoint";
  if (!first.suffix.endsWith(second.suffix) && !second.suffix.endsWith(first.suffix)) return "disjoint";
  const shape = (matcher: SegmentMatcher) =>
    `${matcher.prefix} ${matcher.inner} ${matcher.suffix} ${Math.max(matcher.params.size, 1)}`;
  if (shape(first) === shape(second)) return "same";
  const narrower = (a: SegmentMatcher, b: SegmentMatcher) =>
    a.prefix.startsWith(b.prefix) && a.suffix.endsWith(b.suffix) && b.params.size <= 1;
  if (narrower(first, second)) return "before";
  return narrower(second, first) ? "after" : "overlap";
}

/** How two routes with the same router pattern relate: told apart by their segments, one narrower, or ambiguous. */
export function matcherRelation(first: Map<string, SegmentMatcher>, second: Map<string, SegmentMatcher>): Relation {
  const relations = [...new Set([...first.keys(), ...second.keys()])].map((key) =>
    segmentRelation(first.get(key) ?? ANY, second.get(key) ?? ANY),
  );
  if (relations.includes("disjoint")) return "disjoint";
  const rest = new Set(relations.filter((relation) => relation !== "same"));
  if (!rest.size) return "same";
  return rest.size === 1 ? [...rest][0] : "overlap";
}

/** Narrower routes first. */
export function bySpecificity<T extends { matchers: Map<string, SegmentMatcher> }>(routes: T[]): T[] {
  const remaining = [...routes];
  const result: T[] = [];
  while (remaining.length) {
    const index = remaining.findIndex((route) =>
      remaining.every((other) => matcherRelation(other.matchers, route.matchers) !== "before"),
    );
    result.push(...remaining.splice(Math.max(index, 0), 1));
  }
  return result;
}
