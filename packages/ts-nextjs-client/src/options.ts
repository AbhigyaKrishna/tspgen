import {
  apiVersionOptionSchema,
  defineFeatures,
  type ApiVersionOption,
  type MovedOptions,
} from "@abhigyakrishna/tspgen-core";

export const nextClientFeatures = defineFeatures({
  effect: {
    default: false,
    description:
      "Companion Effect 4 client (Effect methods and Stream event streams); schemas use emitter features.effect when enabled.",
  },
  "server-actions": { default: true, description: "Server Actions for non-GET operations (grouped style only)." },
  "server-only": {
    default: true,
    description:
      'Grouped style: `import "server-only"` at the top of client/actions/server-client.ts, so importing it from a Client Component fails the Next.js build (needs server-actions).',
  },
  "react-query": {
    default: true,
    description:
      "TanStack Query keys, queryOptions and hooks (flat style: queries.ts + hooks.ts); needs @tanstack/react-query.",
  },
  hooks: {
    default: true,
    description:
      "hooks.ts: React context, <Service>ClientProvider, use<Service>Client and the query/mutation hooks. false keeps only the server-safe queries.ts (needs react-query).",
  },
  paging: {
    default: true,
    description:
      "<op>Pages / <op>Items async iterators (Effect: Streams; React Query: useInfinite hooks) for @list operations, following next links, continuation tokens, offsets or page indexes.",
  },
  validate: {
    default: true,
    description:
      "Flat style: check request bodies, query objects and constrained path parameters with zod before fetch; needs features.zod on the TypeScript emitter.",
  },
  "qualified-names": {
    default: false,
    description:
      "Flat style: operations of one service sharing a name are prefixed with their interface's name (widgetsGet) instead of being an error.",
  },
  "error-getters": {
    default: true,
    description: "Flat style: isUnauthorized/isForbidden/isNotFound/isConflict getters on the error class.",
  },
  "page-links": {
    default: false,
    description:
      "<op>PrevPage / <op>FirstPage / <op>LastPage methods fetching the page a page's @prevLink / @firstLink / @lastLink points to, for @list operations following next links (needs paging).",
  },
  retry: {
    default: false,
    description:
      "retry option (client config and per call): retries 408/429/500/502/503/504 answers and connection errors with exponential backoff and jitter, honouring Retry-After; idempotent methods only unless unsafeMethods, never streamed bodies. Off until the option is set.",
  },
  "head-as-boolean": {
    default: false,
    description:
      "HEAD operations return a boolean: true for 2xx, false for 404; other statuses throw. Response headers are not returned.",
  },
  "request-helpers": {
    default: false,
    description:
      "conditions call option (If-Match / If-None-Match / If-Modified-Since / If-Unmodified-Since from ETags and dates) for operations declaring those headers; Repeatability-Request-ID / Repeatability-First-Sent filled in when left out, the same in every retry; application/merge-patch+json bodies take null for any property (removes it).",
  },
  opentelemetry: {
    default: false,
    description:
      'Each request runs in an OpenTelemetry CLIENT span named by its route template ("GET /pets/{id}") with the trace context injected into its headers; uses only @opentelemetry/api (the global tracer provider and propagator).',
  },
});

export type NextClientFeatures = Record<keyof typeof nextClientFeatures.defs, boolean>;

/** Next.js client option keys moved in 0.2.0. */
export const nextClientMovedOptions: MovedOptions = {
  "react-query": "features.react-query",
  "server-actions": "features.server-actions",
  validate: "features.validate",
};

export interface NextClientOptions {
  "base-url-env": string;
  "client-style": "grouped" | "flat";
  /** Default: `<Service>Error` (see flatErrorClassName). */
  "error-class"?: string;
  "error-model"?: string;
  /** React Query: first element of every generated query key. */
  "query-key-prefix"?: string;
  /** Send the selected version of a @versioned service in this header or query parameter (absent: nothing is sent). */
  "api-version"?: ApiVersionOption;
  /** On/off gates; every key is filled from its default. */
  features: NextClientFeatures;
}

export const nextClientOptionsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    "base-url-env": {
      type: "string",
      default: "API_BASE_URL",
      description: "Environment variable holding the API base URL for Server Actions.",
    },
    "client-style": {
      type: "string",
      enum: ["grouped", "flat"],
      default: "grouped",
      description: "grouped: client/ with per-group classes, hooks, actions; flat: client.ts with one class.",
    },
    "error-class": {
      type: "string",
      description:
        'Error class of the flat client (default "<Service>Error", after the first service when there are several).',
    },
    "error-model": {
      type: "string",
      description: "Model (TypeScript name or TypeSpec id) whose fields the flat client's error class exposes.",
    },
    "api-version": apiVersionOptionSchema,
    "query-key-prefix": {
      type: "string",
      description:
        'React Query: prepended as the first element of every generated query key (e.g. "api" → ["api", "PetStore", …]).',
    },
  },
};
