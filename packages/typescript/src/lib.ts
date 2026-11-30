import {
  coreEmitterOptionsSchemaProperties,
  coreFeatures,
  defaultHeaderText,
  defineFeatures,
  movedOptionSchemas,
  type LanguageEmitterOptions,
  type MovedOptions,
} from "@abhigyakrishna/tspgen-core";
import { createTypeSpecLibrary, paramMessage, type JSONSchemaType } from "@typespec/compiler";

export interface TypeScriptEmitterOptions extends LanguageEmitterOptions {
  /** Moved to `features.zod` in 0.2.0. */
  zod?: unknown;
  "import-extension"?: "none" | ".js";
  layout?: "per-type" | "single-file";
  errors?: "typed" | "thrown";
  "enum-style"?: "union-const" | "union" | "enum" | "const-array";
  declaration?: "interface" | "type";
  "date-type"?: "string" | "date";
  "big-numbers"?: "number" | "bigint" | "string";
}

export const TYPESCRIPT_EMITTER = "@abhigyakrishna/tspgen-typescript";

export const typescriptFeatures = defineFeatures({
  ...coreFeatures,
  zod: {
    default: false,
    description: "zod schemas (<Name>Schema) next to the types, constraint decorators as refinements; needs zod >= 4.3.",
  },
  effect: {
    default: false,
    description: "Effect 4 schemas (<Name>EffectSchema) next to the types; independent of features.zod.",
  },
  "raw-streams": {
    default: false,
    description: "Custom declared HTTP streams (HttpStream) as AsyncIterables of Uint8Array or text chunks; application code owns record framing.",
  },
  "lifecycle-models": {
    default: false,
    description: "Lifecycle-specific request/read payload models (HTTP visibility, PATCH optionality); templates are specialized per instance.",
  },
  defaults: {
    default: false,
    description: "Schemas (zod/Effect) fill a missing optional property with its declared default when decoding.",
  },
  barrel: { default: true, description: "models/index.ts re-exporting every model (per-type layout)." },
  "enum-unknown": {
    default: false,
    override: "declaration",
    description: "Enums and closed literal unions also accept unknown values (types widened with (string & {}) / (number & {}), schemas pass them through); not for enum-style enum.",
  },
  readonly: {
    default: false,
    override: "declaration",
    description: "Every model property readonly (a property's @meta readonly still wins); arrays stay T[].",
  },
});

/** TypeScript emitter option keys moved in 0.2.0. */
export const typescriptMovedOptions: MovedOptions = { zod: "features.zod" };

const optionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...coreEmitterOptionsSchemaProperties,
    "header-text": {
      ...coreEmitterOptionsSchemaProperties["header-text"],
      default: defaultHeaderText(TYPESCRIPT_EMITTER),
    },
    features: typescriptFeatures.openSchema,
    "import-extension": {
      type: "string",
      enum: ["none", ".js"],
      nullable: true,
      default: "none",
      description: 'Suffix for relative imports: "none" for bundlers/Next.js (default), ".js" for Node ESM.',
    },
    layout: {
      type: "string",
      enum: ["per-type", "single-file"],
      nullable: true,
      default: "per-type",
      description: "per-type (default): models/<Name>.ts + barrel; single-file: every model in types.ts.",
    },
    errors: {
      type: "string",
      enum: ["typed", "thrown"],
      nullable: true,
      default: "typed",
      description: "typed (default): <Body>Error classes; thrown: error responses are documentation only.",
    },
    "enum-style": {
      type: "string",
      enum: ["union-const", "union", "enum", "const-array"],
      nullable: true,
      default: "union-const",
      description:
        'Enums and closed string-literal unions: "union-const" (default: literal union + const object), "union" (type only), ' +
        '"enum" (TypeScript enum; not erasable syntax), "const-array" (<Name>Values tuple + derived type). Per declaration: @meta enumStyle.',
    },
    declaration: {
      type: "string",
      enum: ["interface", "type"],
      nullable: true,
      default: "interface",
      description: 'Model declarations: "interface" (default) or "type" aliases (supertypes become intersections).',
    },
    "date-type": {
      type: "string",
      enum: ["string", "date"],
      nullable: true,
      default: "string",
      description:
        'utcDateTime as "string" (default, ISO-8601) or "date" (Date, decoded/encoded by a zod codec; needs features.zod). offsetDateTime, plainDate, plainTime and duration stay strings.',
    },
    "big-numbers": {
      type: "string",
      enum: ["number", "bigint", "string"],
      nullable: true,
      default: "number",
      description:
        'int64/uint64/integer/numeric/decimal: "number" (default; int64 & co. are numbers, precision beyond 2^53 is lost), ' +
        '"bigint" (int64/uint64/integer as bigint, numeric/decimal as exact decimal strings) or "string" (all as exact decimal strings). ' +
        "The wire stays a JSON number (decoded/encoded losslessly by codecs); needs features.zod or features.effect.",
    },
    ...movedOptionSchemas(typescriptMovedOptions),
    targets: {
      type: "array",
      nullable: true,
      items: {
        anyOf: [
          { type: "string" },
          { type: "object", minProperties: 1, maxProperties: 1, additionalProperties: { type: "object" } },
        ],
      },
    },
  },
  required: [],
} as const;

