[← Documentation](README.md) · [Architecture](architecture.md) · [Extending](extending.md)

# Customizing Output

Tailor generated code at any level—without forking any package:

```mermaid
flowchart LR
  subgraph TPL["Eta Template Precedence (highest wins)"]
    T1["1. template-dir"] --> T2["2. plugins"] --> T3["3. target"] --> T4["4. language"]
  end

  subgraph PLG["Plugin Pipeline Hooks"]
    P1["setup(ctx)"] --> P2["transformIR(ir)"] --> P3["files(files)"]
  end
```

---

## Template Overrides (`template-dir`)

Every generated file is rendered from [Eta](https://eta.js.org) templates addressed by logical name. Place a `.eta` file at the matching relative path inside your `template-dir`, and it takes precedence over plugin, target, and language templates:

### Kotlin & Ktor Templates

| Template | Renders |
|---|---|
| `kotlin/file`, `kotlin/common/header` | File skeleton (header, package, imports, body) and header banner |
| `kotlin/model/{data-class,sealed-interface,enum,typealias,value-class}` | Model declarations (`value-class` for `scalar-style: value-class`) |
| `kotlin/model/{events,sse-message,http-file,api-version}` | Event unions, `SseMessage`, `HttpFile`, `API_VERSION` constant |
| `kotlin/model/model-serializers` | `ModelSerializers.kt` (`java.time`, `BigDecimal`, `modelSerializersModule`) |
| `kotlin/api/{result,exception,api-exception}` | Shared result and exception types |
| `ktor-server/{service,module,support,part-class,errors}` | Server interface, module, runtime helpers, streaming multipart parts, `StatusPages` errors |
| `ktor-server/routes/{dsl,dsl-nodes,dsl-route,resources,resources-route,respond}` | Routing styles and response partials |
| `ktor-client/{client,response,api-client,support}` | Ktor client classes and runtime helpers |

### TypeScript, Next.js & Express Templates

| Template | Renders |
|---|---|
| `ts/file`, `ts/common/header`, `ts/barrel`, `ts/types` | File skeleton, header, barrels, and single-file layout |
| `ts/model/{interface,alias,enum}`, `ts/api/{errors,results}`, `ts/api-version`, `ts/codecs` | Models, shared API types, `API_VERSION`, date/number codecs |
| `ts-nextjs/{core,group,index,auth,sse-runtime,without-undefined}` | Grouped fetch client and shared runtime partials |
| `ts-nextjs/{queries,hooks,actions,action-result,server-client}` | TanStack Query helpers and Next.js Server Actions |
| `ts-nextjs/{flat-client,flat-queries,flat-hooks}` | Flat client (`client.ts`) and its TanStack Query helpers |
| `ts-express/{runtime,service,docs,mocks,main,websocket,index}` | Express 5 server runtime, routers, Swagger UI, mocks, WebSockets |
| `ts-express/runtime/{parameters,bodies,shared-routes,auth,responses,errors}` | Split Express runtime partials included by `ts-express/runtime` |

### Go, Python, Java & Rust Templates

| Template | Renders |
|---|---|
| `go/{file,mod,dependent-mod,readme,runtime,runtime-body,source-body}`, `go/model/*`, `go/http/*`, `go/server/*` | Go models, module files, shared HTTP & server kits |
| `nethttp-client/{operations,method,server-url,retry,runtime}` | Go `net/http` client |
| `nethttp-server/{handler,runtime}`, `gin/{handler,runtime,mod}` | Go `net/http` and Gin servers |
| `python/{api,models,operations,runtime,xml}` and `python/api/{values,codecs,multipart,streams,operations,server}` | Python Pydantic models, operation tables, and split HTTP runtime partials |
| `java/{file,class,enum,open-enum,interface,union,tuple,form,api-version,build-gradle,settings-gradle,readme}` | Java models, Gradle build files, and README |
| `java/runtime/*`, `java/client/*`, `java/server/*` | Shared Java codecs (`ModelJson`, `XmlCodec`), client base, and server dispatcher/mocks |
| `java-httpclient/transport`, `java-okhttp-client/transport`, `java-spring/{controller,websocket}`, `java-jaxrs/{resource,application}` | Java transport and framework adapters |
| `rust/{models-mod,types,submodule,api-version,cargo-toml,readme}`, `rust/partials/*` | Rust `serde` models, submodules, Cargo manifest, and declaration partials |
| `rust/runtime/*`, `rust/client/*`, `rust/server/*` | Shared Rust codecs (`BigInt`, `Decimal`, `OptionalValue`, `xml`), client builders, and server dispatcher/mocks |
| `rust-reqwest/*`, `rust-ureq/*`, `rust-axum/*`, `rust-actix/*` | Rust `reqwest`, `ureq`, Axum, and Actix Web transport/router adapters |

### Template Context Variables

Inside any `.eta` template:
- `it` — the file's data payload.
- `it.ctx.options` — resolved emitter options.
- `it.features` — `{ [key]: boolean }` (target features layered over language features).
- `it.ctx.headerText` — resolved header banner text (or `undefined` when `features.header` is `false`).
- `it.h` — language, target, and plugin helpers (e.g. `it.h.kdoc`, `it.h.str`, `it.h.meta(item)`).

---

## Writing Plugins (`plugins`)

A plugin is an ES module whose default export satisfies `TspGenPlugin`:

```js
// tspgen/audit.js
import { fileURLToPath } from "node:url";

export default {
  name: "audit",
  languages: ["kotlin"],

  // 1. Mutate the language IR
  transformIR(ir) {
    for (const d of ir.declarations) {
      if (d.kind === "data-class") d.annotations.push("@Audited");
    }
  },

  // 2. Add, remove, or modify planned files
  files(files) {
    files.push({ path: "server/README.md", template: "audit/readme", data: {} });
  },

  // 3. Register an extra template layer and helpers (available as it.h.shout)
  templates: fileURLToPath(new URL("./templates", import.meta.url)),
  helpers: { shout: (s) => s.toUpperCase() },

  // 4. Register framework extensions (e.g. a custom Ktor routing style)
  setup(ctx) {
    ctx.registry.register("ktor-server.routing-style", "company", {
      template: "company/routes", // receives { unit, options, extras }
      imports: () => ["io.ktor.server.routing.Route"],
    });
  },

  // 5. Declare custom feature flags (toggled in the language's features: block)
  features: {
    audited: { default: false, description: "Add @Audited to every model." },
  },
};
```

Activate custom routing styles with `routing-style: company`.

> [!NOTE]
> Custom Ktor routes templates receive `extras` (`ServerOpExtras` per operation id). Render `extras[op.id].auth[0]` when present as the route's `authenticate(...)` wrapper. Rendering only provider names from `extras[op.id].authenticate` triggers `auth-wrapper-not-rendered` when an operation uses a `strategy`, `optional = true`, or `auth-providers` expression.

---

## Zero-Build TypeScript Plugins

Plugins and custom targets can be written directly in `.ts`, `.mts`, or `.cts` using Node's native type stripping (Node ≥ 22.18 / 23.6+)—no compilation step required. Keep syntax erasable (no `enum`, `namespace`, or parameter properties; include `.ts` on relative imports; set `"erasableSyntaxOnly": true` in `tsconfig.json`) and use `import type` for tspgen types:

```ts
// tspgen/audit.ts
import type { TspGenPlugin } from "@tspgen/core";
import type { KotlinIR } from "@tspgen/kotlin";
import type { KtorServerMeta } from "@tspgen/kotlin-ktor-server";

export default {
  name: "audit",
  languages: ["kotlin"],
  transformIR(ir) {
    for (const op of ir.services.flatMap((s) => s.groups).flatMap((g) => g.operations)) {
      const server: KtorServerMeta = op.meta["kotlin:ktor-server"] ?? {};
      op.meta = {
        ...op.meta,
        "kotlin:ktor-server": { ...server, wrap: [...(server.wrap ?? []), "audited()"] },
      };
    }
  },
} satisfies TspGenPlugin<KotlinIR>;
```

`KtorServerMeta` types the `kotlin:ktor-server` metadata keys (`wrap`, `imports`, `context`, `authenticate`, `routeSet`, `annotations`).

> [!IMPORTANT]
> When modifying `op.meta` inside `transformIR`, always **replace** scope objects immutably (as shown above) rather than mutating them in place, because operations in the same group may share inherited scope objects.
