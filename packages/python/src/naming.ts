import { pascal, typeName } from "@abhigyakrishna/tspgen-core";

export { pascal, typeName };

export const PYTHON_KEYWORDS = new Set([
  "False",
  "None",
  "True",
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "del",
  "elif",
  "else",
  "except",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "try",
  "while",
  "with",
  "yield",
  "match",
  "case",
  "type",
  "_",
]);

/** "petStore v2" → "pet_store_v2", "URLPath" → "url_path"; a leading digit gets a `v` prefix. */
export function snake(value: string): string {
  const name = value
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replaceAll(/[^A-Za-z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "")
    .toLowerCase();
  if (!name) return "value";
  return /^[0-9]/.test(name) ? `v${name}` : name;
}

/** A safe Python identifier: keywords and `reserved` names get a trailing underscore. */
export function identifier(name: string, reserved: ReadonlySet<string> = new Set()): string {
  return PYTHON_KEYWORDS.has(name) || reserved.has(name) ? `${name}_` : name;
}

/** PascalCase class name, safe as a Python identifier. */
export function className(value: string): string {
  return identifier(typeName(value) || "Model");
}

/** Python enum member name: UPPER_SNAKE, a leading digit gets a `V_` prefix. */
export function memberName(value: string): string {
  const name = snake(value)
    .toUpperCase()
    .replace(/^V(?=[0-9])/, "V_");
  return identifier(name || "VALUE");
}

/** Names unique within one scope: later clashes get a numeric suffix. */
export class NameScope {
  private readonly used = new Set<string>();
  constructor(reserved: Iterable<string> = []) {
    for (const name of reserved) this.used.add(name);
  }
  claim(name: string): string {
    let candidate = name;
    for (let i = 2; this.used.has(candidate); i++) candidate = `${name}${i}`;
    this.used.add(candidate);
    return candidate;
  }
}

/** A dotted Python import path of identifiers (`petstore.models`). */
export function validPackage(name: string): boolean {
  return name.split(".").every((part) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(part) && !PYTHON_KEYWORDS.has(part));
}

/** A package of one version of an every-version build (`version: "all"`): `app.models` → `app.models_v1`. */
export function versionedPackage(name: string, version: unknown): string {
  return typeof version === "string" && version ? `${name}_${snake(version)}` : name;
}

/** Python string literal (JSON escapes are valid Python escapes). */
export function pyString(value: string): string {
  return JSON.stringify(value);
}

/** A JSON-ish value as a Python literal expression. */
export function pyLiteral(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : `float(${pyString(String(value))})`;
  if (typeof value === "string") return pyString(value);
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return `[${value.map(pyLiteral).join(", ")}]`;
  if (typeof value === "object") {
    const text = (value as { text?: unknown }).text;
    if (value.constructor?.name === "ExactNumericDefault" && typeof text === "string")
      return /^-?\d+$/.test(text) ? text : pyString(text);
    return `{${Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${pyString(k)}: ${pyLiteral(v)}`)
      .join(", ")}}`;
  }
  if (typeof value === "symbol" || typeof value === "function") return pyString(value.toString());
  return pyString(JSON.stringify(value) ?? "");
}

/** Docstring body text: backslashes and triple quotes escaped. */
export function docText(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll('"""', '\\"\\"\\"').trim();
}
