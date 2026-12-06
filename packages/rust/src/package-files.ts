import type { FileSpec, TargetContext } from "@tspgen/core";
import type { RustIR } from "./transform/index.js";

/** Emits `Cargo.toml`, `src/lib.rs`, and `README.md` when `features.package-files` is enabled. */
export function packageMetadata(ir: RustIR, ctx: TargetContext): FileSpec[] {
  const rawCrate =
    typeof ctx.emitterOptions["crate-name"] === "string" && ctx.emitterOptions["crate-name"].trim()
      ? ctx.emitterOptions["crate-name"].trim()
      : ir.moduleName.replaceAll("::", "_");
  const version =
    typeof ctx.emitterOptions["package-version"] === "string" && ctx.emitterOptions["package-version"].trim()
      ? ctx.emitterOptions["package-version"].trim()
      : "0.1.0";

  const targetsRaw = Array.isArray(ctx.emitterOptions.targets) ? ctx.emitterOptions.targets : [];
  const targetNames = targetsRaw.map((entry) =>
    typeof entry === "string" ? entry : (Object.keys(entry as Record<string, unknown>)[0] ?? ""),
  );
  const hasAxum = targetNames.some((t) => t.includes("axum"));
  const hasActix = targetNames.some((t) => t.includes("actix"));
  const hasReqwest = targetNames.some((t) => t.includes("reqwest"));
  const hasUreq = targetNames.some((t) => t.includes("ureq"));
  const hasAsync = hasAxum || hasActix || hasReqwest;

  const data = {
    ir,
    crateName: rawCrate,
    version,
    hasAxum,
    hasActix,
    hasReqwest,
    hasUreq,
    hasAsync,
  };

  return [
    { path: "Cargo.toml", template: "rust/cargo-toml", data },
    { path: "README.md", template: "rust/readme", data },
  ];
}
