# Adding a language or library

Read [Architecture](architecture.md) first: it covers the layers, where helpers go, and how diagnostics are split.

- **New server/client library for an existing language:** publish a package whose default export is a
  `Target<KotlinIR>` (`name`, `kind`, `language: "kotlin"`, `templates`, `helpers`, `optionsSchema`,
  `files(ir, ctx)`), then list it under `targets`. See `packages/kotlin-ktor-client` for a compact example. A
  target can declare its own on/off gates with `features` (a `FeatureSet`, merged into `optionsSchema.properties.features`
  and read from `ctx.features` in `files(ir, ctx)`) and rename option keys moved since an earlier release with
  `movedOptions` (checked before the target's own options are validated):
  ```ts
  export default {
    name: "my-server",
    kind: "server",
    language: "kotlin",
    files(ir, ctx) { return ctx.features.values.retries ? [/* … */] : [/* … */]; },
    features: defineFeatures({ retries: { default: false, description: "Retry failed requests." } }),
    movedOptions: { "old-key": "new-key" },
  } satisfies Target<KotlinIR>;
  ```
- **New Go server or client:** a Go server target supplies only a `GoServerTransport` (router type, route
  syntax, path parameter access, templates for route registration and `NewHandler`) to `planServerFiles`; the
  shared server kit in `@abhigyakrishna/tspgen-go` generates everything else. `packages/go-nethttp-server` and
  `packages/go-gin-server` are the reference transports, and `packages/go/test/custom-target.test.ts` builds one
  in a single file. Client targets reuse `httpOperationPlan` and the shared `go/http/*` templates; see the
  [Go internals README](../packages/go/README.md#adding-a-go-target).
- **New language:** create an emitter package with a `LanguageModule` (`transform(apiIR) → YourIR`,
  base `templates`, `helpers`, optional `format`, and `ir`: the optional `ApiIR` shapes it supports, such as
  `{ tuples: true, wireEncodings: true }`; `xml` adds XML names and `uniqueGroups` makes same-named interfaces unique) and a built-in models target, and call `runPipeline`
  from `$onEmit`. Core (IR, plugins, templates, targets, manifest) is reused unchanged.
