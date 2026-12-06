[← Documentation](README.md) · [Options](options.md) · [Compatibility](compatibility.md)

# Type Mapping

**Wire format belongs to TypeSpec (`@encode`); native type belongs to emitter options.** Options change the in-language type, never what goes over the wire.

```mermaid
flowchart LR
  TSP["TypeSpec Contract (@encode)"] --> WIRE["Wire Format (JSON / XML / Headers)"]
  OPT["Emitter Options (date-time, big-numbers, decimal, uuid)"] --> NATIVE["In-Language Native Type"]
  WIRE --- CODEC["Generated Codecs & Validators"] --- NATIVE
```

## Core Type Mapping Across All 6 Languages

| TypeSpec | Kotlin | TypeScript (Zod) | Go | Python | Java | Rust |
|---|---|---|---|---|---|---|
| `int8` / `int16` / `int32` | `Byte` / `Short` / `Int` | `number` (`z.number().int()`) | `int8` / `int16` / `int32` | `int` (range-checked) | `Byte` / `Short` / `Integer` | `i8` / `i16` / `i32` |
| `uint8` / `uint16` / `uint32` | `Short` / `Int` / `Long` *(widened)* | `number` (`z.number().int()`) | `uint8` / `uint16` / `uint32` | `int` (range-checked) | `Integer` / `Integer` / `Long` | `u8` / `u16` / `u32` |
| `int64`, `safeint` | `Long` | `number` *(or `bigint` / `string` via `big-numbers`)* | `int64` | `int` (range-checked) | `Long` | `i64` |
| `uint64` | `ULong` | `number` *(or `bigint` / `string` via `big-numbers`)* | `uint64` | `int` (range-checked) | `BigInteger` | `u64` |
| `integer` | `BigInteger` *(exact JSON)* | `number` *(or `bigint` / `string` via `big-numbers`)* | `json.Number` *(or `int64`)* | `int` (exact) | `BigInteger` | `runtime::BigInt` *(exact JSON)* |
| `float32`, `float64`, `float` | `Float` / `Double` | `number` (`z.number()`) | `float32` / `float64` | `float` | `Float` / `Double` | `f32` / `f64` |
| `decimal`, `decimal128`, `numeric` | `BigDecimal` *(or `String`)* | `string` *(regex-checked)* | `json.Number` *(`string` / `float64` / `shopspring`)* | `Decimal` *(exact JSON)* | `BigDecimal` *(exact JSON)* | `runtime::Decimal` *(exact JSON)* |
| `@encode(string)` on `int64`/`uint64` | `Long` / `ULong` + string serializer | `string` *(digit regex)* | `StringInt64` / `StringUint64` | `_rt.IntString` | `Long` / `BigInteger` + string codec | `i64` / `u64` + string codec |
| `utcDateTime` | `Instant` (`java.time` / `kotlin.time`) | `string` *(or `Date` with `date-type: date`)* | `string` *(or `time.Time`)* | `datetime` | `Instant` | `String` *(or `chrono::DateTime<Utc>`)* |
| `offsetDateTime`, `plainDate`, `plainTime`, `duration` | `java.time` / `kotlin.time` | `string` (`z.iso.*`) | `string` *(`time.Time` / `civil` / `time.Duration`)* | `datetime`, `date`, `time`, `timedelta` | `OffsetDateTime`, `LocalDate`, `LocalTime`, `Duration` | `String` *(or `chrono` types)* |
| `bytes` | `String` *(base64)* / `ByteArray` | `string` *(base64)* / `Uint8Array` | `[]byte` | `bytes` | `byte[]` | `Vec<u8>` |
| `enum` / closed literal union | `enum class` | per `enum-style` (`z.enum(…)`) | named type + constants | `Enum` | `public enum` | `pub enum` |
| `unknown` | `JsonElement` | `unknown` | `any` | `typing.Any` | `Object` | `serde_json::Value` |

