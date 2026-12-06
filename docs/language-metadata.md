[← Documentation](README.md) · [Decorators](decorators.md) · [Options](options.md)

# Language-Specific Metadata (`@meta`)

Attach code-generation hints for a specific language or framework target using `@meta(scope, data)` from namespace `TspGen` (available automatically whenever any tspgen emitter library is imported).

```tsp
using TspGen;

@meta("kotlin", #{ annotations: #["@Entity"], imports: #["jakarta.persistence.Entity"], table: "pets" })
@meta("typescript", #{ features: #{ readonly: true } })
model Pet { id: int64; }
```

> [!TIP]
> Keep language hints completely out of your shared API contract by applying augment decorators (`@@meta`) in a separate entry file:
>
> ```tsp
> // kotlin.tsp — compile this file instead of main.tsp
> import "@tspgen/kotlin";
> import "./main.tsp";
> using TspGen;
>
> @@meta(PetStore.Pets.remove, "kotlin:ktor-server", #{ authenticate: "api" });
> @@meta(PetStore.Toy, "kotlin", #{ implements: #["java.io.Serializable"] });
> ```

## Scopes & Inheritance

```mermaid
flowchart LR
  subgraph Scope["Scope Precedence (later wins, arrays concat)"]
    S1["* (all languages)"] --> S2["language (e.g. kotlin)"] --> S3["language:target (e.g. kotlin:ktor-server)"]
  end

  subgraph Decl["Declaration Inheritance"]
    D1["Enclosing Namespace(s)"] --> D2["Interface"] --> D3["Operation"]
    D1 -. "features key only" .-> D4["Model / Enum / Union"]
  end
```

Valid scopes: `"*"`, a language (`"kotlin"`, `"typescript"`, `"go"`, `"python"`, `"java"`, `"rust"`), or a target (`"kotlin:ktor-server"`, `"typescript:ts-nextjs-client"`, `"rust:rust-axum-server"`, etc.).

- **Resolution order:** `"*"` → `<language>` → `<language>:<target>`, merged key by key (later wins; arrays concatenate; `features` objects merge key by key).
- **Operations & interfaces** inherit every `@meta` key from enclosing namespaces (outermost first), then interface, then operation.
- **Models, enums, and unions** inherit only the `features` key from enclosing namespaces; other namespace-level keys do not apply to them.
- **Validation:**
  - `wrap`, `routeSet`, and `features.nest-routes` require `routing-style: dsl` on Ktor server (other styles fail with a hard error rather than silently dropping guards).
  - `webSocket` metadata and handshake shapes are validated as hard errors.
  - Other built-in keys warn `invalid-meta` on wrong types; unknown keys pass through untouched for custom templates and plugins.

---

## Built-in Keys Reference

### Cross-Language Keys

| Scope | Key | Applies To | Effect |
|---|---|---|---|
| `*` / any language | `features: #{ <key>: boolean }` | namespaces, interfaces, operations, models, enums, unions, scalars | Overrides any feature with an `@meta` override (`docs`, `generics`, `enum-unknown`, Go `validation`/`defaults`/`validator`, TypeScript `readonly`; see [Options reference](options.md)). |
| `*` / `kotlin` / `typescript` | `notBlank: boolean` | string properties | Emits `x.isNotBlank()` in Kotlin (with or without `features.validation`) and `.regex(/\S/)` in TypeScript Zod schemas. (`@minLength(1)` alone checks `isNotEmpty()`, matching the wire contract.) |
| `kotlin:ktor-client` / `typescript` / `go` / `python` / `java` / `rust` | `webSocket: boolean` | GET operations, groups, namespaces | Emits a WebSocket client/server operation instead of a buffered HTTP method. |

### Kotlin & Ktor Keys

| Scope | Key | Applies To | Effect |
|---|---|---|---|
| `kotlin` | `annotations: string[]` | types, properties, enum members, operations | Annotation lines added to declarations. |
| `kotlin` | `imports: string[]` | types | Extra imports added to the file. |
| `kotlin` | `implements: string[]` | models, sealed hierarchies | Extra supertypes (FQNs; auto-qualified on name clashes). |
| `kotlin` | `checks: string[]` | models | Statements appended to `init { }` (`init` is reserved in TypeSpec); throw `ModelCheckException("…")` so Ktor answers `FailedCheck` with the message. |
| `kotlin` | `scalarStyle: "inline" \| "typealias" \| "value-class"` | scalars | Overrides `scalar-style` per scalar. |
| `kotlin:ktor-server` / `kotlin:ktor-client` | `annotations: string[]` | operations, groups | Annotations on service or client methods. |
| `kotlin:ktor-server` | `authenticate: string \| string[]` | operations, groups | Wraps route in `authenticate(...) { }` (replaces any wrapper generated from `@useAuth`). |
| `kotlin:ktor-server` | `wrap: string[]` | namespaces, groups, operations | Route-builder wrappers applied outermost-first (`dsl` style); duplicates are deduplicated and shared prefixes share one block. |
| `kotlin:ktor-server` | `imports: string[]` | namespaces, groups, operations | Extra imports added to the routes file (for symbols used in `wrap` or `context`). |
| `kotlin:ktor-server` | `context: { name, type, expr, replaces? }[]` | namespaces, groups, operations | Injects service parameters computed from `expr` (`call` in scope); `replaces` hides replaced non-path HTTP parameters when all exist. |
| `kotlin:ktor-server` | `routeSet: string` | namespaces, groups, operations | Moves routes into `fun Route.<unit><RouteSet>Routes(service)` (`dsl` style; mounted automatically when `features.module: true`). |
| `kotlin:ktor-server` | `multipart: "buffered" \| "streaming" \| "raw"` | namespaces, groups, operations | Overrides the `multipart` target option (see [Uploads](uploads.md)). |
| `kotlin:ktor-server` | `maxUploadSize: integer` | namespaces, groups, operations | Overrides `max-upload-size` in bytes (larger requests → `413`). |
| `kotlin:ktor-server` | `sse: "text-writer" \| "plugin"` | namespaces, groups, operations | Overrides the `sse` writer mode (see [Server-sent events](server-sent-events.md)). |

### TypeScript & Next.js Keys

| Scope | Key | Applies To | Effect |
|---|---|---|---|
| `typescript` | `readonly: boolean` | properties | Marks property `readonly` (overrides `features.readonly`). On a model, use `features: #{ readonly: true }`. |
| `typescript` | `enumStyle: "union-const" \| "union" \| "enum" \| "const-array"` | enums, string-literal unions | Overrides `enum-style` per declaration. |
| `typescript` | `supertypes: { name, from? }[]` | models | Emits `interface X extends A` (note: inherited members are cast onto the Zod schema, not validated/decoded). |
| `typescript` | `jsdoc: string[]` | declarations, properties | Appends extra JSDoc lines. |
| `typescript` | `values: string` | enums, string-literal unions | Emits `export const <values> = [...] as const; export type X = (typeof <values>)[number]`. |
| `typescript:ts-nextjs-client` | `next: { revalidate?, tags? }` | operations, groups | Default Next.js `fetch` caching options. |
| `typescript:ts-nextjs-client` | `staleTime: number` | GET operations, groups | Default `staleTime` in generated TanStack `queryOptions`. |

---

## Reading Metadata in Templates & Plugins

- **Eta templates:** Call `it.h.meta(item)` (language scope) or `it.h.meta(item, "ktor-server")` (target scope).
- **Plugins & custom targets:** Import `resolveMeta(item.meta, language, target)` from `@tspgen/core`.
