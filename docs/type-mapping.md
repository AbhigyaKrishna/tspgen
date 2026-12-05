# Type mapping

The wire format belongs to the TypeSpec definition, the in-language type to the emitter options: options change
which type a language uses, never what it sends. A different wire form (an `int64` as a JSON string) is declared once
with `@encode(string)`, which every language honours. Python's mapping is in the [Python guide](python.md#models) and Java's in the [Java guide](java.md#models).

| TypeSpec | TypeScript | zod | Kotlin |
|---|---|---|---|
| `int8` / `int16` / `int32` | `number` | `z.number().int()` | `Byte` / `Short` / `Int` |
| `int64`, `integer`, `safeint` | `number` (`int64`/`integer`: `bigint` or exact `string` with `big-numbers`) | `z.number().int()` / `bigIntNumber` / `integerText` | `Long` |
| `uint8` / `uint16` / `uint32` | `number` | `z.number().int()` | `Short` / `Int` / `Long` (widened to hold the unsigned range) |
| `uint64` | `number` (`bigint` or exact `string` with `big-numbers`) | `z.number().int()` / `bigIntNumber` / `integerText` | `ULong` |
| `float32`, `float64`, `float`, `numeric` | `number` | `z.number()` | `Float`/`Double` |
| `decimal`, `decimal128` | `string` | `z.string().regex(/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/)` | `BigDecimal` (`decimal: big-decimal`, default) or `String` (`decimal: string`); exact JSON numbers by default (`features.precise-numbers`, on since 0.3.2), legacy JSON strings with `precise-numbers: false` |
| `@encode(string)` on `int64`, `integer`, `safeint` | `string` | `z.string().regex(/^-?\d+$/)` | `Long` with `@Serializable(with = LongAsStringSerializer::class)` |
| `@encode(string)` on `uint64` | `string` | `z.string().regex(/^\d+$/)` (no leading `-`) | `ULong` with generated `@Serializable(with = ULongAsStringSerializer::class)` |
| `utcDateTime` | `string`, or `Date` with `date-type: date` | `z.iso.datetime({ offset: true })` / `dateTimeCodec` | `Instant` |
| `offsetDateTime`, `plainDate`, `plainTime`, `duration` | `string` | `z.iso.*` | java.time / kotlin.time (`date-time`) |
| `scalar PetId extends string` | `string` | base schema | `String` (`scalar-style: inline`, default), `typealias PetId = String`, or `value class PetId(val value: String)` |
| `enum` / closed string-literal union | per `enum-style` | `z.enum(…)` | `enum class` (+ `UNKNOWN` with `features.enum-unknown`) |

**`@encode(string)`** on `int64`, `uint64`, `integer`, `safeint`, `decimal`, `decimal128` (property or scalar) sends
the number as a JSON string — the only exact `int64`/`uint64` for JavaScript clients. Kotlin honours it everywhere
JSON goes: model properties, and top-level request/response bodies, typed error bodies, event payloads and
multipart JSON parts (`BigId[]` → `["1"]`), with an explicit serializer where the type alone would lose it (see
the Ktor server's **JSON** paragraph). A scalar body with no JSON content type (`text/plain`, TypeSpec's default
for a scalar `@body`) is not JSON and is left as it is. Kotlin also supports RFC 7231 date strings, Unix timestamp seconds, numeric duration seconds/milliseconds,
base64url byte strings, string-encoded numeric/boolean values and `ArrayEncoding` delimited arrays. Explicit
wire serializers work in generic model properties as well as top-level bodies and collection elements.
Integer duration encodings reject fractional units and out-of-range values. Delimited arrays reject empty
or separator-containing elements when encoding, since these cannot round-trip without a protocol-specific
escaping convention; an empty string represents an empty list. Bytes remain wire-format strings.
Header dates without `@encode` are RFC 7231 HTTP dates. Unknown custom encoding names warn `unsupported-encoding`. Go maps `decimal`, `@format("uuid")` strings and plain dates to library types with its `decimal: shopspring`, `uuid: google` and `plain-date: civil` options (see [Go optional libraries](go.md#optional-libraries)). Python maps `@format("uuid")` and `@format("email")` strings to `uuid.UUID` and `pydantic.EmailStr` with its `uuid: uuid` and `email: email-validator` options (see [Python optional libraries](python.md#optional-libraries)). Kotlin maps them to `java.util.UUID` or `kotlin.uuid.Uuid` with `uuid: java | kotlin` (see [Kotlin optional libraries](kotlin.md#optional-libraries)); TypeScript keeps `string` and, with `features.format-checks`, validates uuid/email/url formats in its zod and Effect schemas (see [TypeScript optional libraries](typescript.md#optional-libraries)). Go keeps RFC 7231/Unix-timestamp dates, numeric durations, base64url and delimited arrays through runtime types (see [Go encodings](go.md#encodings-nested-hierarchies-and-docs)); custom encoding names warn
described in the [compatibility matrix](compatibility.md).

**TypeScript wire encodings** type each property as its wire form, with matching zod/Effect schemas:
`@encode(rfc7231)` dates are strings, `@encode(unixTimestamp, …)` dates and `@encode(seconds|milliseconds, …)`
durations are numbers (integers for integer wire types), `@encode(base64url)` bytes are base64url-checked strings,
`@encode(string)` on other numbers and booleans is a checked numeric string or `"true"`/`"false"`, and
`ArrayEncoding` delimited arrays in models are the joined `string`. With `date-type: date`, `utcDateTime` is a
`Date` for every encoding: `httpDateCodec` and `unixTimestampCodec` (in `models/codecs.ts`) decode/encode RFC 7231 and
Unix-seconds wire values, and the clients send such parameters as `toUTCString()` / epoch seconds and read such
headers back. Delimited array **parameters** stay typed arrays and are joined with their delimiter when sent.

**TypeScript `big-numbers`** (`number` default, `bigint`, `string`): `int64`/`uint64`/`integer` become `bigint`
(or exact integer strings) and `numeric`/`decimal`/`decimal128` exact decimal strings, while the wire stays a JSON
number — decoded and encoded losslessly by codecs (`parseJson` reads number source text, `stringifyJson` writes
`JSON.rawJSON`), only at the declared positions. `@encode(string)` still selects a JSON string. Bounds are compared
exactly (no `unsupported-bounds` warning for decimals in this mode). See [TypeScript](typescript.md#exact-large-numbers-big-numbers).

**TypeScript `features.defaults`** (default false): zod (`.default(…)`) and Effect (`withDecodingDefaultKey`) schemas
fill a missing property with its declared default. Defaults stay JSDoc-only for `@TS.type` overrides, schemas that
decode dates, exact numbers beyond a JavaScript number, and unions/discriminated hierarchies (their wire shape
differs from the collected value).

**TypeScript tuples and additional properties**: `[string, int32]` becomes a named tuple alias (`z.tuple`,
`Schema.Tuple`); `...Record<T>` adds an index signature (widened by the declared property types, as TypeScript
requires) and `.catchall(T)` / a rest record that checks only the undeclared keys.

TypeScript exclusive bounds (`@minValueExclusive`/`@maxValueExclusive`) become `.gt`/`.lt` (`isGreaterThan`/`isLessThan`),
and a constrained scalar's own constraints apply to array items and additional-property values (`Slug[]`).
TypeScript `@minValue`/`@maxValue` on `decimal`/`decimal128` (always a string) are not checked and warn
`unsupported-bounds`; the same bounds on an `@encode(string)`-encoded `int64`/`uint64`/`integer`/`safeint` **are**
checked, with a `BigInt`-comparing `.refine()` since the value can exceed `Number`'s safe range.

**TypeScript `enum-style`** (per declaration: `@meta("typescript", #{ enumStyle: "…" })`):

| Value | `enum PetKind { dog, cat }` | zod |
|---|---|---|
| `union-const` (default) | `type PetKind = "dog" \| "cat"` + `const PetKind = { Dog: "dog", Cat: "cat" } as const` | `z.enum(["dog", "cat"])` |
| `union` | the type only | same |
| `enum` | `enum PetKind { Dog = "dog", Cat = "cat" }` — not erasable syntax (`erasableSyntaxOnly`, Node type stripping), and literals are not assignable to it | `z.enum(PetKind)` |
| `const-array` | `const PetKindValues = ["dog", "cat"] as const` + `type PetKind = (typeof PetKindValues)[number]` | `z.enum(PetKindValues)` |

The `values` meta renames the tuple (`const-array`) or adds one (other styles); a tuple named like another generated
type is a `duplicate-type-name` error. Extensible unions (`"a" | "b" | string`) stay `"a" | "b" | (string & {})`.

**TypeScript `declaration: type`** emits `export type Pet = { … };` (generic `Page<T>`, supertypes as `Base & { … }`);
schemas are unchanged. **`features.readonly`** makes every model property `readonly` (arrays stay `T[]`); override it
per model or namespace with `@meta("typescript", #{ features: #{ readonly: true } })`; a property's own
`@meta("typescript", #{ readonly: false })` still wins.

**TypeScript `date-type: date`** maps `utcDateTime` (and scalars extending it) to `Date` through the zod 4 codec
`dateTimeCodec` (`models/codecs.ts`, or `types.ts` in the single-file layout), so it needs `features.zod`
(without it: `unsupported-feature` warning, dates stay strings). `offsetDateTime` (a `Date` drops the offset),
`plainDate`, `plainTime` and `duration` stay strings. `dateUse`'s TypeScript type text is `globalThis.Date`, so a
generated type named `Date` cannot shadow it — no rename needed. `JSON.parse` never produces a `Date`, so the
clients decode and encode wherever JSON meets values:

- grouped client: responses, typed errors and events whose schema contains a date are parsed **even with
  `validate: false`** (the schema is a codec, so it always runs); `Date` query, path, header and cookie parameters
  and multipart text parts are sent as `toISOString()`; `Date` response headers become `Date`s (an unparsable
  header value becomes an `Invalid Date`, not an error); request bodies use `JSON.stringify` (`Date.toJSON()`) with
  no schema check, so grouped request bodies containing an invalid `Date` are not validated and an invalid `Date`
  serializes as `null`; Server Actions check `Date` input with `safeEncode` and forward the checked, key-stripped
  data decoded back to `Date`s (Next.js serializes `Date` across the action boundary); a per-status error factory
  whose body fails to decode against its schema falls back to the typed error class carrying the raw (undecoded)
  body instead of throwing or discarding it;
- flat client: results, events and the error model are decoded with their schema, with the same raw-body fallback
  on a decode failure; `features.validate` checks date bodies and query objects with `z.encode`; query, path and
  multipart values are sent as `toISOString()`.

Because a codec schema always runs (grouped: even with `validate: false`; flat: any result whose schema contains a
`Date`), decoding a `date-type: date` response also fully validates it — not just the `Date` fields. An enum member
the client doesn't know about, or a malformed `decimal` string, throws `ZodError` there even though it would
otherwise pass through unvalidated. TypeScript has no `enum-unknown` equivalent (see Kotlin's
`features.enum-unknown` below); for forward-compatible enums write `union { "a", "b", string }` instead (rendered
`"a" | "b" | (string & {})`, always accepted).

A `Base` model reached only through `@meta("typescript", #{ supertypes: #[...] })` (`interface X extends Base`) is
cast onto the schema rather than validated, so a `Date` field inherited that way is typed `Date` but not decoded by
the schema.

**Kotlin legacy `decimal: big-decimal`** (only with `features.precise-numbers: false`; exact numbers are the default since 0.3.2) generates `BigDecimalSerializer` in `ModelSerializers.kt`: it writes
`toPlainString()` as a JSON string and reads a JSON string or number. Round-tripping a decimal through `BigDecimal`
can change its scale or textual representation (e.g. trailing zeros, exponent form), so a value forwarded
unmodified is not guaranteed to serialize back byte-for-byte; `decimal: string` keeps the original string as-is.
Parameters use `toBigDecimal()` / `toPlainString()`; `@minValue`/`@maxValue` compare with `BigDecimal("n")`;
defaults are `BigDecimal("n")`.

**Kotlin `features.enum-unknown`** gives each string enum a last member `UNKNOWN` (`Unknown` with PascalCase members;
`UNKNOWN_` if a member already has the name) and a nested serializer: unknown wire values (bodies, events,
parameters) decode to it, and encoding it throws `SerializationException`. Default off — a server should answer an
unknown input value with 400; turn it on for client-only projects, or per enum/namespace with
``@meta("kotlin", #{ features: #{ `enum-unknown`: true } })``. Numeric enums are unaffected. TypeScript has no
`enum-unknown` equivalent — use `union { "a", "b", string }` for a forward-compatible enum there (see
`date-type: date` above for how that interacts with zod validation).

**Kotlin `scalar-style`** (per scalar: `@meta("kotlin", #{ scalarStyle: "…" })`, `@Kotlin.type` still wins):
`inline` (default) uses the base type; `typealias` declares `typealias PetId = String`; `value-class` declares
`@Serializable @JvmInline value class PetId(val value: String)` whose `init { }` checks the scalar's own
constraints (with `features.validation`) — constraints inherited along an `extends` chain are retained, with the nearest declaration winning
for each bound or pattern. Scalar constraints also apply to inline array and record elements. Value classes serialize as their value (the
wire is unchanged); Ktor parameters convert through the base type (`PetId(it)`, `id.value`); defaults render
`PetId("…")`. A property-level `@encode(string)` on a use of a value-class scalar whose own declaration is not
already string-encoded generates `<Name>AsStringSerializer` in `ModelSerializers.kt` — wrapping
`LongAsStringSerializer` (`Long`-based scalars) or the generated `ULongAsStringSerializer` (`ULong`-based) — once
per scalar, and annotates that use `@Serializable(with = <Name>AsStringSerializer::class)`, so the wire matches
the use's own `@encode(string)` while the class keeps its one declaration. `String`/`BigDecimal`-based value
classes (`decimal`/`decimal128`) already write a JSON string in legacy mode. In precise mode, an explicit
`@encode(string)` selects a string codec, including on a value-class use.


**Kotlin exact numbers.** `features.precise-numbers` (default true since 0.3.2) maps `integer` to `java.math.BigInteger`
and `numeric` to `java.math.BigDecimal`, with exact JSON-number serializers. `decimal`/`decimal128`
also write JSON numbers in this mode, retaining the `decimal` option's Kotlin type. `decimal: string`
preserves the numeric token text; `BigDecimal` preserves its value but may normalize exponent notation.
Explicit `@encode(string)` selects the corresponding JSON-string codec for all four scalar types.
Decoders reject the wrong primitive kind. Fixed-width types retain their normal mapping. Numeric literals
beyond the JVM integer range use exact numeric types automatically. Nested defaults and numeric bounds
retain exact values as well, and temporal bounds compare parsed logical values.

**Kotlin closed and open enums.** `features.numeric-enums` (default true since 0.3.2) emits numeric and mixed enums with JSON
codecs that distinguish `1` from `"1"`. `features.open-enums` (default true since 0.3.2) emits extensible string unions as value
classes with known constants and accepts future strings. Set either gate to `false` to restore the legacy numeric aliases / string typealiases.
