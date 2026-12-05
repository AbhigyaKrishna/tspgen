/** One piece of an RFC 6570 path template: literal text or a parameter expression. */
export type PathPiece =
  | { kind: "literal"; text: string }
  | {
      kind: "param";
      /** Expansion operator: "" simple, "+" reserved, "#" fragment, "/" path segment, "." label, ";" path parameter. */
      operator: PathOperator;
      /** Wire name of the parameter. */
      name: string;
      /** The variable is not the first of its expression (`{a,b}`): joined with "," rather than the operator prefix. */
      continued: boolean;
    };

export type PathOperator = "" | "+" | "#" | "/" | "." | ";";

/**
 * The path of a URI template as segments (split on "/"), each a list of pieces; query expressions (`{?…}`, `{&…}`)
 * are dropped. A `{/name}` expression is a segment of its own (absent when its parameter is). Empty segments
 * (leading, doubled or trailing slashes) are not kept.
 */
export function pathTemplateSegments(template: string): PathPiece[][] {
  const segments: PathPiece[][] = [];
  let current: PathPiece[] = [];
  const close = () => {
    if (current.length > 0) segments.push(current);
    current = [];
  };
  const path = template.replaceAll(/\{[?&][^}]*\}/g, "").replace(/\?.*$/, "");
  for (const match of path.matchAll(/\{([+#./;]?)([^}]+)\}|([^{]+)/g)) {
    const [, operator = "", vars, literal] = match;
    if (literal !== undefined) {
      literal.split("/").forEach((chunk, i) => {
        if (i > 0) close();
        if (chunk) current.push({ kind: "literal", text: chunk });
      });
      continue;
    }
    vars.split(",").forEach((variable, i) => {
      const name = variable.replace(/[*]$|:\d+$/, "");
      if (operator === "/") {
        close();
        current.push({ kind: "param", operator, name, continued: false });
      } else {
        current.push({ kind: "param", operator: operator as PathOperator, name, continued: i > 0 });
      }
    });
  }
  close();
  return segments;
}
