interface Parser {
  source: string;
  at: number;
  /** Extra repetitions of open-ended quantifiers. */
  grow: number;
}

const CLASSES: Record<string, string> = { d: "0", w: "a", s: " ", D: "a", W: "-", S: "a", t: "\t", n: "\n", r: "\r" };

function alternatives(parser: Parser): string {
  const first = sequence(parser);
  while (parser.source[parser.at] === "|") {
    parser.at++;
    sequence(parser);
  }
  return first;
}

function sequence(parser: Parser): string {
  let result = "";
  while (parser.at < parser.source.length && !"|)".includes(parser.source[parser.at])) {
    const char = parser.source[parser.at];
    if (char === "^" || char === "$") {
      parser.at++;
      continue;
    }
    const item = atom(parser);
    result += item.repeat(repetitions(parser));
  }
  return result;
}

function atom(parser: Parser): string {
  const char = parser.source[parser.at++];
  if (char === "(") {
    if (parser.source.startsWith("?:", parser.at)) parser.at += 2;
    else if (parser.source[parser.at] === "?") throw new Error("lookaround or named groups are not sampled");
    const value = alternatives(parser);
    if (parser.source[parser.at++] !== ")") throw new Error("unbalanced group");
    return value;
  }
  if (char === "[") return characterClass(parser);
  if (char === ".") return "a";
  if (char === "\\") {
    const escaped = parser.source[parser.at++];
    if (/[0-9bBuxpPck]/.test(escaped)) throw new Error("escape is not sampled");
    return CLASSES[escaped] ?? escaped;
  }
  return char;
}

function characterClass(parser: Parser): string {
  const end = /^(?:\\.|[^\]\\])*\]/s.exec(parser.source.slice(parser.at));
  if (!end) throw new Error("unbalanced class");
  const expression = new RegExp(`[${end[0]}`, "u");
  parser.at += end[0].length;
  for (const candidate of "aA0bB1-_ ./:@#+") if (expression.test(candidate)) return candidate;
  for (let code = 0x21; code < 0x250; code++)
    if (expression.test(String.fromCharCode(code))) return String.fromCharCode(code);
  throw new Error("empty class");
}

function repetitions(parser: Parser): number {
  const rest = parser.source.slice(parser.at);
  const quantifier = /^(?:[*+?]|\{(\d+)(,(\d*))?\})\??/.exec(rest);
  if (!quantifier) return 1;
  parser.at += quantifier[0].length;
  const minimum = quantifier[1] !== undefined ? Number(quantifier[1]) : rest[0] === "+" ? 1 : 0;
  const maximum =
    quantifier[1] !== undefined
      ? quantifier[2]
        ? Number(quantifier[3] || Infinity)
        : minimum
      : rest[0] === "?"
        ? 1
        : Infinity;
  return Math.min(minimum + parser.grow, maximum);
}

/** A string matching a regular expression and length bounds; undefined when this small sampler finds none. */
export function patternSample(pattern: string, minimum: number, maximum: number): string | undefined {
  for (let grow = 0; grow <= Math.min(Math.max(minimum, 1), 256); grow++) {
    try {
      const parser: Parser = { source: pattern, at: 0, grow };
      const value = alternatives(parser);
      const length = Array.from(value).length;
      if (parser.at === pattern.length && length >= minimum && length <= maximum && new RegExp(pattern).test(value))
        return value;
    } catch {
      return undefined;
    }
  }
  return undefined;
}