For language-specific model details (unions, tuples, optionality, inheritance, and optional library mappings), see [Kotlin](kotlin.md), [TypeScript](typescript.md), [Go](go.md), [Python](python.md#models), [Java](java.md#models), and [Rust](rust.md#models).

---

## Wire Encodings (`@encode`)

- **`@encode(string)`** on `int64`, `uint64`, `integer`, `safeint`, `decimal`, or `decimal128` (property or scalar) sends the number as a JSON string—the cleanest exact representation for JavaScript consumers. Every language honors it across properties, top-level bodies, error bodies, events, and multipart JSON parts. *(A scalar `@body` with `text/plain` is not JSON and is left unchanged.)*
- **Dates, durations, bytes & arrays:** All emitters support RFC 7231 HTTP dates (`@encode(rfc7231)`), Unix timestamps (`@encode(unixTimestamp, …)`), numeric durations (`seconds`/`milliseconds`), `base64url` bytes, string-encoded booleans/numbers, and `ArrayEncoding` delimited arrays. Header dates without `@encode` default to RFC 7231 HTTP dates.
- **Validation & edge cases:** Integer duration encodings reject fractional units and out-of-range values. Delimited arrays reject empty or delimiter-containing elements when encoding (an empty string decodes as an empty list). Unknown custom encoding names warn `unsupported-encoding`; see the [compatibility matrix](compatibility.md) for per-target details.

### Optional Format Libraries

| Format | Kotlin | TypeScript | Go | Python | Java | Rust |
|---|---|---|---|---|---|---|
| `@format("uuid")` | `uuid: java \| kotlin` | `features.format-checks` | `uuid: google` | `uuid: uuid` | `@Java.type("java.util.UUID")` | `uuid: uuid` |
| `@format("email")` | — | `features.format-checks` | `features.validator` (`email`) | `email: email-validator` | — | — |
| `decimal` | `decimal: big-decimal \| string` | `big-numbers` | `decimal: shopspring` | built-in `Decimal` | built-in `BigDecimal` | built-in `runtime::Decimal` |
| `plainDate` / `plainTime` | `java.time` / `kotlinx.datetime` | `string` | `plain-date: civil` | `date` / `time` | `LocalDate` / `LocalTime` | `date-time: chrono` |

---

## TypeScript Details

### Wire Encodings & `big-numbers`
- Wire encodings type each property as its wire form with matching Zod/Effect schemas (`@encode(rfc7231)` → string, `@encode(unixTimestamp)` / numeric durations → numbers, `base64url` → checked strings, `ArrayEncoding` in models → joined string; delimited array **parameters** stay typed arrays and join when sent).
- With `date-type: date`, `utcDateTime` stays `Date` for every encoding (`httpDateCodec` and `unixTimestampCodec` in `models/codecs.ts`).
- **`big-numbers`** (`number` default, `bigint`, `string`): maps `int64`/`uint64`/`integer` to `bigint` (or exact integer strings) and `numeric`/`decimal`/`decimal128` to exact decimal strings while keeping JSON numbers on the wire via lossless codecs (`parseJson` / `JSON.rawJSON`). See [TypeScript exact large numbers](typescript.md#exact-large-numbers-big-numbers).

### Defaults, Tuples, Additional Properties & Bounds
- **`features.defaults`** (default `false`): Zod (`.default(…)`) and Effect (`withDecodingDefaultKey`) schemas fill missing properties with declared defaults (kept JSDoc-only for `@TS.type`, date codecs, exact big numbers, and unions/discriminated hierarchies).
- **Tuples & `...Record<T>`:** `[string, int32]` becomes a named tuple alias (`z.tuple` / `Schema.Tuple`); `...Record<T>` adds an index signature and Zod `.catchall(T)` / Effect rest record validating undeclared keys.
- **Bounds:** Exclusive bounds (`@minValueExclusive`/`@maxValueExclusive`) become `.gt`/`.lt` (`isGreaterThan`/`isLessThan`). Bounds on `decimal` strings warn `unsupported-bounds` unless `big-numbers` is enabled; bounds on `@encode(string)` integers are validated via a `BigInt` `.refine()`.

### `enum-style` (per declaration: `@meta("typescript", #{ enumStyle: "…" })`)

| Value | `enum PetKind { dog, cat }` | Zod Schema |
|---|---|---|
| `union-const` *(default)* | `type PetKind = "dog" \| "cat"` + `const PetKind = { Dog: "dog", Cat: "cat" } as const` | `z.enum(["dog", "cat"])` |
| `union` | `type PetKind = "dog" \| "cat"` only | `z.enum(["dog", "cat"])` |
| `enum` | `enum PetKind { Dog = "dog", Cat = "cat" }` *(non-erasable syntax)* | `z.enum(PetKind)` |
| `const-array` | `const PetKindValues = ["dog", "cat"] as const` + `type PetKind = (typeof PetKindValues)[number]` | `z.enum(PetKindValues)` |

The `values` meta renames or adds the `as const` tuple. Extensible unions (`"a" | "b" | string`) emit `"a" | "b" | (string & {})`.

### `declaration`, `features.readonly`, and `date-type: date`
- `declaration: type` emits `export type Pet = { … };` (supertypes as `Base & { … }`).
- `features.readonly` marks model properties `readonly` (overridable via `@meta`).
- `date-type: date` maps `utcDateTime` to `globalThis.Date` through Zod 4's `dateTimeCodec` (requires `features.zod`; `offsetDateTime`, `plainDate`, `plainTime`, and `duration` stay strings).

> [!IMPORTANT]
> Because a `date-type: date` codec schema always runs to convert ISO strings into `Date` instances (even with `validate: false` in the grouped client), decoding a response containing a `Date` also validates the rest of that model (enums, decimals, constraints). For forward-compatible enums in TypeScript, prefer `union { "a", "b", string }` (rendered as `"a" | "b" | (string & {})`) or `features.enum-unknown: true`.

---

## Kotlin Details

### Exact Numbers (`features.precise-numbers`, default `true`)
- `integer` maps to `java.math.BigInteger` and `numeric` to `java.math.BigDecimal`, both with exact JSON-number serializers.
- `decimal` / `decimal128` also serialize as exact JSON numbers while keeping the `decimal` option's Kotlin type (`BigDecimal` or `String`). Explicit `@encode(string)` selects string codecs for all four scalar types.
- With legacy `features.precise-numbers: false`, `decimal: big-decimal` writes `toPlainString()` as a JSON string (note that `BigDecimal` may normalize trailing zeros or exponent form; `decimal: string` preserves raw text).

### Closed & Open Enums (`features.numeric-enums`, `features.open-enums`, `features.enum-unknown`)
- `features.numeric-enums` (default `true`): emits enum classes for numeric and mixed enums with codecs distinguishing `1` from `"1"`.
- `features.open-enums` (default `true`): emits extensible string unions as value classes with known constants that accept future strings.
- `features.enum-unknown` (default `false`): appends an `UNKNOWN` member to string enums so clients decode unseen wire values without throwing (encoding `UNKNOWN` throws `SerializationException`). Keep off on servers so invalid input returns `400`, or enable per enum with ``@meta("kotlin", #{ features: #{ `enum-unknown`: true } })``.

### User Scalars (`scalar-style`)
Configure globally with `scalar-style` or per scalar via `@meta("kotlin", #{ scalarStyle: "…" })` (`@Kotlin.type` always wins):
- `inline` *(default)* — uses the underlying base type.
- `typealias` — `typealias PetId = String`.
- `value-class` — `@Serializable @JvmInline value class PetId(val value: String)` with `init { }` validation checks (inheriting constraints along `extends` chains). Property-level `@encode(string)` on `Long`/`ULong` value classes automatically generates `<Name>AsStringSerializer` in `ModelSerializers.kt`.
