import { defineFeatures } from "@abhigyakrishna/tspgen-core";

export const expressServerFeatures = defineFeatures({
  validate: {
    default: true,
    description:
      "Check parameters and JSON request bodies with zod before calling the handler (400 on failure); needs features.zod on the TypeScript emitter. Bodies with date codecs are always decoded by their schema.",
  },
  "validate-responses": {
    default: false,
    description:
      "Check handler results against their zod schemas before writing them (a ResponseValidationError goes to onError / the next error handler); overridable per router with options.validateResponses. Needs features.zod.",
  },
});

export type ExpressServerFeatures = Record<keyof typeof expressServerFeatures.defs, boolean>;

export interface ExpressServerOptions {
  /** Generated schemas requests are validated with; default zod when features.zod is on, else Effect when features.effect is. */
  "schema-library"?: "zod" | "effect";
  /** On/off gates; every key is filled from its default. */
  features: ExpressServerFeatures;
}

export const expressServerOptionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    "schema-library": {
      type: "string",
      enum: ["zod", "effect"],
      description:
        "Generated schemas the server validates and decodes with: zod (features.zod) or Effect Schema (features.effect) on the TypeScript emitter. Default: zod when features.zod is on, else effect when features.effect is.",
    },
  },
};
