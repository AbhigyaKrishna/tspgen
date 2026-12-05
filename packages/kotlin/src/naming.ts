const KEYWORDS = new Set([
  "as",
  "break",
  "class",
  "continue",
  "do",
  "else",
  "false",
  "for",
  "fun",
  "if",
  "in",
  "interface",
  "is",
  "null",
  "object",
  "package",
  "return",
  "super",
  "this",
  "throw",
  "true",
  "try",
  "typealias",
  "typeof",
  "val",
  "var",
  "when",
  "while",
]);

/** Backtick-escape Kotlin hard keywords. */
export function identifier(name: string): string {
  return KEYWORDS.has(name) ? `\`${name}\`` : name;
}

/** Shared with every language: see `typeName` and `camel` in `@abhigyakrishna/tspgen-core`. */
export { camel, typeName } from "@abhigyakrishna/tspgen-core";

export function upperSnake(value: string): string {
  const name = value
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replaceAll(/[^A-Za-z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "")
    .toUpperCase();
  if (!name) return "EMPTY";
  return /^[0-9]/.test(name) ? `V_${name}` : name;
}
