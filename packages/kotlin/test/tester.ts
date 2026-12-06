import { resolvePath } from "@typespec/compiler";
import { createTester } from "@typespec/compiler/testing";

export const Tester = createTester(resolvePath(import.meta.dirname, ".."), {
  libraries: ["@typespec/http", "@tspgen/core", "@tspgen/kotlin"],
})
  .importLibraries()
  .using("Http");

export function emitter(options: Record<string, unknown> = {}) {
  return Tester.emit("@tspgen/kotlin", { package: "com.acme", ...options });
}

/** The lossless features that default to on since 0.3.2, pinned to their legacy (off) behaviour. */
export const LEGACY_FEATURES = {
  "precise-numbers": false,
  "numeric-enums": false,
  "open-enums": false,
  "strict-optionals": false,
  "untagged-unions": false,
};

/** Emitter pinned to the pre-0.3.2 defaults; explicit `features` still win. */
export function legacyEmitter(options: Record<string, unknown> = {}) {
  return emitter({ ...options, features: { ...LEGACY_FEATURES, ...(options.features as object | undefined) } });
}

/** Tester with the optional SSE libraries (`@typespec/streams`, `@typespec/events`, `@typespec/sse`). */
export const SseTester = createTester(resolvePath(import.meta.dirname, ".."), {
  libraries: [
    "@typespec/http",
    "@typespec/streams",
    "@typespec/events",
    "@typespec/sse",
    "@tspgen/core",
    "@tspgen/kotlin",
  ],
})
  .importLibraries()
  .using("Http", "SSE", "Events");
