/** Convert an arbitrary identifier-ish string to PascalCase: "get pet_by-id" → "GetPetById". */
export function pascal(value: string): string {
  return value
    .replaceAll(/(^|[^A-Za-z0-9]+)([A-Za-z0-9])/g, (_m, _sep, c: string) => c.toUpperCase())
    .replaceAll(/[^A-Za-z0-9]+$/g, "");
}

/** PascalCase type name; a leading digit gets a `T` prefix: "pet store" → "PetStore", "2fa" → "T2fa". */
export function typeName(value: string): string {
  const name = pascal(value);
  return /^[0-9]/.test(name) ? `T${name}` : name;
}

/** camelCase member name; a leading digit gets a `v` prefix: "Pet store" → "petStore", "URLPath" → "urlPath". */
export function camel(value: string): string {
  const name = pascal(value).replace(/^[A-Z]+(?=[A-Z][a-z]|$)|^[A-Z]/, (m) => m.toLowerCase());
  return /^[0-9]/.test(name) ? `v${name}` : name;
}

/** "PetStore" → "PET_STORE", "petStore v2" → "PET_STORE_V2". */
export function constantCase(value: string): string {
  return value
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replaceAll(/[^A-Za-z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "")
    .toUpperCase();
}

export interface ApiVersionConstant {
  /** `API_VERSION`, or `<SERVICE>_API_VERSION` when several services are versioned. */
  name: string;
  /** The version's value (`"2024-01-01"`, or the member name when it has no value). */
  value: string;
  serviceId: string;
}

/** The version constants the language emitters generate: one per versioned service. */
export function apiVersionConstants(api: {
  services: { id: string; name: string; version?: { value: string } }[];
}): ApiVersionConstant[] {
  const versioned = api.services.filter((s) => s.version);
  // Services with the same name in different namespaces are told apart by their full name.
  const prefix = (s: { id: string; name: string }) =>
    constantCase(versioned.filter((o) => constantCase(o.name) === constantCase(s.name)).length > 1 ? s.id : s.name);
  return versioned.map((s) => ({
    name: versioned.length > 1 ? `${prefix(s)}_API_VERSION` : "API_VERSION",
    value: s.version!.value,
    serviceId: s.id,
  }));
}
