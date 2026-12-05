import { camel, propertyKey, type TsImport, type TsService } from "@abhigyakrishna/tspgen-typescript";

export interface ServerUrl {
  /** Function returning the URL, and its variables type. */
  name: string;
  type: string;
  url: string;
  docs: string;
  variables: { key: string; type: string; default?: string; docs?: string }[];
  defs: { name: string; default?: string; values?: string[] }[];
}

export interface ClientServers {
  urls: ServerUrl[];
  /** The first server's URL is the default base URL: the type of its variables, when it has any. */
  variables?: string;
  required: boolean;
  /** The expression of the default base URL, over `config`. */
  expr(config: string): string;
  /** The config members replacing `baseUrl`. */
  members: string;
  imports: TsImport[];
}

/** The `@server` URLs of a service; undefined when it declares none. */
export function clientServers(service: TsService, file: string): ClientServers | undefined {
  if (!service.servers) return undefined;
  const urls = service.servers.map((s, i): ServerUrl => {
    const suffix = i === 0 ? "" : String(i + 1);
    const variables = s.variables ?? [];
    return {
      name: `${camel(service.name)}ServerUrl${suffix}`,
      type: `${service.name}ServerVariables${suffix}`,
      url: s.url,
      docs: (s.description ?? (i === 0 ? "The default base URL." : "A base URL."))
        .replaceAll("*/", "* /")
        .replaceAll(/\s+/g, " "),
      variables: variables.map((v) => ({
        key: propertyKey(v.name),
        type: v.values ? v.values.map((x) => JSON.stringify(x)).join(" | ") : "string",
        ...(v.default !== undefined ? { default: v.default } : {}),
        ...(v.docs ? { docs: v.docs } : {}),
      })),
      defs: variables.map((v) => ({
        name: v.name,
        ...(v.default !== undefined ? { default: v.default } : {}),
        ...(v.values ? { values: v.values } : {}),
      })),
    };
  });
  const first = urls[0];
  const has = first.variables.length > 0;
  const required = first.variables.some((v) => v.default === undefined);
  const base = "/** Absolute API URL (default: the service's @server URL). */ baseUrl";
  const server = "/** Variables of the default base URL. */ server";
  return {
    urls,
    ...(has ? { variables: first.type } : {}),
    required,
    expr: (config) => `${config}.baseUrl ?? ${first.name}(${has ? `${config}.server` : ""})`,
    members: !has
      ? `{ ${base}?: string }`
      : required
        ? `({ ${base}: string; ${server}?: ${first.type} } | { baseUrl?: undefined; ${server}: ${first.type} })`
        : `{ ${base}?: string; ${server}?: ${first.type} }`,
    imports: [
      { name: first.name, from: file, typeOnly: false },
      ...(has ? [{ name: first.type, from: file, typeOnly: true }] : []),
    ],
  };
}
