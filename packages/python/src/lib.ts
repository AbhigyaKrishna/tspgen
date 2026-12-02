import {
  coreEmitterOptionsSchemaProperties,
  coreFeatures,
  defaultHeaderText,
  defineFeatures,
  type LanguageEmitterOptions,
} from "@abhigyakrishna/tspgen-core";
import { createTypeSpecLibrary, paramMessage, type JSONSchemaType } from "@typespec/compiler";

export const PYTHON_EMITTER = "@abhigyakrishna/tspgen-python";

export const pythonFeatures = defineFeatures({
  ...coreFeatures,
  "py-typed": {
    default: true,
    description: "Write a PEP 561 py.typed marker into every generated package.",
  },
  "enum-unknown": {
    default: false,
    override: "declaration",
    description: "Enums decode unknown wire values to pseudo-members named UNKNOWN that keep (and re-encode) the received value.",
  },
  "raw-streams": {
    default: false,
    description: "Expose custom declared HTTP streams (HttpStream with bytes or string bodies) as iterables of bytes or str chunks; application code owns record framing.",
  },
  "lifecycle-models": {
    default: false,
    description: "Generate lifecycle-specific request/read payload models (HTTP visibility, PATCH optionality).",
  },
});

export type ExtraPolicy = "ignore" | "allow" | "forbid";

export interface PythonEmitterOptions extends LanguageEmitterOptions {
  package?: string;
  extra?: ExtraPolicy;
}

const optionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...coreEmitterOptionsSchemaProperties,
    "header-text": { ...coreEmitterOptionsSchemaProperties["header-text"], default: defaultHeaderText(PYTHON_EMITTER) },
    features: pythonFeatures.openSchema,
    package: {
      type: "string",
      default: "models",
      description: "Import path of the generated models package (dotted paths allowed, e.g. petstore.models); files go to the matching directory.",
    },
    extra: {
      type: "string",
      enum: ["ignore", "allow", "forbid"],
      default: "ignore",
      description: "Pydantic handling of unknown JSON properties on models that declare no additional properties.",
    },
    targets: {
      type: "array",
      nullable: true,
      items: { anyOf: [{ type: "string" }, { type: "object", minProperties: 1, maxProperties: 1, additionalProperties: { type: "object" } }] },
    },
  },
} as const;

export const $lib = createTypeSpecLibrary({
  name: PYTHON_EMITTER,
  diagnostics: {
    "unsupported-type": {
      severity: "error",
      messages: { default: paramMessage`Cannot generate Python type '${"id"}': ${"reason"}.` },
    },
    "unsupported-operation": {
      severity: "warning",
      messages: { default: paramMessage`Skipping Python operation '${"id"}': ${"reason"}.` },
    },
    "duplicate-name": {
      severity: "error",
      messages: { default: paramMessage`Python name '${"name"}' is generated from both '${"first"}' and '${"second"}'.` },
    },
    "unsupported-server-route": {
      severity: "warning",
      messages: { default: paramMessage`The ${"target"} server skips '${"id"}': ${"reason"}.` },
    },
    "unsupported-paging": {
      severity: "warning",
      messages: { default: paramMessage`No paging helpers for '${"id"}': ${"reason"}.` },
    },
    "invalid-package": {
      severity: "error",
      messages: { default: paramMessage`'${"name"}' is not a valid Python package import path.` },
    },
  },
  emitter: { options: optionsSchema as unknown as JSONSchemaType<PythonEmitterOptions> },
});

export const { reportDiagnostic } = $lib;
