[← Documentation](README.md) · [Options](options.md) · [Changelog](../CHANGELOG.md)

# Implementation Compatibility Matrix

<p>
  <img src="https://img.shields.io/badge/tspgen-0.7.0-4f46e5?style=flat-square" alt="tspgen 0.7.0" />
  <img src="https://img.shields.io/badge/Audited-2026--12--06-0891b2?style=flat-square" alt="Audited 2026-12-06" />
  <img src="https://img.shields.io/badge/TypeSpec-%5E1.16.0%20(CI%201.18.0)-0284c7?style=flat-square" alt="TypeSpec ^1.16.0 (tested on 1.18.0)" />
  <img src="https://img.shields.io/badge/6%20Languages-18%20Targets-7c3aed?style=flat-square" alt="6 Languages, 18 Targets" />
</p>

Feature-by-feature support matrix for the shipped **Kotlin, TypeScript, Go, Python, Java, and Rust** emitters. TypeSpec terminology follows the official [language reference](https://typespec.io/docs/language-basics/overview/), [models](https://typespec.io/docs/language-basics/models/), and [unions](https://typespec.io/docs/language-basics/unions/) docs; optional TypeSpec peer libraries (`events`, `sse`, `streams`, `versioning`, `xml`) declare `>=0.86.0 <1.0.0` and are tested on `0.88.0` ([`packages/core/package.json`](../packages/core/package.json)).

**Jump to:**
[Legend](#status-legend) ·
[Languages & Targets](#languages-and-targets) ·
[Models](#models-and-typespec-language-features) ·
[Scalars & Validation](#scalars-serialization-and-validation) ·
[HTTP & Transports](#http-operations-and-transports) ·
[Metadata & Extensions](#metadata-versioning-and-extensions) ·
[Maintaining](#maintaining-this-matrix)

---

## Status Legend

| Badge | Status | Meaning |
|---|---|---|
| ✅ | **Supported** | Implemented and enabled by default for the stated shape. |
| ⚙️ | **Opt-in** | Implemented behind the named feature gate, emitter option, or `@meta` hint. |
| ⚠️ | **Partial** | Restricted shapes, a lossy default, or a target-specific caveat — check notes before relying on it. |
| ❌ | **Unsupported** | Not implemented for that feature or target (may warn or omit metadata). |

> [!NOTE]
> **Model support and HTTP support are independent.** A Go union works in a JSON body even when rejected as a query parameter; a TypeScript model can emit even if the flat client cannot represent an operation using it. ✅ does not imply every TypeSpec decorator, wire format, or protocol is supported.

---

## Languages and Targets

| Language | Models | Client Targets | Server Targets | Guide |
|---|---|---|---|---|
| **Kotlin** | ✅ `kotlinx.serialization` data classes, enums, sealed types | ✅ Ktor `HttpClient` | ✅ Ktor (`dsl` / `resources`) | [Kotlin →](kotlin.md) |
| **TypeScript** *(JS consumers)* | ✅ Interfaces / types, enums · ⚙️ Zod 4 & Effect 4 | ✅ Next.js `fetch` *(grouped & flat)* · ⚙️ TanStack Query, Server Actions, Effect | ✅ Express 5 *(`ws` WebSockets)* | [TypeScript →](typescript.md) |
| **Go** | ✅ Structs, enums, union codecs *(standalone module)* | ✅ `net/http` | ✅ `net/http` · Gin | [Go →](go.md) |
| **Python** | ✅ Pydantic v2 models, enums, tagged unions | ✅ `httpx` *(sync & async)* | ✅ FastAPI · Django | [Python →](python.md) |
| **Java** | ✅ Java 11/17/21 POJOs, sealed interfaces, tuples *(Jackson 2 / Gson)* | ✅ JDK `HttpClient` · OkHttp | ✅ Spring Web MVC · JAX-RS 3.1 | [Java →](java.md) |
| **Rust** | ✅ `serde` structs, enums, unions, tuples, auto-`Box` cycles, exact `BigInt`/`Decimal` | ✅ `reqwest` *(async)* · `ureq` *(blocking)* | ✅ Axum 0.8 · Actix Web 4 | [Rust →](rust.md) |
| **C#, Swift, C/C++, Ruby, PHP** | ❌ No shipped emitter | ❌ | ❌ | [Extending →](extending.md) |

> [!TIP]
> **Target parity:** See the [README package list](../README.md#languages--targets) for all 25 npm packages.
> - **Kotlin** emits JVM/KMP Kotlin (not Java source); **TypeScript** does not emit a separate JS source target.
> - **Go** `net/http` and Gin servers share identical TypeSpec operation coverage.
> - **Python** FastAPI and Django servers share one kit — **Django differs only by sync services and no WebSockets**.
> - **Java** JDK `HttpClient` and OkHttp share one runtime; Spring Web MVC and JAX-RS 3.1 share one dispatcher — **JAX-RS differs only by no WebSockets**.
> - **Rust** `reqwest` (async) and `ureq` (blocking) share the same runtime; Axum 0.8 and Actix Web 4 share one async `ApiDispatcher` — **Actix Web and `ureq` differ only by no WebSockets**.

---

## Models and TypeSpec Language Features

### Structs, Inheritance, Collections & Nullability

| Feature | Kotlin | TypeScript | Go | Python | Java | Rust |
|---|---|---|---|---|---|---|
| **Named, anonymous & recursive models** | ✅ Data classes | ✅ Interfaces / `type` *(lazy recursive schemas)* | ✅ Structs & pointers | ✅ Pydantic v2 *(`model_rebuild`)* | ✅ POJOs + builders | ✅ Structs *(auto-`Box` cycles)* |
| **`extends`, `is`, spread & intersections** | ✅ Flattened; sealed base if discriminated | ✅ Flattened; union if discriminated | ✅ Flattened; union wrapper if discriminated | ✅ Subclasses; `Any<Base>` if discriminated | ✅ Subclasses; sealed interface if discriminated | ✅ Flattened; `enum` if discriminated |
| **Arrays & pure `Record<T>`** | ✅ `List<T>`, `Map<String, T>` | ✅ `T[]`, `Record<string, T>` | ✅ Slices, `map[string]T` | ✅ `list[T]`, `dict[str, T]` | ✅ `List<T>`, `Map<String, T>` | ✅ `Vec<T>`, `BTreeMap<String, T>` |
| **Declared + `...Record<T>` additional props** | ✅ Typed map *(rejects key clash)* | ✅ Index sig, Zod `.catchall`, Effect rest | ✅ `AdditionalProperties` map | ✅ `extra="allow"` + `__pydantic_extra__` | ✅ Typed `additionalProperties` *(⚙️ `extra: "allow"`)* | ✅ Typed `additional_properties` *(rejects key clash; ⚙️ `extra: "allow"`)* |
| **Optional properties (`?`)** | ✅ `OptionalValue<T>` *(strict default)* | ✅ `?` key *(rejects present `undefined`)* | ⚠️ Pointers *(`values` loses presence)* | ✅ `T \| None = None` | ✅ Nullable refs *(rejects `null` if non-nullable)* | ✅ `Option<T>` *(rejects `null` if non-nullable)* |
| **Nullable types (`T \| null`)** | ✅ `T?` | ✅ `T \| null` | ✅ Pointer / null-aware codec | ✅ `T \| None` | ✅ Explicit-null codec | ✅ `Option<T>` *(explicit-`null` codec)* |
| **Absent vs explicit `null`** *(optional nullable)* | ⚙️ `optional-presence` | ✅ Native *(absent vs `null`)* | ⚙️ `optional-presence` *(Go 1.24 `omitzero`)* | ✅ `model_fields_set` | ⚙️ `optional-presence` *(`withNull`)* | ⚙️ `optional-presence` *(`OptionalValue<T>`)* |
| **Tuple value types (`[string, int32]`)** | ✅ Named class + array codec | ✅ Tuple alias (`z.tuple` / `Schema.Tuple`) | ✅ Named struct + array codec | ✅ Named `tuple[...]` alias | ✅ Named `record` / `final class` | ✅ Named struct + array codec |
| **`unknown`** | ✅ `JsonElement` | ✅ `unknown` | ✅ `any` | ✅ `typing.Any` | ✅ `Object` | ✅ `serde_json::Value` |
| **Type aliases (`alias`)** *(compiler-resolved)* | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

### Literals, Enums, Unions, Generics & Scalars

| Feature | Kotlin | TypeScript | Go | Python | Java | Rust |
|---|---|---|---|---|---|---|
| **Property literals** *(string / bool / number)* | ✅ Base scalar + literal check | ✅ Literal types & schemas | ✅ Base scalar + validation | ✅ `typing.Literal` | ✅ Base scalar + defaults/checks | ✅ Base scalar + literal checks |
| **String enums & closed string unions** | ✅ `enum class` | ✅ Configurable `enum-style` | ✅ Named scalar + constants | ✅ `str` `Enum` / `Literal` | ✅ `enum` class | ✅ `enum` |
| **Numeric enums** | ✅ Closed enum + numeric codec | ✅ Numeric literals & schemas | ✅ Numeric enum + validation | ✅ `int` / `float` `Enum` | ✅ `Long` / `BigInteger` / `Double` enum | ✅ Closed `enum` + numeric codec |
| **Mixed string / numeric enums** | ✅ Preserves JSON primitive kind | ✅ Mixed literals & schemas | ✅ String type + kind-preserving codec | ✅ Plain `Enum` *(kind preserved)* | ✅ `Object`-backed `enum` | ✅ Preserves JSON primitive kind |
| **Extensible string unions (`"a" \| string`)** | ✅ Value class + known constants | ✅ Literals \| `(string & {})` | ✅ Open enum accepts any string | ✅ `Literal["a"] \| str` | ✅ `final` value class + `of(String)` | ✅ `enum` + `Other(String)` |
| **Untagged / mixed unions** | ✅ Sealed JSON wrappers | ✅ Native unions & schemas | ✅ Variant structs + codecs | ✅ `typing.Union` *(smart mode)* | ✅ Sealed / interface wrappers *(single-match)* | ✅ `enum` *(single-match)* |
| **`@discriminator` hierarchies** *(incl. nested)* | ✅ Sealed interfaces & subclasses | ✅ Discriminated unions | ✅ Union wrappers *(level-by-level)* | ✅ `Any<Base>` + `Discriminator` | ✅ Sealed interfaces *(17/21)* / interfaces *(11)* | ✅ Tagged `enum` *(level-by-level)* |
| **`@discriminated` unions** *(envelope & inline)* | ✅ Sealed interfaces & envelopes | ✅ Envelope & non-envelope | ✅ Envelope & non-envelope codecs | ✅ Variant / envelope wrapper classes | ✅ Nested `record` *(17/21)* / `final class` *(11)* | ✅ Envelope & inline `enum` codecs |
| **Template / generic models (`Page<T>`)** | ✅ Generic classes | ✅ Generic types & schema factories | ✅ Generic structs | ✅ `Generic[T]` (`Page[Pet]`) | ✅ Generic `Page<T>` + `Page.codec(...)` | ✅ Generic `struct Page<T>` |
| **Complex templates & template unions** | ✅ Concrete specializations | ⚠️ Concrete when generic unsafe | ⚠️ Concrete when generic unsafe | ⚠️ Concrete when generic unsafe | ⚠️ Concrete when generic unsafe | ⚠️ Concrete when generic unsafe |
| **Custom scalars extending built-ins** | ✅ Inline / alias / value class · `@Kotlin.type` | ✅ Underlying · `@TS.type` | ✅ Inline / alias · `type-names` | ✅ Underlying + inline constraints | ✅ Underlying + constraints · `@Java.type` | ✅ Underlying + constraints · `@Rust.type` |

**Model notes:**
- **Kotlin default-on gates (since 0.3.2):** `features.strict-optionals`, `features.numeric-enums`, `features.open-enums`, and `features.untagged-unions` default to `true`. Setting them to `false` restores legacy nullable defaults, type aliases, or `JsonElement` (with `unsupported-union`).
- **Untagged union ambiguity:** Kotlin's, Java's, and Rust's untagged-union decoders require **exactly one** matching variant; overlapping shapes fail with a deserialization error (in Kotlin and Rust, enums in one union sharing a value are the sole exception — the first declared wins). Prefer `@discriminator` or `@discriminated` for unambiguous wire contracts.
- **Optionality nuances:** Python reads an explicit `null` on a non-nullable optional field as absent; Go's `optional-fields: values` loses zero-value presence unless `features.optional-presence` (`Optional[T]`) is enabled; Java's `OptionalValue<T>` provides `absent()`, `of(v)`, and `ofNull()`; Rust's `OptionalValue<T>` provides `Absent`, `Null`, and `Value(T)`.
- **Type aliases (`alias`)** are resolved by the TypeSpec compiler; no separate alias declaration is promised in any language.

<details>
<summary><strong>Source &amp; test audit trail</strong> (Models &amp; TypeSpec features)</summary>

- **Core:** [type-collector.ts](../packages/core/src/ir/type-collector.ts) (`TypeCollector.ref`, `collectModel`, `genericRef`), [generics.ts](../packages/core/src/ir/generics.ts) · Tests: [types.test.ts](../packages/core/test/ir/types.test.ts)
- **Kotlin:** [declarations.ts](../packages/kotlin/src/transform/declarations.ts), [unions.ts](../packages/kotlin/src/transform/unions.ts) · Tests: [lifecycle.test.ts](../packages/kotlin/test/lifecycle.test.ts), [complete-models.test.ts](../packages/kotlin/test/complete-models.test.ts), [transform.test.ts](../packages/kotlin/test/transform.test.ts), [client-models.test.ts](../packages/kotlin/test/client-models.test.ts)
- **TypeScript:** [declarations.ts](../packages/typescript/src/transform/declarations.ts) · Tests: [transform.test.ts](../packages/typescript/test/transform.test.ts)
- **Go:** [declarations.ts](../packages/go/src/transform/declarations.ts), [unions.ts](../packages/go/src/transform/unions.ts) · Tests: [unions.test.ts](../packages/go/test/unions.test.ts), [additional.test.ts](../packages/go/test/additional.test.ts), [model-parity.test.ts](../packages/go/test/model-parity.test.ts)
- **Python:** [declarations.ts](../packages/python/src/transform/declarations.ts) · Tests: [emitter.test.ts](../packages/python/test/emitter.test.ts), [test_models.py](../e2e/python/tests/test_models.py)
- **Java:** [declarations.ts](../packages/java/src/transform/declarations.ts) · Tests: [parity.test.ts](../packages/java/test/parity.test.ts), [FeaturesE2ETest.java](../e2e/java/src/test/java/e2e/FeaturesE2ETest.java)
- **Rust:** [declarations.ts](../packages/rust/src/transform/declarations.ts), [model.ts](../packages/rust/src/transform/model.ts) · Tests: [emitter.test.ts](../packages/rust/test/emitter.test.ts), [e2e_test.rs](../e2e/rust/tests/e2e_test.rs), [matrix_parity_test.rs](../e2e/rust/tests/matrix_parity_test.rs)

</details>

---

## Scalars, Serialization and Validation

| Feature | Kotlin | TypeScript | Go | Python | Java | Rust |
|---|---|---|---|---|---|---|
| **Fixed-width signed / unsigned ints** | ✅ JVM ints + `ULong` | ⚠️ `number` *(64-bit lossy)* · ⚙️ `big-numbers` | ✅ Fixed-width Go ints | ✅ Range-checked `int` | ✅ Primitives + `BigInteger` (`uint64`) | ✅ `i8`–`i64`, `u8`–`u64` |
| **Unbounded `integer` / `numeric`** | ✅ `BigInteger` / `BigDecimal` | ⚙️ `big-numbers` *(`number` lossy)* | ✅ `json.Number` *(`integer: int64`)* | ✅ Exact `int` / `Decimal` | ✅ Exact `BigInteger` / `BigDecimal` | ✅ Exact `BigInt` / `Decimal` *(`RawValue`)* |
| **`decimal` / `decimal128`** | ✅ Exact JSON numbers | ⚠️ `string` · ⚙️ `big-numbers` *(exact JSON)* | ✅ `json.Number` · ⚙️ `shopspring` | ✅ Exact `Decimal` | ✅ Exact `BigDecimal` (`JVal`) | ✅ Exact `Decimal` *(`RawValue`)* |
| **Date / time / duration scalars** | ✅ `java.time` · ⚙️ `kotlin.time` | ✅ Wire `string` · ⚙️ `date-type: date` | ✅ `string` / `time.Time` · ⚙️ `civil` / `Duration` | ✅ `datetime`, `date`, `time`, `timedelta` | ✅ `java.time.*` | ✅ Wire `String` · ⚙️ `date-time: chrono` |
| **JSON `bytes` (base64)** | ✅ `String` | ✅ `string` | ✅ `[]byte` | ✅ `bytes` | ✅ `byte[]` | ✅ `Vec<u8>` |
| **`@encode(string)` on ints & decimals** | ✅ Explicit string serializers | ✅ String types & schemas | ✅ Runtime `String*` types | ✅ `IntString` / `Decimal` codecs | ✅ Explicit string codecs | ✅ Explicit string codecs |
| **Other `@encode` forms** *(RFC 7231, Unix, durations, base64url, delimited)* | ✅ Standard forms | ✅ Wire-form types *(delimited params joined)* | ✅ Native wrappers (`HTTPDate`, `PipeDelimited`, …) | ✅ `HttpDate`, `UnixTimestamp`, delimited params | ✅ Full model & parameter codecs | ✅ Full model & parameter codecs |
| **`@encodedName("application/json", …)`** | ✅ Serial names | ✅ Wire property keys | ✅ JSON struct tags | ✅ Field aliases *(snake_case props)* | ✅ JSON wire property names | ✅ JSON wire property names |
| **Property defaults** | ✅ Constructor defaults | ⚙️ `features.defaults` *(Zod / Effect)* | ⚙️ `features.defaults` | ✅ Validated per-instance defaults | ✅ Builder & decode defaults | ✅ Decode defaults |
| **Validation decorators** *(`@minLength`…`@pattern`)* | ✅ `features.validation` *(default on)* | ⚙️ `features.zod` / `features.effect` | ✅ `features.validation` *(server on, client opt-in)* | ✅ `annotated_types` + `re` *(always on)* | ✅ `features.validation` *(default on)* | ✅ `features.validation` *(default on)* |
| **External validation libraries** | ❌ Built-in checks only | ⚙️ Zod 4 · Effect 4 | ⚙️ `features.validator` *(`validator/v10`)* | ✅ Pydantic v2 *(built-in)* | ❌ Built-in checks only | ❌ Built-in checks only |
| **Unknown string enum values** | ⚙️ `enum-unknown` *(sentinel, no encode)* | ⚙️ `enum-unknown` *(passthrough)* | ⚙️ `enum-unknown` *(sentinel, no encode)* | ⚙️ `enum-unknown` *(preserves & re-encodes)* | ⚙️ `enum-unknown` *(`isUnknown()`, preserves wire)* | ⚙️ `enum-unknown` *(`Unknown(String)`, preserves wire)* |
| **Optional 3rd-party integrations** | ⚙️ `kotlin.time`, UUID, OTel | ⚙️ Zod, Effect, TanStack, formats, OTel | ⚙️ `shopspring`, `uuid`, `civil`, `validator`, OTel | ⚙️ `uuid`, `EmailStr`, `h2`, `websockets`, OTel | ⚙️ Jackson 2 / Gson, UUID, OTel | ⚙️ `chrono`, `uuid`, OTel |

**Serialization & validation notes:**
- **Constraint scope:** The IR collects 9 constraint decorators (`@minLength`, `@maxLength`, `@minItems`, `@maxItems`, `@minValue`, `@maxValue`, `@minValueExclusive`, `@maxValueExclusive`, `@pattern`), using nearest-declaration inheritance on scalar chains. Unknown `@encode` names warn `unsupported-encoding`. Opaque custom type mappings (`@Kotlin.type`, `@TS.type`, `@Java.type`, `@Rust.type`) stay application-owned for serialization and validation. See [Type Mapping](type-mapping.md).
- **Exact numbers:** Kotlin's `features.precise-numbers` (default `true`) emits exact JSON numbers for `integer`/`numeric`/`decimal`/`decimal128` (`false` restores legacy `Long`/`Double` and string decimals). TypeScript's `big-numbers: bigint | string` keeps 64-bit/unbounded numbers exact as JSON numbers on the wire (default `decimal` strings warn `unsupported-bounds` on numeric bounds). Python's generated clients/servers serialize `Decimal` as exact JSON numbers (manual `model_dump_json` needs `context=EXACT`). Go supports `decimal: json.Number | shopspring | string | float64`. Rust's `BigInt` and `Decimal` serialize/deserialize exact JSON numbers directly via `serde_json::value::RawValue` without requiring `arbitrary_precision`.
- **Target nuances:** TypeScript `date-type: date` requires `features.zod`; `features.defaults` leaves unions, date codecs, and exact numbers JSDoc-only; `features.enum-unknown` does not apply to `enum-style: enum`. Go's `validator/v10` tags cover a subset of generated checks ([Go guide](go.md)). Delimited arrays are strings in TS models and joined arrays in TS/Python parameters.
- **Optional libraries:** UUID (`java.util.UUID`/`kotlin.uuid.Uuid`, TS `features.format-checks`, `google/uuid`, `uuid.UUID`, Java `uuid: java`, Rust `uuid::Uuid`); email/URL formats (TS `features.format-checks`, Go `validator/v10`, `pydantic.EmailStr`); OpenTelemetry (`opentelemetry-ktor-3.0`, `@opentelemetry/api`, `otelhttp`, Python OTel, `opentelemetry-api`, Rust `opentelemetry`).

<details>
<summary><strong>Source &amp; test audit trail</strong> (Scalars, serialization &amp; validation)</summary>

- **Core:** [constraints.ts](../packages/core/src/ir/constraints.ts), [encodings.ts](../packages/core/src/ir/encodings.ts)
- **Kotlin:** [type-map.ts](../packages/kotlin/src/transform/type-map.ts), [checks.ts](../packages/kotlin/src/transform/checks.ts) · Tests: [encoding.test.ts](../packages/kotlin/test/encoding.test.ts), [model-check.test.ts](../packages/kotlin/test/model-check.test.ts), [wire-encodings.test.ts](../packages/kotlin/test/wire-encodings.test.ts), [ContractsE2ETest.kt](../e2e/kotlin/client/src/test/kotlin/ContractsE2ETest.kt)
- **TypeScript:** [type-map.ts](../packages/typescript/src/transform/type-map.ts), [declarations.ts](../packages/typescript/src/transform/declarations.ts) · Tests: [constraints.test.ts](../packages/typescript/test/constraints.test.ts), [effect.test.ts](../packages/typescript/test/effect.test.ts)
- **Go:** [type-map.ts](../packages/go/src/transform/type-map.ts), [validation.ts](../packages/go/src/validation.ts) · Tests: [options.test.ts](../packages/go/test/options.test.ts), [validator.test.ts](../packages/go/test/validator.test.ts)
- **Python:** [types.ts](../packages/python/src/transform/types.ts), [runtime.eta](../packages/python/templates/python/runtime.eta)
- **Java:** [types.ts](../packages/java/src/transform/types.ts), [model-json-shared.eta](../packages/java/templates/java/runtime/model-json-shared.eta) · Tests: [versions.test.ts](../packages/java/test/versions.test.ts), [ExtendedParityE2ETest.java](../e2e/java/src/test/java/e2e/ExtendedParityE2ETest.java)
- **Rust:** [types.ts](../packages/rust/src/transform/types.ts), [numbers.eta](../packages/rust/templates/rust/runtime/numbers.eta) · Tests: [emitter.test.ts](../packages/rust/test/emitter.test.ts), [e2e_test.rs](../e2e/rust/tests/e2e_test.rs), [matrix_parity_test.rs](../e2e/rust/tests/matrix_parity_test.rs)

</details>

---

## HTTP Operations and Transports

Each column covers **both clients and servers** for that language (Kotlin Ktor, TypeScript Next.js grouped/flat & Express 5, Go `net/http` & Gin, Python `httpx` / FastAPI / Django, Java JDK `HttpClient` / OkHttp / Spring / JAX-RS, Rust `reqwest` / `ureq` / Axum / Actix Web). Target-specific caveats are flagged inline and summarized below.

### Routing, Parameters & Bodies

| Feature | Kotlin | TypeScript | Go | Python | Java | Rust |
|---|---|---|---|---|---|---|
| **Services, namespaces & interfaces** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **URI-template paths** *(`{id?}`, `{/id}`, `{+path}`, `{.ext}`, `{;name}`)* | ✅ Client · ⚠️ Server *(no label/matrix)* | ✅ Client · ⚠️ Express *(no req. fragment)* | ✅ Client · ⚠️ Server *(whole-seg / `{+path}`)* | ✅ Client · ⚠️ Server *(whole-seg / `{+path}`)* | ✅ Client · ⚠️ Server *(no fragment)* | ✅ Client · ⚠️ Server *(no fragment)* |
| **Shared verb + path** *(`Content-Type` 415 → `Accept` 406)* | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Scalar path & query parameters** | ✅ | ✅ *(Express: 400)* | ✅ *(400)* | ✅ *(Django 400 / FastAPI 422)* | ✅ *(400)* | ✅ *(400)* |
| **Header & cookie parameters** | ✅ | ✅ *(RFC 7231 / Unix / delimited)* | ✅ | ✅ | ✅ | ✅ |
| **Array & structured model params** *(JSON / exploded / delimited)* | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **JSON request & response bodies** | ✅ | ✅ *(Express: Zod/Effect validated)* | ✅ | ✅ *(exact numbers)* | ✅ *(Jackson / Gson exact)* | ✅ *(`serde_json` exact)* |
| **XML bodies** *(`application/xml`, `text/xml`, `+xml`)* | ✅ SAX *(JVM / Android)* | ✅ Generated parser | ✅ `encoding/xml` | ✅ `xml.etree` | ✅ JDK SAX/StAX *(zero-dep)* | ✅ Zero-dep XML codec |
| **Non-JSON text bodies** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Raw binary `bytes` bodies** | ✅ `ByteArray` *(⚙️ stream download)* | ✅ `Uint8Array` / `Blob` | ✅ `[]byte` | ✅ `bytes` | ✅ `byte[]` | ✅ `Vec<u8>` |
| **`Http.File` & `@multipartBody` uploads** | ✅ Buffered or streaming | ✅ `Blob` / `FormData` *(Express buffered)* | ✅ `File` & form structs *(buffered)* | ✅ `File` & dataclasses *(buffered)* | ✅ `ApiFile` & form classes *(buffered)* | ✅ `ApiFile` & form structs *(buffered)* |
| **`Http.File` & multipart responses** | ✅ Buffered files, model & tuple | ✅ `Blob`/`File`, model & tuple | ✅ `File` & form structs | ✅ `File` & form dataclasses | ✅ `ApiFile` & form classes | ✅ `ApiFile` & form structs |
| **Tuple-form `@multipartBody`** | ✅ Named & positional | ✅ `item1`… named & positional | ✅ `Item1`… *(`part1`… unnamed)* | ✅ `item1`… *(`part1`… unnamed)* | ✅ `item1`… *(`part1`… unnamed)* | ✅ `item1`… *(`part1`… unnamed)* |

### Responses, Errors, Auth & Wire Controls

| Feature | Kotlin | TypeScript | Go | Python | Java | Rust |
|---|---|---|---|---|---|---|
| **Bodyless success (`void` / `204`)** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Multiple success responses & headers** | ✅ Result types | ✅ Result types / `{ status, body, headers }` | ✅ `<Op>Response` *(per-media fields)* | ✅ `Reply` *(dispatched by `Content-Type`)* | ✅ `Reply<T>` *(dispatched by `Content-Type`)* | ✅ `Reply<T>` *(dispatched by `Content-Type`)* |
| **Declared `@error` responses** | ✅ Typed results / exceptions | ✅ Typed classes *(⚠️ flat: single class)* | ✅ Raw / typed errors *(fixed/range/default)* | ✅ `ApiError` *(fixed/range/default)* | ✅ `ApiException` *(fixed/range/default)* | ✅ `ApiError` *(fixed/range/default)* |
| **Authentication (`@useAuth`)** | ✅ Providers, `onUnauthorized`, `customAuth` | ✅ Providers, `onUnauthorized`, `customAuth` | ✅ Providers, `OnUnauthorized`, `CustomAuth` | ✅ Callables, `on_unauthorized`, `custom_auth` | ✅ Suppliers, `onUnauthorized`, `customAuth` | ✅ Providers, `on_unauthorized`, `custom_auth` |
| **API version on wire (`api-version`)** | ✅ Client send & server 400 check | ✅ Client send & Express 400 check | ✅ Client send & server 400 check | ✅ Client send & server check | ✅ Client send & server 400 check | ✅ Client send & server 400 check |

### Streaming & Real-Time Transports

| Feature | Kotlin | TypeScript | Go | Python | Java | Rust |
|---|---|---|---|---|---|---|
| **Typed & untyped SSE** *(`SSEStream<@events>`)* | ✅ `Flow` · ⚙️ `SseReconnect`, `sse-resume` | ✅ `AsyncIterable` · ⚙️ `sseReconnect` | ✅ `*Stream` / `yield` · ⚙️ `SSEReconnect` | ✅ `Stream` / `AsyncStream` · ⚙️ `SseReconnect` | ✅ `ApiStream` / `Iterable` · ⚙️ `SseReconnect` | ✅ `ApiStream` / `BlockingStream` · ⚙️ `SseReconnect` |
| **JSON Lines (`JsonlStream<T>`)** | ✅ Bidirectional `Flow<T>` | ✅ Bidirectional `AsyncIterable<T>` | ✅ Bidirectional `*Stream` / iterator | ✅ Bidirectional streams / iterators | ✅ Bidirectional `ApiStream` / `Iterable` | ✅ Bidirectional streams / iterators |
| **Raw HTTP streams (`HttpStream`)** *(`features.raw-streams`)* | ⚙️ `Flow` | ⚙️ `AsyncIterable` | ⚙️ `io.Reader` | ⚙️ `bytes` / `str` | ⚙️ `ApiStream` | ⚙️ `ApiStream` / `BlockingStream` |
| **WebSockets** *(`@meta` `webSocket: true`)* | ⚙️ Ktor client & server | ⚙️ `WebSocket` / Express `ws` | ⚙️ `coder/websocket` *(Go 1.23+)* | ⚙️ `websockets` / FastAPI · ❌ Django | ⚙️ JDK & OkHttp / Spring · ❌ JAX-RS | ⚙️ `reqwest` + Axum · ❌ Actix / `ureq` |
| **Additional framed protocols** *(e.g. JSON text seq)* | ❌ *(use raw streams)* | ❌ *(use raw streams)* | ❌ | ❌ | ❌ *(use raw streams)* | ❌ *(use raw streams)* |
| **SSE-encoded request streams** | ❌ `unsupported-request-stream` | ❌ | ❌ | ❌ | ❌ | ❌ |

### Client & Server Ergonomics

| Feature | Scope | Kotlin | TypeScript | Go | Python | Java | Rust |
|---|:---:|---|---|---|---|---|---|
| **Automatic pagination (`@list`)** | Client | ✅ `<op>Pages` / `Items` `Flow` | ✅ Async iterators, Effect, React Query | ✅ Iterators & `FromLink` | ✅ Sync & async iterators | ✅ Iterables & `FromLink` | ✅ `_pages` / `_items` & `_from_link` |
| **`@server` URL & variables** | Client | ✅ URL builder | ✅ URL builder | ✅ URL builder | ✅ Default & kwargs | ✅ `<Service>Servers` | ✅ `<Service>Servers` |
| **Automatic retries** *(`features.retry`)* | Client | ⚙️ | ⚙️ | ⚙️ | ⚙️ | ⚙️ | ⚙️ |
| **Prev / first / last page helpers** *(`features.page-links`)* | Client | ⚙️ | ⚙️ | ⚙️ | ⚙️ | ⚙️ | ⚙️ |
| **`HEAD` as boolean** *(`features.head-as-boolean`)* | Client | ⚙️ | ⚙️ | ⚙️ | ⚙️ | ⚙️ | ⚙️ |
| **Conditional, Repeatability & merge-patch** *(`features.request-helpers`)* | Client | ⚙️ | ⚙️ | ⚙️ | ⚙️ | ⚙️ | ⚙️ |
| **Long-running-operation (LRO) polling** | Client | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **Mock service & runnable server** *(`features.mocks`)* | Server | ⚙️ | ⚙️ *(Express)* | ⚙️ | ⚙️ | ⚙️ | ⚙️ |
| **Swagger UI page** *(`features.swagger-ui` + `openapi-path`)* | Server | ⚙️ | ⚙️ *(Express)* | ⚙️ | ⚙️ | ⚙️ | ⚙️ |
| **Package / build manifests** *(`features.package-files`)* | Both | ⚙️ Gradle | ⚙️ `package.json` | ⚙️ README *(`go.mod` always)* | ⚙️ `pyproject.toml` | ⚙️ Gradle + README | ⚙️ `Cargo.toml` + README |

### Key Target-Specific Differences

| Target | Notable Caveats |
|---|---|
| **TS Flat / React Query / Actions** | Flat client uses one configured error class (`error-model`) and omits Server Actions. React Query hooks and Server Actions skip uploads and streams. Effect client is opt-in separately from model Effect schemas. |
| **TS Express 5** | Buffers multipart/file bodies up to `bodyLimit` (default 1 MB; JSONL and raw request streams remain incremental). Required fragment path expressions report `unsupported-path-expression`. |
| **Go (`net/http` & Gin)** | Warns `unsupported-operation` (and skips) for nullable/`unknown`/file params, same-status successes without distinct media types, streamed responses alongside other successes, and streamed errors. WebSockets require Go 1.23+. |
| **Python (FastAPI & Django)** | Warns `unsupported-operation` (and skips) for file/`unknown` params and streamed errors. **Django** uses sync services, omits WebSockets (`unsupported-server-route`, needs Channels), and requires `wsgi.input_terminated` for unsized chunked request streams. |
| **Java (Spring & JAX-RS)** | **JAX-RS** omits WebSockets (`unsupported-server-route`). Fragment path expressions report `unsupported-server-route`. |
| **Rust (Axum, Actix, reqwest, ureq)** | **Actix Web** omits WebSockets (`unsupported-server-route`) and **ureq** omits WebSockets (`unsupported-operation`). Fragment path expressions report `unsupported-server-route`. |
| **Kotlin (Ktor)** | Server label/matrix path expressions report `unsupported-path-expression`. SSE/JSONL with headers or multiple variants use scoped client callbacks (simple single-success keeps cold `Flow`). |

<details>
<summary><strong>Detailed transport &amp; protocol qualifications</strong> (auth, SSE, raw streams, uploads, XML, pagination, mocks)</summary>

- **Authentication (`@useAuth`):** Bearer, Basic, and API keys (header, query, cookie) are generated directly. OAuth2/OIDC use supplied bearer tokens with `onUnauthorized` refresh-and-retry-once (not for streamed bodies or WebSockets). Unknown schemes warn `unsupported-auth-scheme` and pass through `customAuth`; on Express, unverified alternatives fail closed with `401`. Ktor servers map schemes via `auth-providers` to application-installed providers; compound alternatives isolate provider evaluation and answer `401`. See [Authentication](authentication.md).
- **SSE & streaming:** Typed SSE requires optional `@typespec/{events,streams,sse}`. Client `Last-Event-ID` / `retry:` reconnection is opt-in (GET/HEAD only unless `allowUnsafeMethods`; skipped inside multi-variant results). TS clients return streams with headers or alternate successes as result variants with lazy `AsyncIterable` bodies. Python and Rust prime server streams so raising/returning `ApiError` before the first item still returns an error response. See [Server-Sent Events](server-sent-events.md).
- **Raw streams (`features.raw-streams`):** Transport chunk boundaries are not logical item boundaries, and the `HttpStream` item type does not select a custom framing codec. Kotlin raw request bodies must be required and single-collection (empty flows send empty bodies); unsupported media types/charsets answer `415` and malformed text answers `400`; declared error responses remain buffered.
- **Uploads & multipart:** TS sends `FormData` as `multipart/form-data` even for declared `multipart/mixed`; Express accepts both. Inherited multipart parts and `Http.File` inside JSON have additional limits — see [Uploads](uploads.md).
- **Routing & OpenAPI:** Python servers route on decoded paths (path params containing `/` are not routed); FastAPI decodes request bodies via generated codecs, so FastAPI's built-in OpenAPI documents responses only. Header dates without `@encode` default to RFC 7231. Browsers cannot send custom WebSocket handshake headers (TS provides a configurable factory for non-browser runtimes).
- **Pagination, XML & mocks:** Unfollowable `@list` shapes warn `unsupported-paging` and emit only the plain method ([Pagination](pagination.md)). XML parsers reject DTDs and entity declarations; JSON wins when both JSON and XML are offered; unrepresentable XML reports `unsupported-xml` or `unsupported-operation`. Generated mocks accept all credentials (development only).

</details>

<details>
<summary><strong>Source &amp; test audit trail</strong> (HTTP operations &amp; transports)</summary>

- **Core:** [services.ts](../packages/core/src/ir/services.ts), [routes.ts](../packages/core/src/routes.ts), [swagger.ts](../packages/core/src/swagger.ts)
- **Kotlin:** [client plan.ts](../packages/kotlin-ktor-client/src/plan.ts), [server plan.ts](../packages/kotlin-ktor-server/src/plan.ts), [operations.ts](../packages/kotlin/src/transform/operations.ts) · Tests: [client.test.ts](../packages/kotlin-ktor-client/test/client.test.ts), [server.test.ts](../packages/kotlin-ktor-server/test/server.test.ts), [multipart-responses.test.ts](../packages/kotlin-ktor-server/test/multipart-responses.test.ts), [json-lines.test.ts](../packages/kotlin-ktor-server/test/json-lines.test.ts), [streaming-responses.test.ts](../packages/kotlin-ktor-server/test/streaming-responses.test.ts), [raw-streams.test.ts](../packages/kotlin-ktor-server/test/raw-streams.test.ts), [RawStreamsE2ETest.kt](../e2e/kotlin/server/src/test/kotlin/RawStreamsE2ETest.kt), [websocket.test.ts](../packages/kotlin-ktor-client/test/websocket.test.ts)
- **TypeScript:** [grouped plan.ts](../packages/ts-nextjs-client/src/plan.ts), [flat.ts](../packages/ts-nextjs-client/src/flat.ts), [express plan.ts](../packages/ts-express-server/src/plan.ts), [paths.ts](../packages/ts-express-server/src/paths.ts), [runtime.eta](../packages/ts-express-server/templates/ts-express/runtime.eta) · Tests: [client.test.ts](../packages/ts-nextjs-client/test/client.test.ts), [flat.test.ts](../packages/ts-nextjs-client/test/flat.test.ts), [auth.runtime.test.ts](../packages/ts-nextjs-client/test/auth.runtime.test.ts), [server.runtime.test.ts](../packages/ts-express-server/test/server.runtime.test.ts), [transports.runtime.test.ts](../packages/ts-express-server/test/transports.runtime.test.ts), [coverage.runtime.test.ts](../packages/ts-express-server/test/coverage.runtime.test.ts), [effect.runtime.test.ts](../packages/ts-express-server/test/effect.runtime.test.ts), [TS E2E](../e2e/typescript/server/test)
- **Go:** [operations.ts](../packages/go/src/transform/operations.ts), [http/operations.ts](../packages/go/src/http/operations.ts), [method.ts](../packages/go-nethttp-client/src/method.ts), [handler.ts](../packages/go/src/server/handler.ts) · Tests: [emitter.test.ts](../packages/go/test/emitter.test.ts), [http-features.test.ts](../packages/go/test/http-features.test.ts), [paths.test.ts](../packages/go/test/paths.test.ts), [gin emitter.test.ts](../packages/go-gin-server/test/emitter.test.ts)
- **Python:** [operations.ts](../packages/python/src/transform/operations.ts), [api.eta](../packages/python/templates/python/api.eta), [routes.eta](../packages/python-fastapi-server/templates/fastapi/routes.eta), [views.eta](../packages/python-django-server/templates/django/views.eta), [transport.eta](../packages/python-httpx-client/templates/httpx/transport.eta) · Tests: [server.test.ts](../packages/python-fastapi-server/test/server.test.ts), [Python E2E](../e2e/python/tests)
- **Java:** [operations.ts](../packages/java/src/transform/operations.ts), [dispatcher.eta](../packages/java/templates/java/server/dispatcher.eta) · Tests: [httpclient](../packages/java-httpclient/test/client.test.ts), [okhttp](../packages/java-okhttp-client/test/client.test.ts), [spring](../packages/java-spring-server/test/server.test.ts), [jaxrs](../packages/java-jaxrs-server/test/server.test.ts), [Java E2E](../e2e/java/src/test/java/e2e)
- **Rust:** [operations.ts](../packages/rust/src/transform/operations.ts), [dispatcher.eta](../packages/rust/templates/rust/server/dispatcher.eta) · Tests: [reqwest](../packages/rust-reqwest-client/test/client.test.ts), [ureq](../packages/rust-ureq-client/test/client.test.ts), [axum](../packages/rust-axum-server/test/server.test.ts), [actix](../packages/rust-actix-server/test/server.test.ts), [Rust E2E](../e2e/rust/tests)

</details>

---

## Metadata, Versioning and Extensions

| Feature | Kotlin | TypeScript | Go | Python | Java | Rust |
|---|---|---|---|---|---|---|
| **`@versioned` & `version: all`** *(single or all)* | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Generated API version constant** *(`features.api-version`)* | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **`@doc` & deprecation (`#deprecated`)** | ✅ KDoc & `@Deprecated` | ✅ JSDoc & `@deprecated` | ✅ Doc comments & `Deprecated:` | ✅ Docstrings & `.. deprecated::` | ✅ Javadoc & `@Deprecated` | ✅ Rustdoc & `#[deprecated]` |
| **`@friendlyName` & naming rules** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Lifecycle model projections** *(`features.lifecycle-models`)* | ⚙️ | ⚙️ | ⚙️ | ⚙️ | ⚙️ | ⚙️ |
| **Selection filters** *(`model-collection: reachable`, `include-*`)* | ⚙️ | ⚙️ | ⚙️ | ⚙️ | ⚙️ | ⚙️ |
| **`@meta`, plugins & Eta overrides** *(target-specific keys)* | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **TCGC** *(`@azure-tools/typespec-client-generator-core` — preserved on IR)* | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **Custom decorator execution** *(captured on IR for plugins)* | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |

**Metadata & versioning notes:**
- **Versioning:** Applies the selected version's additions, removals, renames, optionality, and type changes before targets run; shared types needed at incompatible versions warn `version-conflict`. Use the `api-version` target option to transmit/validate on the wire, or `version: all` to emit every version side by side. See [Versioning](versioning.md).
- **Lifecycle projections:** `features.lifecycle-models` emits distinct read/create/update payloads (including recursive and collection references). PATCH optionality follows TypeSpec 1.16+ defaults (explicitly declare optional properties; implicit PATCH optionality is disabled).
- **Customizations & TCGC:** TCGC decorators (e.g. `@clientName`) are deliberately ignored in favor of `@Kotlin.*` / `@TS.*` / `@Java.*` / `@Rust.*` and `@meta`, but all unknown decorators stay attached to `ApiIR` for plugins and templates. `@meta` keys are language/target-specific. See [Options](options.md), [Decorators](decorators.md), [Language Metadata](language-metadata.md), and [Customizing Output](customizing-output.md).

<details>
<summary><strong>Source &amp; test audit trail</strong> (Metadata, versioning &amp; extensions)</summary>

- **Core:** [versioning.ts](../packages/core/src/ir/versioning.ts), [selection.ts](../packages/core/src/ir/selection.ts), [docs.ts](../packages/core/src/ir/docs.ts), [decorators.ts](../packages/core/src/ir/decorators.ts), [run.ts](../packages/core/src/pipeline/run.ts) · Tests: [versioning.test.ts](../packages/core/test/ir/versioning.test.ts), [decorators.test.ts](../packages/core/test/ir/decorators.test.ts), [run.test.ts](../packages/core/test/pipeline/run.test.ts)
- **Kotlin:** [partial-support.test.ts](../packages/kotlin/test/partial-support.test.ts), [client-models.test.ts](../packages/kotlin/test/client-models.test.ts)
- **Rust:** [emitter.test.ts](../packages/rust/test/emitter.test.ts), [matrix_parity_test.rs](../e2e/rust/tests/matrix_parity_test.rs)

</details>

---

## Maintaining This Matrix

> [!TIP]
> When adding or changing a feature, update the affected **model and transport rows together** (including feature gates, diagnostic codes, and lossy fallbacks) and add implementation + positive/negative test links to the section's audit trail. Shared `ApiIR` support alone is not evidence of language or target support.

- **Verification:** [CI](../.github/workflows/ci.yml) runs `pnpm build`, `pnpm typecheck`, `pnpm exec vitest run`, and `pnpm e2e` across all 6 languages (see [Development prerequisites](../README.md#development)).
- **Scope:** Linked tests cover IR assertions, emitted-source checks, and generated-code runtime suites; they establish evidence for specific cases rather than exhaustive TypeSpec conformance. No dedicated Markdown linter is configured in [`package.json`](../package.json).
