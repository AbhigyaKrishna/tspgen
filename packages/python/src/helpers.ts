import { lineComments } from "@abhigyakrishna/tspgen-core";
import { docText, pyLiteral, pyString } from "./naming.js";
import { serviceArguments, serviceReturn } from "./server.js";

/** Template helpers (`it.h.py`). */
export const pythonHelpers = {
  str: pyString,
  literal: pyLiteral,
  /** `text` as comment lines with `prefix` (default `#`). */
  comment: (text: string, prefix = "#"): string => {
    const indent = /^\s*/.exec(prefix)![0];
    return lineComments(text, prefix.trimStart())
      .split("\n")
      .map((line) => indent + line)
      .join("\n");
  },
  /** A docstring at `indent`. */
  docstring: (text: string, indent = ""): string => {
    const body = docText(text);
    if (!body.includes("\n")) return `${indent}"""${body}${body.endsWith('"') ? " " : ""}"""`;
    const lines = body.split("\n").map((line) => (line.trim() ? indent + line : ""));
    return `${indent}"""${lines.join("\n").slice(indent.length)}\n${indent}"""`;
  },
};

/** Server kit helpers (`it.h.pyServer`). */
export const pythonServerHelpers = {
  arguments: serviceArguments,
  returns: serviceReturn,
};
