import { createTypeSpecLibrary, paramMessage } from "@typespec/compiler";

/** Diagnostics of the Express server target; diagnostics shared by every TypeScript target live in `@abhigyakrishna/tspgen-typescript`. */
export const $lib = createTypeSpecLibrary({
  name: "@abhigyakrishna/tspgen-ts-express-server",
  diagnostics: {
    "express-server-unsupported": {
      severity: "warning",
      messages: {
        default: paramMessage`Operation '${"operation"}' is not routed by the Express server: ${"reason"}.`,
      },
    },
  },
});

export const reportDiagnostic: typeof $lib.reportDiagnostic = (...args) => $lib.reportDiagnostic(...args);
