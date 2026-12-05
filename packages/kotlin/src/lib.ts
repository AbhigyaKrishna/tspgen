import { createTypeSpecLibrary, paramMessage, type JSONSchemaType } from "@typespec/compiler";
import {
  coreEmitterOptionsSchemaProperties,
  coreFeatures,
  defaultHeaderText,
  defineFeatures,
  movedOptionSchemas,
  type CoreEmitterOptions,
  type MovedOptions,
  type TargetSpec,
} from "@abhigyakrishna/tspgen-core";

export type EnumMemberNaming = "UPPER_SNAKE" | "PascalCase";

export const KOTLIN_EMITTER = "@abhigyakrishna/tspgen-kotlin";

export const kotlinFeatures = defineFeatures({
  "raw-streams": {
    default: false,
    description:
      "Expose custom declared HTTP streams as flows of byte arrays or text chunks; application code owns record framing.",
  },
  "lifecycle-models": {
    default: false,
    description:
      "Generate lifecycle-specific request/read payloads, including PATCH optionality. Template models are specialized per instance.",
  },
  "precise-numbers": {
    default: true,
    description:
      "Use exact JSON number serializers for integer, numeric, decimal and decimal128; preserve explicit string encodings.",
  },
  "numeric-enums": {
    default: true,
    description:
      "Represent numeric and mixed enums as enum classes with exact JSON serializers instead of numeric aliases.",
  },
  "open-enums": {
    default: true,
    description: "Represent extensible string unions as value classes with constants for known values.",
  },
  "optional-presence": {
    default: false,
    description:
      "Represent optional nullable model fields as OptionalValue<T>, distinguishing absent from explicit null.",
  },
  "strict-optionals": {
    default: true,
    description:
      "Represent all optional model fields as OptionalValue<T>, preserving absence and rejecting explicit null for non-nullable fields.",
  },
  "untagged-unions": {
    default: true,
    description: "Generate sealed wrappers with JSON serializers for untagged unions. Ambiguous JSON is rejected.",
  },
  "package-files": {
    default: false,
    description:
      "Generate build.gradle.kts, settings.gradle.kts and a README.md publishing the generated code as one library (package-name, package-version).",
  },
  ...coreFeatures,
  validation: {
    default: true,
    description:
      "Constraint decorators, including exclusive numeric bounds, as model, scalar collection, HTTP parameter and body checks throwing ModelCheckException (an IllegalArgumentException).",
  },
  "enum-unknown": {
    default: false,
    override: "declaration",
    description:
      "String enums get an UNKNOWN member that unknown wire values decode to (encoding it throws); for clients — servers should reject unknown input.",
  },
});

/** Kotlin emitter option keys moved in 0.2.0. */
export const kotlinMovedOptions: MovedOptions = { validation: "features.validation" };

export interface KotlinEmitterOptions extends CoreEmitterOptions {
  package?: string;
  targets?: TargetSpec[];
  naming?: { "enum-members"?: EnumMemberNaming };
  packages?: { namespace: string; package: string }[];
  errors?: "typed" | "thrown";
  /** Moved to `features.validation` in 0.2.0. */
  validation?: unknown;
  visibility?: "public" | "internal";
  "file-annotations"?: string[];
  "date-time"?: "java.time" | "kotlin.time";
  decimal?: "big-decimal" | "string";
  "union-variants"?: "nested" | "top-level";
  "scalar-style"?: "inline" | "typealias" | "value-class";
  uuid?: "string" | "java" | "kotlin";
  "package-name"?: string;
  "package-version"?: string;
}

const optionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...coreEmitterOptionsSchemaProperties,
    "header-text": {
      ...coreEmitterOptionsSchemaProperties["header-text"],
      default: defaultHeaderText(KOTLIN_EMITTER),
    },
    features: kotlinFeatures.openSchema,
    package: {
      type: "string",
      nullable: true,
      default: "generated",
      description: 'Base Kotlin package (default "generated").',
    },
    targets: {
      type: "array",
      nullable: true,
      description: "Server/client targets: a package name or path, optionally mapped to target options.",
      items: {
        anyOf: [
          { type: "string" },
          { type: "object", minProperties: 1, maxProperties: 1, additionalProperties: { type: "object" } },
        ],
      },
    },
    naming: {
      type: "object",
      nullable: true,
      additionalProperties: false,
      description: "Naming conventions for generated Kotlin identifiers.",
      properties: {
        "enum-members": {
          type: "string",
          enum: ["UPPER_SNAKE", "PascalCase"],
          nullable: true,
          description: "Casing of generated enum constant names (default UPPER_SNAKE).",
        },
      },
    },
    packages: {
      type: "array",
      nullable: true,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["namespace", "package"],
        properties: { namespace: { type: "string" }, package: { type: "string" } },
      },
      description:
        'TypeSpec namespace → Kotlin package, e.g. [{ namespace: "Shop.Graph", package: "com.acme.graph" }]; longest prefix wins.',
    },
    errors: {
      type: "string",
      enum: ["typed", "thrown"],
      nullable: true,
      default: "typed",
      description: "typed (default): …Exception per error body; thrown: error responses are documentation only.",
    },
    "date-time": {
      type: "string",
      enum: ["java.time", "kotlin.time"],
      nullable: true,
      default: "java.time",
      description:
        "java.time (default): Instant, OffsetDateTime, LocalDate, LocalTime, Duration from java.time with generated " +
        "ISO-8601 serializers; kotlin.time: kotlin.time.Instant/Duration and kotlinx.datetime dates.",
    },
    decimal: {
      type: "string",
      enum: ["big-decimal", "string"],
      nullable: true,
      default: "big-decimal",
      description:
        "decimal/decimal128 as java.math.BigDecimal (default; generated serializer writes a JSON string, reads a string or number) or String.",
    },
    uuid: {
      type: "string",
      enum: ["string", "java", "kotlin"],
      nullable: true,
      default: "string",
      description:
        'String scalars with @format("uuid"): String (default); java: java.util.UUID with a generated serializer ' +
        "(canonical text, malformed values rejected); kotlin: kotlin.uuid.Uuid with kotlinx.serialization's built-in " +
        "serializer (generated files opt in to ExperimentalUuidApi; Kotlin 2.0.20+, kotlinx.serialization 1.7.2+).",
    },
    "scalar-style": {
      type: "string",
      enum: ["inline", "typealias", "value-class"],
      nullable: true,
      default: "inline",
      description:
        "User scalars (scalar PetId extends string): inline (the base type), typealias PetId = String, or @JvmInline value class PetId(val value: String). Per scalar: @meta scalarStyle.",
    },
    "union-variants": {
      type: "string",
      enum: ["nested", "top-level"],
      nullable: true,
      default: "nested",
      description:
        "nested (default): variant models only a sealed union references are declared inside it, named after the " +
        "variant key (NodeSource.Catalog); top-level: every variant is its own file.",
    },
    visibility: {
      type: "string",
      enum: ["public", "internal"],
      nullable: true,
      default: "public",
      description:
        "Modifier on every generated top-level declaration, targets' included; public renders none. internal " +
        "requires all generated code (models and every target's output) to compile in ONE Gradle module: it " +
        "breaks layouts where models-output-dir / a target's output-dir point at different modules.",
    },
    "package-name": {
      type: "string",
      nullable: true,
      pattern: "^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$",
      description:
        'features.package-files: the library\'s Maven coordinates, "group:artifact" (default "<package>:<last segment of package>").',
    },
    "package-version": {
      type: "string",
      nullable: true,
      minLength: 1,
      default: "0.1.0",
      description: "features.package-files: the library's version.",
    },
    "file-annotations": {
      type: "array",
      items: { type: "string" },
      nullable: true,
      default: [],
      description:
        'Extra @file: annotations, e.g. Suppress("unused") or @file:Suppress("unused") (a leading "@file:" is ' +
        "stripped). Applies to every generated Kotlin file, targets included, after UseSerializers; must not " +
        "repeat it.",
    },
    ...movedOptionSchemas(kotlinMovedOptions),
  },
  required: [],
} as const;

export const $lib = createTypeSpecLibrary({
  name: "@abhigyakrishna/tspgen-kotlin",
  diagnostics: {
    "unsupported-union": {
      severity: "warning",
      messages: {
        default: paramMessage`Union '${"id"}' cannot be represented precisely in Kotlin; it is emitted as JsonElement.`,
      },
    },
    "numeric-enum": {
      severity: "warning",
      messages: {
        default: paramMessage`Enum '${"id"}' has numeric values; it is emitted as a typealias to ${"type"}.`,
      },
    },
    "additional-properties": {
      severity: "warning",
      messages: {
        default: paramMessage`Model '${"id"}' allows additional properties; they are not represented in Kotlin.`,
      },
    },
    "duplicate-type-name": {
      severity: "error",
      messages: {
        default: paramMessage`Kotlin type '${"fqn"}' is generated from both '${"first"}' and '${"second"}'. Use @Kotlin.name or @Kotlin.packageName to disambiguate.`,
      },
    },
    "sse-message-conflict": {
      severity: "error",
      messages: {
        default: paramMessage`Model '${"id"}' is generated as '${"fqn"}', the class untyped server-sent events map to. Rename it with @Kotlin.name.`,
      },
    },
    "model-check-exception-conflict": {
      severity: "error",
      messages: {
        default: paramMessage`Model '${"id"}' is generated as '${"fqn"}', the exception the generated checks throw. Rename it with @Kotlin.name.`,
      },
    },
    "unsupported-xml": {
      severity: "warning",
      messages: {
        default: paramMessage`Operation '${"operation"}' is skipped: its XML body cannot be generated (${"reason"}).`,
      },
    },
    "ambiguous-route": {
      severity: "warning",
      messages: {
        default: paramMessage`Operations ${"operations"} share the route ${"route"} and differ neither by response nor by request content types; the Ktor server only reaches the first.`,
      },
    },
    "mock-sample": {
      severity: "warning",
      messages: {
        default: paramMessage`The mock of '${"operation"}' throws NotImplementedError: ${"reason"}.`,
      },
    },
    "http-file-conflict": {
      severity: "error",
      messages: {
        default: paramMessage`Model '${"id"}' is generated as '${"fqn"}', the class the API's file types map to. Rename it with @Kotlin.name.`,
      },
    },
  },
  emitter: { options: optionsSchema as unknown as JSONSchemaType<KotlinEmitterOptions> },
});

export const reportDiagnostic: typeof $lib.reportDiagnostic = (...args) => $lib.reportDiagnostic(...args);
