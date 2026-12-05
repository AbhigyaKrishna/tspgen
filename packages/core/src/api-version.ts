/** The `api-version` target option: where a client sends (and a server expects) the selected API version. */
export interface ApiVersionOption {
  in: "header" | "query";
  name: string;
}

/** JSON schema of the `api-version` option, shared by the client and server targets. */
export const apiVersionOptionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["in", "name"],
  properties: {
    in: { type: "string", enum: ["header", "query"], description: "Where the version travels." },
    name: {
      type: "string",
      minLength: 1,
      description: 'Header or query parameter name (for example "X-Api-Version" or "api-version").',
    },
  },
  description:
    "Versioned services only: the generated client sends the selected version (the version enum member's value) in this header or query parameter, and the server rejects requests whose value is missing or different with 400. Both can be switched off at runtime.",
} as const;

/** Whether an operation already declares the parameter (headers compare case-insensitively), so it is not added twice. */
export function declaresApiVersionParam(
  params: readonly { location: string; wireName: string }[],
  option: ApiVersionOption,
): boolean {
  return params.some(
    (p) =>
      p.location === option.in &&
      (option.in === "header" ? p.wireName.toLowerCase() === option.name.toLowerCase() : p.wireName === option.name),
  );
}
