import type { TsImport } from "@tspgen/typescript";

/** `features.opentelemetry`: what tracedFetch (templates/ts-nextjs/otel.eta) uses from @opentelemetry/api. */
export const OTEL_IMPORTS: TsImport[] = ["context", "propagation", "SpanKind", "SpanStatusCode", "trace"].map(
  (name) => ({
    name,
    from: "@opentelemetry/api",
    typeOnly: false,
    external: true,
  }),
);