export const $lib = createTypeSpecLibrary({
  name: "@abhigyakrishna/tspgen-typescript",
  diagnostics: {
    "api-version-name-clash": {
      severity: "error",
      messages: {
        default: paramMessage`Generated type '${"name"}' (${"id"}) has the name of the version constant '${"name"}'; rename it with @TS.name. The constant is not generated.`,
      },
    },
    "duplicate-operation-name": {
      severity: "error",
      messages: {
        default: paramMessage`Operations '${"first"}' and '${"second"}' are both named '${"name"}' in the flat client; rename one (e.g. @TS.name).`,
      },
    },
    "flat-client-unsupported": {
      severity: "error",
      messages: {
        default: paramMessage`Operation '${"operation"}' cannot be generated by the flat client: ${"reason"}.`,
      },
    },
    "unknown-error-model": {
      severity: "error",
      messages: {
        default: paramMessage`error-model '${"name"}' does not name a generated model.`,
      },
    },
    "flat-client-name-clash": {
      severity: "error",
      messages: {
        default: paramMessage`Generated type '${"name"}' clashes with the flat client's own export; rename it with @TS.name or set error-class.`,
        local: paramMessage`Generated type '${"name"}' clashes with a name the flat client uses internally ('${"name"}'); rename it with @TS.name.`,
      },
    },
    "effect-client-name-clash": {
      severity: "error",
      messages: {
        default: paramMessage`Generated name '${"name"}' clashes with the Effect client; rename it with @TS.name or change error-class.`,
      },
    },
    "flat-react-query-name-clash": {
      severity: "error",
      messages: {
        default: paramMessage`'${"first"}' and '${"second"}' both generate '${"name"}' in the flat client's React Query code; rename one (e.g. @TS.name).`,
      },
    },
    "flat-react-query-skipped": {
      severity: "warning",
      messages: {
        default: paramMessage`Operation '${"operation"}' gets no React Query hooks, keys or Vars: ${"reason"}.`,
      },
    },
    "invalid-websocket": {
      severity: "error",
      messages: {
        default: paramMessage`Operation '${"operation"}' cannot be a WebSocket: ${"reason"}; it is generated as an HTTP method.`,
      },
    },
    "express-server-unsupported": {
      severity: "warning",
      messages: {
        default: paramMessage`Operation '${"operation"}' is not routed by the Express server: ${"reason"}.`,
      },
    },
    "non-json-body": {
      severity: "warning",
      messages: {
        default: paramMessage`Operation '${"operation"}' has a non-JSON body (${"contentType"}); only a client method is generated for it.`,
      },
    },
    "duplicate-type-name": {
      severity: "error",
      messages: {
        default: paramMessage`TypeScript type '${"name"}' is generated from both '${"first"}' and '${"second"}'. Use @TS.name to disambiguate.`,
      },
    },
    "sse-message-conflict": {
      severity: "error",
      messages: {
        default: paramMessage`Type '${"id"}' is generated as SseMessage, the type untyped server-sent events use; rename it with @TS.name.`,
      },
    },
    "invalid-pattern": {
      severity: "warning",
      messages: {
        default: paramMessage`@pattern '${"pattern"}' on '${"where"}' is not a valid JavaScript regular expression; it is not validated.`,
      },
    },
    "unsupported-bounds": {
      severity: "warning",
      messages: {
        default: paramMessage`@minValue/@maxValue on '${"where"}' has no effect: it is a decimal, represented as a string, and the bound is not checked.`,
      },
    },
  },
  emitter: { options: optionsSchema as unknown as JSONSchemaType<TypeScriptEmitterOptions> },
});

export const { reportDiagnostic } = $lib;
