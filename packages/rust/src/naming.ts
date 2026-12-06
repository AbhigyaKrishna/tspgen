import { camel, constantCase, pascal } from "@tspgen/core";

export { camel, constantCase, pascal };

/** Rust 2021 + 2024 strict and reserved keywords. */
const RUST_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "const",
  "continue",
  "crate",
  "dyn",
  "else",
  "enum",
  "extern",
  "false",
  "fn",
  "for",
  "gen",
  "if",
  "impl",
  "in",
  "let",
  "loop",
  "match",
  "mod",
  "move",
  "mut",
  "pub",
  "ref",
  "return",
  "self",
  "Self",
  "static",
  "struct",
  "super",
  "trait",
  "true",
  "type",
  "unsafe",
  "use",
  "where",
  "while",
  // Reserved
  "abstract",
  "become",
  "box",
  "do",
  "final",
  "macro",
  "override",
  "priv",
  "try",
  "typeof",
  "unsized",
  "virtual",
  "yield",
  "_",
]);

/** Keywords that cannot be used as raw identifiers (`r#...`) in Rust. */
const NON_RAW_KEYWORDS = new Set(["crate", "self", "super", "Self", "_"]);

const MODULE_SEGMENT = /^[a-z_][a-z0-9_]*$/;

/** Converts arbitrary identifier text to `snake_case`. */
export function snakeCase(raw: string): string {
  return raw
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replaceAll(/[^A-Za-z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "")
    .toLowerCase();
}

/** Whether `name` is a valid `::`-separated Rust module path (no keyword segments). */
export function validModule(name: string): boolean {
  if (!name) return false;
  return name.split("::").every((part) => MODULE_SEGMENT.test(part) && !RUST_KEYWORDS.has(part));
}

/** Module path segment for a version under `version: "all"` (`2024-01-01` → `v2024_01_01`, `v1` → `v1`). */
export function versionSegment(version: string): string {
  const cleaned =
    version
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "_")
      .replaceAll(/^_+|_+$/g, "") || "v";
  return /^v\d/.test(cleaned) ? cleaned : `v${cleaned}`;
}

/** Appends a version segment to a Rust module path when `allVersions` is active. */
export function versionedModule(mod: string, allVersions?: string): string {
  if (!allVersions) return mod;
  const seg = versionSegment(allVersions);
  return `${mod}::${seg}`;
}

/** Converts a `::`-separated Rust module path to a directory path (`pets::models` → `pets/models`). */
export function moduleDir(mod: string): string {
  return mod.split("::").join("/");
}

/**
 * Computes the Rust path from `targetMod` to `modelsMod`.
 * Uses relative `super::...` paths when both share the same root, making the generated tree relocatable.
 */
export function relativeModelsPath(targetMod: string, modelsMod: string): string {
  const from = targetMod.split("::");
  const to = modelsMod.split("::");
  let common = 0;
  while (common < from.length && common < to.length && from[common] === to[common]) {
    common++;
  }
  const ups = from.length - common;
  const rest = to.slice(common);
  const parts = [...Array.from({ length: ups }, () => "super"), ...rest];
  return parts.length > 0 ? parts.join("::") : "self";
}

/** Safe Rust snake_case identifier for fields, parameters, and methods. */
export function rustFieldName(raw: string, fallback = "value"): string {
  let base = snakeCase(raw);
  if (!base) base = fallback;
  if (/^[0-9]/.test(base)) base = `_${base}`;
  if (NON_RAW_KEYWORDS.has(base)) return `${base}_`;
  if (RUST_KEYWORDS.has(base)) return `r#${base}`;
  return base;
}

/** Safe Rust snake_case identifier without `r#` (suitable for module/file names). */
export function rustModName(raw: string, fallback = "item"): string {
  let base = snakeCase(raw);
  if (!base) base = fallback;
  if (/^[0-9]/.test(base)) base = `m_${base}`;
  if (RUST_KEYWORDS.has(base)) base = `${base}_`;
  return base;
}

/** Safe PascalCase Rust type or enum variant name. */
export function rustTypeName(raw: string, fallback = "Model"): string {
  const base = pascal(raw).replaceAll(/[^A-Za-z0-9_]/g, "");
  if (!base) return fallback;
  const prefixed = /^[0-9]/.test(base) ? `T${base}` : base;
  if (prefixed === "Self" || RUST_KEYWORDS.has(prefixed)) return `${prefixed}Type`;
  return prefixed;
}

/** Safe SCREAMING_SNAKE_CASE Rust constant name. */
export function rustConstName(raw: string, fallback = "VALUE"): string {
  const base = constantCase(raw)
    .replaceAll(/[^A-Za-z0-9_]/g, "_")
    .replaceAll(/^_+|_+$/g, "");
  if (!base) return fallback;
  const prefixed = /^[0-9]/.test(base) ? `V_${base}` : base;
  return RUST_KEYWORDS.has(prefixed) || RUST_KEYWORDS.has(prefixed.toLowerCase()) ? `${prefixed}_` : prefixed;
}

/** Rust string literal (`"..."`) with full escaping. */
export function rustString(value: string): string {
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    const code = value.charCodeAt(i);
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\0") out += "\\0";
    else if (code < 0x20 || code === 0x7f) out += `\\u{${code.toString(16)}}`;
    else out += ch;
  }
  return `${out}"`;
}

/** Formats rustdoc (`///`) lines and optional `#[deprecated(...)]`, indented by `indent`. */
export function rustdoc(docs: string | undefined, deprecated: string | undefined, indent = ""): string {
  const lines: string[] = [];
  if (docs) {
    for (const line of docs.split(/\r?\n/)) {
      const trimmed = line.trimEnd();
      lines.push(trimmed ? `${indent}/// ${trimmed}` : `${indent}///`);
    }
  }
  if (deprecated !== undefined) {
    const note = deprecated.trim();
    lines.push(note ? `${indent}#[deprecated(note = ${rustString(note)})]` : `${indent}#[deprecated]`);
  }
  return lines.join("\n");
}

/** Allocates a unique identifier in `used`. */
export function uniqueName(base: string, used: Set<string>, ci = false): string {
  const key = (s: string) => (ci ? s.toLowerCase() : s);
  if (!used.has(key(base))) {
    used.add(key(base));
    return base;
  }
  let n = 2;
  while (used.has(key(`${base}${n}`))) n++;
  const candidate = `${base}${n}`;
  used.add(key(candidate));
  return candidate;
}

/** Strips leading `r#` for constructing derived names like `with_<field>`. */
export function stripRaw(ident: string): string {
  return ident.startsWith("r#") ? ident.slice(2) : ident;
}
