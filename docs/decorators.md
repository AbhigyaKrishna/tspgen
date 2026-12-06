[← Documentation](README.md) · [Language Metadata (`@meta`)](language-metadata.md) · [Type Mapping](type-mapping.md)

# Decorators

Four language emitters ship dedicated TypeSpec decorator libraries for renaming declarations, mapping to external types, adding annotations/derives, and overriding packages/modules—without coupling your shared API contract to any one language (you can apply them via `@@` augment decorators in a separate `.tsp` file).

| Capability | Kotlin (`@Kotlin.*`) | TypeScript (`@TS.*`) | Java (`@Java.*`) | Rust (`@Rust.*`) |
|---|---|---|---|---|
| Rename declaration / property / operation | `@Kotlin.name("…")` | `@TS.name("…")` | `@Java.name("…")` | `@Rust.name("…")` |
| Map to an external type (skips codegen) | `@Kotlin.type("fqn")` | `@TS.type("Name", "module?")` | `@Java.type("fqn")` | `@Rust.type("path")` |
| Add annotations / attributes / derives | `@Kotlin.annotate("@…")` | — *(use `@meta` `jsdoc`)* | `@Java.annotate("@…")` | `@Rust.derive("…")`, `@Rust.attr("#[…]")` |
| Place declaration in another package / module | `@Kotlin.packageName("…")` | — | `@Java.packageName("…")` | `@Rust.moduleName("…")` |

> [!TIP]
> For Go, Python, and target-specific hints across all languages (such as `wrap`, `routeSet`, `webSocket`, `next`, `staleTime`, or per-declaration feature toggles), use [`@meta`](language-metadata.md) (namespace `TspGen`).

## Kotlin (`@Kotlin.*`)

```tsp
import "@tspgen/kotlin";

@Kotlin.name("Customer")                   // rename the generated declaration, property, or operation
@Kotlin.annotate("@Suppress(\"unused\")")  // add annotations (repeatable)
model User {
  @Kotlin.type("java.util.UUID") id: string;   // map to any Kotlin type (import added automatically)
}

@Kotlin.packageName("com.acme.shared")     // place a model, enum, or union in another package
model Money { amount: string; }
```

- `@Kotlin.type` on a templated model maps every instance with its type arguments (`@@Kotlin.type(Shop.Page, "com.acme.core.Page")` → `Page<Node>`).
- `@Kotlin.type` on a scalar maps every use of that scalar (`@@Kotlin.type(Shop.isoInstant, "com.acme.core.IsoInstant")`).
- Mapped types are never generated.

## TypeScript (`@TS.*`)

```tsp
import "@tspgen/typescript";

@TS.name("Customer")
model User {
  @TS.type("Decimal", "decimal.js") balance: string;  // external package import
  @TS.type("Date") createdAt: string;                 // global type (module optional)
}
```

- `@TS.name("Customer")` renames a generated type (invalid identifiers or path-traversal values fail with `invalid-name`).
- `@TS.type("Decimal", "decimal.js")` maps a model, scalar, enum, union, or property to an external type (`module` is optional).
- A module specifier starting with `.` is resolved relative to the **emitter's output root** and rebased into a proper relative import for every generated file; bare package names are used verbatim.
- `@TS.type` on a templated model maps every instance with its arguments (`@@TS.type(Shop.Page, "Page", "../page")` → `Page<Node>`, imported from `../page` relative to the output root). Mapped types are never generated.

> [!NOTE]
> Relative `@TS.type` modules (starting with `.`) are resolved from the emitter's output root and rebased per file, so imports work consistently whether a generated file lives at the root (`types.ts`) or in a subdirectory (`models/<Name>.ts`, `api/*.ts`).

## Java (`@Java.*`)

Java supports the same decorator set as Kotlin under `@Java.*`:

```tsp
import "@tspgen/java";

@Java.name("Customer")
@Java.annotate("@java.lang.SuppressWarnings(\"unused\")")
model User {
  @Java.type("java.util.UUID") id: string;
}

@Java.packageName("com.acme.shared")
model Money { amount: string; }
```

## Rust (`@Rust.*`)

```tsp
import "@tspgen/rust";

@Rust.name("Customer")
@Rust.derive("Eq")
@Rust.attr("#[allow(clippy::all)]")
model User {
  @Rust.type("uuid::Uuid") id: string;
}

@Rust.moduleName("shared")
model Money { amount: string; }
```

## Interop with TCGC (`@azure-tools/typespec-client-generator-core`)

`tspgen` **deliberately does not execute** decorators from `@azure-tools/typespec-client-generator-core` (TCGC), such as `@clientName`, `@access`, `@usage`, or `@flattenProperty`.

- **Why:** TCGC is client-only and designed around Azure SDK conventions, whereas `tspgen` emits both clients and servers from a single contract without coupling to Azure libraries.
- **What to use instead:** Use `@Kotlin.*`, `@TS.*`, `@Java.*`, and [`@meta`](language-metadata.md) (for Go, Python, and target-specific hints). Just like a TCGC `client.tsp` file, you can keep language-specific overrides out of your main contract by applying them with `@@` augment decorators in a separate `.tsp` file.
- **Migrating an existing TCGC spec:** Unknown decorators—including TCGC decorators—are preserved as metadata on `ApiIR`, so a project-local [plugin](customizing-output.md) can read `@clientName` (or any custom decorator) during `transformIR` if you need compatibility with an existing spec.
