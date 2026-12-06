[← Documentation](README.md) · [Architecture](architecture.md) · [Customizing Output](customizing-output.md)

# Adding a Language or Library

> [!IMPORTANT]
> Read [Architecture](architecture.md) first—it covers the three package layers (`core → language → framework`), helper placement, and how diagnostics are split across libraries.

## Adding a Client or Server Target (Existing Language)

Publish a package whose default export satisfies `Target<LanguageIR>` (`name`, `kind`, `language`, `templates`, `helpers`, `optionsSchema`, `files(ir, ctx)`), then reference it in `tspconfig.yaml` under `targets:`. See [`packages/kotlin-ktor-client`](../packages/kotlin-ktor-client) for a compact reference implementation.

A target can also:
- Declare its own feature gates with `features` (a `FeatureSet`, automatically merged into `optionsSchema.properties.features` and read from `ctx.features` inside `files(ir, ctx)`).
- Declare `movedOptions` to emit helpful `option-moved` diagnostics when renaming keys across releases (checked before validating the target's own options).

```ts
import { defineFeatures, type Target } from "@abhigyakrishna/tspgen-core";
import type { KotlinIR } from "@abhigyakrishna/tspgen-kotlin";

export default {
  name: "my-server",
  kind: "server",
  language: "kotlin",
  files(ir, ctx) {
    return ctx.features.values.retries ? [/* ... */] : [/* ... */];
  },
  features: defineFeatures({
    retries: { default: false, description: "Retry failed requests." },
  }),
  movedOptions: { "old-key": "new-key" },
} satisfies Target<KotlinIR>;
```

## Adding a Go Server or Client Target

A Go server target only needs to supply a `GoServerTransport` (router type, route syntax, path parameter access, and templates for route registration and `NewHandler`) to `planServerFiles`; the shared server kit in `@abhigyakrishna/tspgen-go` generates everything else.

- Reference transports: [`packages/go-nethttp-server`](../packages/go-nethttp-server) and [`packages/go-gin-server`](../packages/go-gin-server).
- Minimal single-file example: [`packages/go/test/custom-target.test.ts`](../packages/go/test/custom-target.test.ts).
- Client targets reuse `httpOperationPlan` and the shared `go/http/*` templates.

See the [Go internals README](../packages/go/README.md#adding-a-go-target) for the full transport contract.

## Adding a New Language Emitter

Create a package with:

1. A `LanguageModule` defining:
   - `name` — the language identifier (e.g. `"rust"`, `"csharp"`).
   - `transform(apiIR) → YourIR` — lowers the shared `ApiIR` into your language's IR.
   - `templates` and `helpers` — base Eta templates and rendering utilities.
   - `format` *(optional)* — source formatter hook.
   - `ir` (`IrCapabilities`) — declares the optional `ApiIR` shapes your emitter handles (e.g. `{ tuples: true, wireEncodings: true, xml: true, uniqueGroups: true }`).
2. A built-in models target.
3. A TypeSpec `$onEmit` entrypoint that delegates to `runPipeline` from `@abhigyakrishna/tspgen-core`.

Everything in core—IR extraction, plugins, layered template resolution, target loading, option validation, and `.generated-manifest.json` cleanup—is reused unchanged.
