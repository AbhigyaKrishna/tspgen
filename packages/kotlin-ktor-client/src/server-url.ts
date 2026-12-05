import type { ServerIR } from "@abhigyakrishna/tspgen-core";
import {
  camel,
  identifier,
  kotlinString as str,
  typeName,
  upperSnake,
  type KtService,
} from "@abhigyakrishna/tspgen-kotlin";

interface Variable {
  name: string;
  param: string;
  docs?: string;
  default?: string;
  /** Enum of the declared values. */
  type?: string;
}

/** The generated `<Service>Servers` object and, when the first server needs no argument, its URL. */
export interface ServerUrls {
  lines: string[];
  default?: string;
}

function unique(base: string, taken: Set<string>): string {
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
  taken.add(name);
  return name;
}

/** Escapes `*\/` and line breaks of KDoc text. */
function doc(text: string): string {
  return text.replaceAll("*/", "* /").replaceAll("/*", "/ *").replaceAll(/\s+/g, " ").trim();
}

function variablesOf(server: ServerIR): ServerIR["variables"] {
  const declared = server.variables ?? [];
  const names = [...server.url.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]);
  return [
    ...declared,
    ...[...new Set(names)].filter((n) => !declared.some((v) => v.name === n)).map((name) => ({ name })),
  ];
}

/** Server URL functions of a service with a usable `@server`; undefined without one. */
export function serverUrls(service: KtService): ServerUrls | undefined {
  const servers = service.servers.filter((s) => /^(https?:\/\/|\{)/i.test(s.url));
  if (servers.length === 0) return undefined;
  const types = new Set<string>();
  const enums: string[][] = [];
  const functions: string[][] = [];
  let first: string | undefined;
  for (const [index, server] of servers.entries()) {
    const params = new Set<string>();
    const variables = (variablesOf(server) ?? []).map((v): Variable => {
      const param = unique(camel(v.name) || "value", params);
      if (!v.values?.length)
        return {
          name: v.name,
          param,
          ...(v.docs ? { docs: v.docs } : {}),
          ...(v.default !== undefined ? { default: v.default } : {}),
        };
      const type = unique(typeName(v.name), types);
      const members = new Set<string>();
      const entries = v.values.map((value) => ({ value, member: unique(upperSnake(value), members) }));
      enums.push([
        ...(v.docs ? [`/** ${doc(v.docs)} */`] : []),
        `enum class ${type}(val value: String) {`,
        ...entries.map((e) => `    ${e.member}(${str(e.value)}),`),
        "}",
      ]);
      const initial = entries.find((e) => e.value === v.default);
      return { name: v.name, param, type, ...(initial ? { default: initial.member } : {}) };
    });
    const ordered = [
      ...variables.filter((v) => v.default === undefined),
      ...variables.filter((v) => v.default !== undefined),
    ];
    const name = index === 0 ? "url" : `url${index + 1}`;
    const signature = ordered.map((v) => {
      const type = v.type ?? "String";
      const value = v.default === undefined ? "" : ` = ${v.type ? `${v.type}.${v.default}` : str(v.default)}`;
      return `${identifier(v.param)}: ${type}${value}`;
    });
    const url = server.url
      .split(/(\{[^{}]+\})/)
      .filter(Boolean)
      .map((piece) => {
        const v = variables.find((x) => piece === `{${x.name}}`);
        return v ? `${identifier(v.param)}${v.type ? ".value" : ""}` : str(piece);
      });
    const required = ordered.filter((v) => !v.type);
    const docs = [
      doc([server.description, `\`${server.url}\``].filter(Boolean).join(": ")),
      ...ordered.filter((v) => v.docs && !v.type).map((v) => `@param ${v.param} ${doc(v.docs!)}`),
    ];
    functions.push([
      ...(docs.length === 1 ? [`/** ${docs[0]} */`] : ["/**", ...docs.map((d) => ` * ${d}`), " */"]),
      ...(required.length === 0
        ? [`fun ${name}(${signature.join(", ")}): String = ${url.join(" + ")}`]
        : [
            `fun ${name}(${signature.join(", ")}): String {`,
            ...required.map(
              (v) =>
                `    require(${identifier(v.param)}.isNotBlank()) { ${str(`Server variable ${v.name} must not be blank`)} }`,
            ),
            `    return ${url.join(" + ")}`,
            "}",
          ]),
    ]);
    if (index === 0 && variables.every((v) => v.default !== undefined)) first = `${service.name}Servers.url()`;
  }
  const lines = [...enums, ...functions].flatMap((block, i) => [...(i > 0 ? [""] : []), ...block]);
  return { lines, ...(first ? { default: first } : {}) };
}
