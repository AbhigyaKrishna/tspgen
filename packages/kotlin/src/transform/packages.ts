/** Kotlin package mapped to the longest matching namespace prefix, if any. */
export function mappedPackage(
  packages: Record<string, string> | undefined,
  namespace: readonly string[],
): string | undefined {
  if (!packages) return undefined;
  for (let n = namespace.length; n > 0; n--) {
    const key = namespace.slice(0, n).join(".");
    if (Object.hasOwn(packages, key) && packages[key]) return packages[key];
  }
  return undefined;
}

/** Package segment of an API version (`2024-01-01` → `v2024_01_01`), where `version: all` emits every version. */
export function versionSegment(version: string): string {
  const name = version
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "");
  return /^v\d/.test(name) ? name : `v${name}`;
}
