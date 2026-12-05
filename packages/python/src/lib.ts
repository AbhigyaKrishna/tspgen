import { createTypeSpecLibrary, paramMessage, type JSONSchemaType } from "@typespec/compiler";
import {
  coreEmitterOptionsSchemaProperties,
  coreFeatures,
  defaultHeaderText,
  defineFeatures,
  type LanguageEmitterOptions,
} from "@abhigyakrishna/tspgen-core";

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
    description:
      "Enums decode unknown wire values to pseudo-members named UNKNOWN that keep (and re-encode) the received value.",
  },
  "raw-streams": {
    default: false,
    description:
      "Expose custom declared HTTP streams (HttpStream with bytes or string bodies) as iterables of bytes or str chunks; application code owns record framing.",
  },
  "package-files": {
    default: false,
    description:
      "Emit pyproject.toml and README.md beside the models package, for the packages written to the same directory (options package-name, package-version).",
  },
  "lifecycle-models": {
    default: false,
    description: "Generate lifecycle-specific request/read payload models (HTTP visibility, PATCH optionality).",
  },
});

export type ExtraPolicy = "ignore" | "allow" | "forbid";

/** Opt-in libraries for scalar formats; the defaults keep plain `str`. */
export interface PyLibraries {
  uuid: "str" | "uuid";
  email: "str" | "email-validator";
}

export interface PythonEmitterOptions extends LanguageEmitterOptions {
  package?: string;
  extra?: ExtraPolicy;
  uuid?: PyLibraries["uuid"];
  email?: PyLibraries["email"];
  "package-name"?: string;
  "package-version"?: string;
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
      description:
        "Import path of the generated models package (dotted paths allowed, e.g. petstore.models); files go to the matching directory.",
    },
    extra: {
      type: "string",
      enum: ["ignore", "allow", "forbid"],
      default: "ignore",
      description: "Pydantic handling of unknown JSON properties on models that declare no additional properties.",
    },
    uuid: {
      type: "string",
      enum: ["str", "uuid"],
      default: "str",
      description:
        'String scalars with @format("uuid"): plain str, or the standard library\'s uuid.UUID (validated when decoding).',
    },
    email: {
      type: "string",
      enum: ["str", "email-validator"],
      default: "str",
      description:
        'String scalars with @format("email"): plain str, or pydantic.EmailStr (validated when decoding; needs the email-validator package).',
    },
    "package-name": {
      type: "string",
      nullable: true,
      pattern: "^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$",
      description:
        "Distribution name in pyproject.toml (features.package-files); by default the models package's, with hyphens.",
    },
    "package-version": {
      type: "string",
      nullable: true,
      pattern: "^[0-9][0-9A-Za-z.+!-]*$",
      default: "0.1.0",
      description: "Distribution version in pyproject.toml (features.package-files).",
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
      messages: {
        default: paramMessage`Python name '${"name"}' is generated from both '${"first"}' and '${"second"}'.`,
      },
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
    "duplicate-version": {
      severity: "error",
      messages: {
        default: paramMessage`Versions '${"first"}' and '${"second"}' both become '${"name"}' in Python package names; rename one, or generate a single version.`,
      },
    },
    "invalid-package": {
      severity: "error",
      messages: { default: paramMessage`'${"name"}' is not a valid Python package import path.` },
    },
  },
  emitter: { options: optionsSchema as unknown as JSONSchemaType<PythonEmitterOptions> },
});

export const reportDiagnostic: typeof $lib.reportDiagnostic = (...args) => $lib.reportDiagnostic(...args);
