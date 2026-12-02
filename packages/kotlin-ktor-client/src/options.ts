import { apiVersionOptionSchema, defineFeatures, type ApiVersionOption } from "@abhigyakrishna/tspgen-core";

export const ktorClientFeatures = defineFeatures({
  streaming: {
    default: false,
    description: "Add scoped Stream methods for single raw binary responses, with a ByteReadChannel consumer.",
  },
  "ignore-unknown-keys": {
    default: true,
    description: "Ignore response fields the models don't declare (false: they fail decoding with SerializationException).",
  },
  "encode-defaults": {
    default: false,
    description:
      "Write optional properties equal to their default in request bodies (kotlinx's encodeDefaults); required ones are always written.",
  },
  paging: {
    default: true,
    description: "Add <op>Pages / <op>Items Flow helpers to @list operations, following next links, continuation tokens, offsets or page indexes.",
  },
  auth: {
    default: true,
    description: "Generate a <Service>Auth credential-provider parameter from @useAuth.",
  },
  opentelemetry: {
    default: false,
    description:
      "<svc>Defaults(…) also installs the OpenTelemetry Ktor client instrumentation (KtorClientTelemetry, io.opentelemetry.instrumentation:opentelemetry-ktor-3.0) with its openTelemetry parameter (default GlobalOpenTelemetry.get()).",
  },
});

export type KtorClientFeatures = Record<keyof typeof ktorClientFeatures.defs, boolean>;

export interface KtorClientOptions {
  package?: string;
  "sse-max-size": number;
  "max-response-size"?: number;
  "max-error-size"?: number;
  /** Send the selected version of a @versioned service in this header or query parameter (absent: nothing is sent). */
  "api-version"?: ApiVersionOption;
  /** On/off gates; every key is filled from its default by core's loadTargets. */
  features: KtorClientFeatures;
}

export const ktorClientOptionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    package: {
      type: "string",
      description: 'Client package (default "<package>.client").',
    },
    ...Object.fromEntries(
      ["max-response-size", "max-error-size"].map((key) => [
        key,
        {
          type: "integer",
          minimum: 0,
          maximum: 2147483646,
          default: 0,
          description:
            "Maximum buffered body bytes (0: unlimited). Streaming successes are not buffered. Oversize bodies raise ApiException with the HTTP status.",
        },
      ]),
    ),
    "api-version": apiVersionOptionSchema,
    "sse-max-size": {
      type: "integer",
      minimum: 1024,
      maximum: 2147483647,
      default: 1048576,
      description:
        "Longest server-sent event line and event data the client accepts, in bytes (MAX_SSE_SIZE); longer ones fail the stream.",
    },
  },
};
