import { camel, constantCase, pascal } from "@abhigyakrishna/tspgen-core";

export { camel, constantCase, pascal };

const JAVA_KEYWORDS = new Set([
  "abstract",
  "assert",
  "boolean",
  "break",
  "byte",
  "case",
  "catch",
  "char",
  "class",
  "const",
  "continue",
  "default",
  "do",
  "double",
  "else",
  "enum",
  "extends",
  "final",
  "finally",
  "float",
  "for",
  "goto",
  "if",
  "implements",
  "import",
  "instanceof",
  "int",
  "interface",
  "long",
  "native",
  "new",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "short",
  "static",
  "strictfp",
  "super",
  "switch",
  "synchronized",
  "this",
  "throw",
  "throws",
  "transient",
  "try",
  "void",
  "volatile",
  "while",
  "true",
  "false",
  "null",
  "_",
  // Contextual keywords in Java 10-21 that break types/vars in common positions
  "var",
  "yield",
  "record",
  "sealed",
  "permits",
]);

const OBJECT_METHODS = new Set([
  "getClass",
  "hashCode",
  "equals",
  "toString",
  "notify",
  "notifyAll",
  "wait",
  "finalize",
  "clone",
]);

const RESERVED_MODEL_METHODS = new Set([
  ...OBJECT_METHODS,
  "validate",
  "builder",
  "toBuilder",
  "withNull",
  "explicitNulls",
  "codec",
  "getAdditionalProperties",
  "setAdditionalProperties",
]);

const PACKAGE_SEGMENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Whether `name` is a valid dotted Java package name (no keyword segments). */
export function validPackage(name: string): boolean {
  if (!name) return false;
  return name.split(".").every((part) => PACKAGE_SEGMENT.test(part) && !JAVA_KEYWORDS.has(part));
}

/** Package segment for a version under `version: "all"` (`2024-01-01` → `v2024_01_01`, `v1` → `v1`). */
export function versionSegment(version: string): string {
  const cleaned =
    version
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "_")
      .replaceAll(/^_+|_+$/g, "") || "v";
  return /^v\d/.test(cleaned) ? cleaned : `v${cleaned}`;
}

/** Appends a version segment to a Java package when `allVersions` is active. */
export function versionedPackage(pkg: string, allVersions?: string): string {
  if (!allVersions) return pkg;
  const seg = versionSegment(allVersions);
  return `${pkg}.${seg}`;
}

/** Safe Java identifier (escapes keywords and invalid leading characters). */
export function safeIdent(name: string, fallback = "value"): string {
  let clean = name.replaceAll(/[^A-Za-z0-9_$]/g, "_");
  if (!clean) clean = fallback;
  if (/^[0-9]/.test(clean)) clean = `_${clean}`;
  if (JAVA_KEYWORDS.has(clean)) clean = `${clean}_`;
  return clean;
}

/** Safe PascalCase Java type name (class, interface, enum). */
export function javaTypeName(raw: string, fallback = "Model"): string {
  const base = pascal(raw).replaceAll(/[^A-Za-z0-9_$]/g, "");
  if (!base) return fallback;
  const prefixed = /^[0-9]/.test(base) ? `T${base}` : base;
  return JAVA_KEYWORDS.has(prefixed) ? `${prefixed}Type` : prefixed;
}

/** Safe camelCase Java field/parameter/method name. */
export function javaFieldName(raw: string, fallback = "value"): string {
  const base = camel(raw).replaceAll(/[^A-Za-z0-9_$]/g, "");
  return safeIdent(base || fallback, fallback);
}

/** Safe Java method name (avoids Object methods and keywords). */
export function javaMethodName(raw: string, fallback = "call"): string {
  const name = javaFieldName(raw, fallback);
  return OBJECT_METHODS.has(name) ? `${name}_` : name;
}

/** Getter name for a Java field (`name` → `getName`, avoiding `getClass` / `Object` / helper collisions). */
export function getterName(fieldName: string): string {
  const cap = fieldName.length ? fieldName[0].toUpperCase() + fieldName.slice(1) : "Value";
  const candidate = `get${cap}`;
  return RESERVED_MODEL_METHODS.has(candidate) ? `${candidate}Value` : candidate;
}

/** Setter name for a Java field (`name` → `setName`). */
export function setterName(fieldName: string): string {
  const cap = fieldName.length ? fieldName[0].toUpperCase() + fieldName.slice(1) : "Value";
  const candidate = `set${cap}`;
  return RESERVED_MODEL_METHODS.has(candidate) ? `${candidate}Value` : candidate;
}

/** Safe SCREAMING_SNAKE_CASE Java enum constant or static final field name. */
export function javaConstName(raw: string, fallback = "VALUE"): string {
  const base = constantCase(raw)
    .replaceAll(/[^A-Za-z0-9_]/g, "_")
    .replaceAll(/^_+|_+$/g, "");
  if (!base) return fallback;
  const prefixed = /^[0-9]/.test(base) ? `V_${base}` : base;
  return JAVA_KEYWORDS.has(prefixed.toLowerCase()) ? `${prefixed}_` : prefixed;
}

/** Java string literal (`"..."`) with full escaping (including non-ASCII & surrogates safety). */
export function javaString(value: string): string {
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    const code = value.charCodeAt(i);
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

/** Formats a Javadoc block with optional `@deprecated` tag, indented by `indent`. */
export function javadoc(docs: string | undefined, deprecated: string | undefined, indent = ""): string {
  if (!docs && !deprecated) return "";
  const lines: string[] = [];
  if (docs) {
    for (const line of docs.replaceAll("*/", "*&#47;").split(/\r?\n/)) {
      lines.push(line.trimEnd());
    }
  }
  if (deprecated) {
    if (lines.length) lines.push("");
    lines.push(`@deprecated ${deprecated.replaceAll("*/", "*&#47;").replaceAll(/\r?\n/g, " ")}`);
  }
  return [`${indent}/**`, ...lines.map((l) => (l ? `${indent} * ${l}` : `${indent} *`)), `${indent} */`].join("\n");
}

/** Allocates a unique name in `used` (case-insensitive for Java class names if `ci` is true). */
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

/** Converts a dotted Java package to a directory path (`com.acme.pets` → `com/acme/pets`). */
export function packagePath(pkg: string): string {
  return pkg.split(".").join("/");
}
