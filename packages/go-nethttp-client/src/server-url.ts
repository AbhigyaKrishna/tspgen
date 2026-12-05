import type { ServerIR } from "@abhigyakrishna/tspgen-core";
import { goName, type GoIR } from "@abhigyakrishna/tspgen-go";

export interface GoServerURL {
  /** "" for the first server, then 2, 3, … */
  suffix: string;
  url: string;
  description?: string;
  /** The URL with every default applied; absent while a variable is required. */
  fallback?: string;
  variables: {
    name: string;
    field: string;
    type: string;
    default?: string;
    docs: string[];
    values: { name: string; value: string }[];
  }[];
}

function serverURL(server: ServerIR, index: number, ir: GoIR): GoServerURL {
  const suffix = index === 0 ? "" : String(index + 1);
  const used = new Set(["URL"]);
  const variables = (server.variables ?? []).map((variable) => {
    let field = goName(variable.name, ir.options.naming);
    while (used.has(field)) field += "Variable";
    used.add(field);
    const type = variable.values ? `Server${suffix}${field}` : "string";
    const names = new Set<string>();
    return {
      name: variable.name,
      field,
      type,
      ...(variable.default !== undefined ? { default: variable.default } : {}),
      docs: variable.docs?.split("\n") ?? [],
      values: (variable.values ?? []).map((value, position) => {
        let name = `${type}${goName(value, ir.options.naming)}`;
        if (names.has(name)) name += String(position + 1);
        names.add(name);
        return { name, value };
      }),
    };
  });
  const required = variables.some((variable) => variable.default === undefined);
  const fallback = server.url.replaceAll(
    /\{([^{}]+)\}/g,
    (text, name: string) => variables.find((variable) => variable.name === name)?.default ?? text,
  );
  return {
    suffix,
    url: server.url,
    ...(server.description ? { description: server.description } : {}),
    ...(required ? {} : { fallback }),
    variables,
  };
}

/** The servers of the first service declaring any. */
export function serverURLs(ir: GoIR): GoServerURL[] {
  const service = ir.api.services.find((item) => item.servers.length);
  return service?.servers.map((server, index) => serverURL(server, index, ir)) ?? [];
}

/** Package-level names the server URL helpers declare. */
export function serverURLNames(servers: GoServerURL[], client: string): string[] {
  return servers.flatMap((server) => [
    ...(server.fallback !== undefined ? [`Default${server.suffix}BaseURL`] : []),
    ...(server.variables.length ? [`Server${server.suffix}Variables`, `New${client}ForServer${server.suffix}`] : []),
    ...server.variables.flatMap((variable) =>
      variable.values.length ? [variable.type, ...variable.values.map((value) => value.name)] : [],
    ),
  ]);
}
