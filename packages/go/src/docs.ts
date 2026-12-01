import type { DocInfo } from "@abhigyakrishna/tspgen-core";

/**
 * A Go doc comment's text: the TypeSpec docs, then a "Deprecated: …" paragraph (the Go convention gopls and
 * staticcheck report at use sites) for `#deprecated` declarations.
 */
export function goDocs(info: DocInfo | undefined): string | undefined {
  const parts = [
    info?.docs?.trim(),
    info?.deprecated !== undefined ? `Deprecated: ${info.deprecated.trim() || "no longer supported."}` : undefined,
  ].filter((part): part is string => !!part);
  return parts.length ? parts.join("\n\n") : undefined;
}
