import { createTypeSpecLibrary, paramMessage, type JSONSchemaType } from "@typespec/compiler";
import {
  coreEmitterOptionsSchemaProperties,
  coreFeatures,
  defaultHeaderText,
  defineFeatures,
  type LanguageEmitterOptions,
} from "@tspgen/core";

export const RUST_EMITTER = "@tspgen/rust";

export type RustEdition = "2021" | "2024";
export type ExtraPolicy = "ignore" | "allow" | "forbid";
export type RustUuidMode = "string" | "uuid";
export type RustDateTimeMode = "string" | "chrono";

export const rustFeatures = defineFeatures({
  ...coreFeatures,
  validation: {
    default: true,
    override: "declaration",
    description:
      "Generate model and parameter constraint validation checks (minLength, maxLength, bounds, pattern, literals, collection sizes).",
  },
  "enum-unknown": {
    default: false,
    override: "declaration",
    description:
      "Closed string enums include an Unknown(String) variant that preserves and re-encodes unknown wire values.",
  },
  "optional-presence": {
    default: false,
    override: "declaration",
    description:
      "Use OptionalValue<T> (Absent / Null / Value(T)) for optional nullable fields so absent keys and explicit JSON null are distinct.",
  },
  "raw-streams": {
    default: false,
    description:
      "Expose custom declared HTTP streams (HttpStream with bytes or string bodies) as raw byte/string chunk streams; application code owns record framing.",
  },
  "lifecycle-models": {
    default: false,
    description: "Generate lifecycle-specific request/read payload models (HTTP visibility, PATCH optionality).",
  },
  "package-files": {
    default: false,
    description:
      "Emit Cargo.toml, src/lib.rs, and README.md beside the generated modules (options crate-name, package-version).",
  },
});

export interface RustEmitterOptions extends LanguageEmitterOptions {
  module?: string;
  "crate-name"?: string;
  edition?: RustEdition;
  extra?: ExtraPolicy;
  uuid?: RustUuidMode;
  "date-time"?: RustDateTimeMode;
  "package-version"?: string;
}

const optionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...coreEmitterOptionsSchemaProperties,
    "header-text": { ...coreEmitterOptionsSchemaProperties["header-text"], default: defaultHeaderText(RUST_EMITTER) },
    features: rustFeatures.openSchema,
    module: {
      type: "string",
      default: "models",
      description:
        "Rust module path of the generated models (e.g. models or pets::models); files go to the matching directory.",
    },
    "crate-name": {
      type: "string",
      nullable: true,
      pattern: "^[a-z][a-z0-9_-]*$",
      description: "Crate name in Cargo.toml when features.package-files is enabled; derived from module by default.",
    },
    edition: {
      type: "string",
      enum: ["2021", "2024"],
      default: "2021",
      description: "Target Rust edition (2021 or 2024).",
    },
    extra: {
      type: "string",
      enum: ["ignore", "allow", "forbid"],
      default: "ignore",
      description: "How models without additional properties handle unknown JSON fields when decoding.",
    },
    uuid: {
      type: "string",
      enum: ["string", "uuid"],
      default: "string",
      description:
        'String scalars with @format("uuid"): plain String, or uuid::Uuid (requires the uuid crate with serde feature).',
    },
    "date-time": {
      type: "string",
      enum: ["string", "chrono"],
      default: "string",
      description:
        "Date/time scalar mapping: wire String (default), or chrono types (DateTime<Utc>, DateTime<FixedOffset>, NaiveDate, NaiveTime).",
    },
    "package-version": {
      type: "string",
      nullable: true,
      pattern: "^[0-9]+\\.[0-9]+\\.[0-9]+([+-][0-9A-Za-z.-]+)?$",
      default: "0.1.0",
      description: "Crate version in Cargo.toml (features.package-files).",
    },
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
} as const;

export const $lib = createTypeSpecLibrary({
  name: RUST_EMITTER,
  diagnostics: {
    "unsupported-type": {
      severity: "error",
      messages: { default: paramMessage`Cannot generate Rust type '${"id"}': ${"reason"}.` },
    },
    "unsupported-operation": {
      severity: "warning",
      messages: { default: paramMessage`Skipping Rust operation '${"id"}': ${"reason"}.` },
    },
    "duplicate-name": {
      severity: "error",
      messages: { default: paramMessage`Rust name '${"name"}' is generated from both '${"first"}' and '${"second"}'.` },
    },
    "unsupported-server-route": {
      severity: "warning",
      messages: { default: paramMessage`The ${"target"} server skips '${"id"}': ${"reason"}.` },
    },
    "unsupported-paging": {
      severity: "warning",
      messages: { default: paramMessage`No paging helpers for '${"id"}': ${"reason"}.` },
    },
    "unsupported-mock": {
      severity: "warning",
      messages: { default: paramMessage`The mock of '${"id"}' answers 501: no sample value for ${"reason"}.` },
    },
    "unsupported-encoding": {
      severity: "warning",
      messages: {
        default: paramMessage`Rust does not recognize encoding '${"encoding"}' on '${"target"}'; using the default wire representation.`,
      },
    },
    "duplicate-version": {
      severity: "error",
      messages: {
        default: paramMessage`Versions '${"first"}' and '${"second"}' both become '${"name"}' in Rust module names; rename one, or generate a single version.`,
      },
    },
    "invalid-module": {
      severity: "error",
      messages: { default: paramMessage`'${"name"}' is not a valid Rust module path.` },
    },
  },
  emitter: { options: optionsSchema as unknown as JSONSchemaType<RustEmitterOptions> },
});

export const reportDiagnostic: typeof $lib.reportDiagnostic = (...args) => $lib.reportDiagnostic(...args);
