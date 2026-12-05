import { createTypeSpecLibrary, paramMessage, type JSONSchemaType } from "@typespec/compiler";
import {
  coreEmitterOptionsSchemaProperties,
  coreFeatures,
  defaultHeaderText,
  defineFeatures,
  type LanguageEmitterOptions,
} from "@abhigyakrishna/tspgen-core";

export const JAVA_EMITTER = "@abhigyakrishna/tspgen-java";

export type JavaVersion = "11" | "17" | "21";
export type JavaSerializer = "jackson" | "gson";
export type ExtraPolicy = "ignore" | "allow" | "forbid";
export type JavaUuidMode = "string" | "java";

export const javaFeatures = defineFeatures({
  ...coreFeatures,
  validation: {
    default: true,
    override: "declaration",
    description:
      "Generate model and parameter constraint validation checks (minLength, maxLength, bounds, pattern, literals, integer ranges).",
  },
  "enum-unknown": {
    default: false,
    override: "declaration",
    description:
      "Enums decode unknown wire values to UNKNOWN value instances that keep and re-encode the received value.",
  },
  "optional-presence": {
    default: false,
    override: "declaration",
    description:
      "Use OptionalValue<T> for optional nullable properties so absent keys and explicit JSON null are distinct.",
  },
  "raw-streams": {
    default: false,
    description:
      "Expose custom declared HTTP streams (HttpStream with bytes or string bodies) as raw InputStream or Stream<String> chunks; application code owns record framing.",
  },
  "lifecycle-models": {
    default: false,
    description: "Generate lifecycle-specific request/read payload models (HTTP visibility, PATCH optionality).",
  },
  "package-files": {
    default: false,
    description:
      "Emit build.gradle.kts, settings.gradle.kts and README.md beside the generated packages (options package-name, package-version).",
  },
});

export interface JavaEmitterOptions extends LanguageEmitterOptions {
  package?: string;
  "java-version"?: JavaVersion;
  serializer?: JavaSerializer;
  extra?: ExtraPolicy;
  uuid?: JavaUuidMode;
  "package-name"?: string;
  "package-version"?: string;
}

const optionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...coreEmitterOptionsSchemaProperties,
    "header-text": { ...coreEmitterOptionsSchemaProperties["header-text"], default: defaultHeaderText(JAVA_EMITTER) },
    features: javaFeatures.openSchema,
    package: {
      type: "string",
      default: "generated.models",
      description:
        "Java package of the generated models (e.g. com.acme.pets.models); files go to the matching directory.",
    },
    "java-version": {
      type: "string",
      enum: ["11", "17", "21"],
      default: "17",
      description:
        "Target Java language level: 11 (classes/interfaces), 17 (sealed interfaces and records), or 21 (Java 21 pattern matching and virtual-thread helpers).",
    },
    serializer: {
      type: "string",
      enum: ["jackson", "gson"],
      default: "jackson",
      description:
        "JSON serialization library used by ModelJson: jackson (Jackson 2 ObjectMapper) or gson (Google Gson).",
    },
    extra: {
      type: "string",
      enum: ["ignore", "allow", "forbid"],
      default: "ignore",
      description: "How models without additional properties handle unknown JSON fields when decoding.",
    },
    uuid: {
      type: "string",
      enum: ["string", "java"],
      default: "string",
      description:
        'String scalars with @format("uuid"): plain String, or java.util.UUID (canonical 36-character form validated on decode).',
    },
    "package-name": {
      type: "string",
      nullable: true,
      pattern: "^[A-Za-z0-9._-]+:[A-Za-z0-9._-]+$",
      description:
        "Maven coordinates group:artifact for build.gradle.kts (features.package-files); derived from package by default.",
    },
    "package-version": {
      type: "string",
      nullable: true,
      pattern: "^[0-9][0-9A-Za-z._+-]*$",
      default: "0.1.0",
      description: "Artifact version in build.gradle.kts (features.package-files).",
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
  name: JAVA_EMITTER,
  diagnostics: {
    "unsupported-type": {
      severity: "error",
      messages: { default: paramMessage`Cannot generate Java type '${"id"}': ${"reason"}.` },
    },
    "unsupported-operation": {
      severity: "warning",
      messages: { default: paramMessage`Skipping Java operation '${"id"}': ${"reason"}.` },
    },
    "duplicate-name": {
      severity: "error",
      messages: { default: paramMessage`Java name '${"name"}' is generated from both '${"first"}' and '${"second"}'.` },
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
        default: paramMessage`Java does not recognize encoding '${"encoding"}' on '${"target"}'; using the default wire representation.`,
      },
    },
    "duplicate-version": {
      severity: "error",
      messages: {
        default: paramMessage`Versions '${"first"}' and '${"second"}' both become '${"name"}' in Java package names; rename one, or generate a single version.`,
      },
    },
    "invalid-package": {
      severity: "error",
      messages: { default: paramMessage`'${"name"}' is not a valid Java package name.` },
    },
  },
  emitter: { options: optionsSchema as unknown as JSONSchemaType<JavaEmitterOptions> },
});

export const reportDiagnostic: typeof $lib.reportDiagnostic = (...args) => $lib.reportDiagnostic(...args);
