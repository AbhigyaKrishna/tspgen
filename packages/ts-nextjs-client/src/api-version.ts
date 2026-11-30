import type { TsIR, TsService } from "@abhigyakrishna/tspgen-typescript";
import type { NextClientOptions } from "./options.js";

/** The version a service's client sends, when `api-version` is set and the service is versioned. */
export function apiVersionOf(ir: TsIR, options: NextClientOptions, service: TsService): string | undefined {
  return options["api-version"] ? ir.api.services.find((s) => s.id === service.id)?.version?.value : undefined;
}
