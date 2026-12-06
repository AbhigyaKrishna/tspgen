import type { ApiIR, AuthKind, ServerIR, StatusCodes } from "@tspgen/core";
import type { ExtraPolicy, RustDateTimeMode, RustEdition, RustUuidMode } from "../lib.js";

/** Rust IR: models, enums, unions, tuples, forms, XML shapes, and HTTP operations shared by all Rust targets. */
export interface RustIR {
  api: ApiIR;
  /** Rust module path of models (e.g. `models` or `pets::models`). */
  moduleName: string;
  /** Output directory path matching `moduleName` (e.g. `models` or `pets/models`). */
  moduleDir: string;
  /** Rust edition (`"2021"` or `"2024"`). */
  edition: RustEdition;
  /** Unknown JSON property policy (`"ignore" | "allow" | "forbid"`). */
  extra: ExtraPolicy;
  /** UUID mapping (`"string" | "uuid"`). */
  uuid: RustUuidMode;
  /** Date/time mapping (`"string" | "chrono"`). */
  dateTime: RustDateTimeMode;
  /** Active version when `version: "all"` is used. */
  allVersions?: string;
  docs: boolean;
  validation: boolean;
  enums: RustEnum[];
  openEnums: RustOpenEnum[];
  /** Discriminated base enums (polymorphic `@discriminator` hierarchies). */
  discriminatedBases: RustDiscriminatedBase[];
  /** Concrete model structs. */
  structs: RustStruct[];
  /** Discriminated and untagged unions. */
  unions: RustUnion[];
  /** Fixed-position tuple structs. */
  tuples: RustTuple[];
  /** Multipart form structs. */
  forms: RustForm[];
  /** Typed SSE event payload enums. */
  sseEventEnums: RustSseEventEnum[];
  /** Multi-body success response payload enums. */
  responseBodyEnums: RustResponseBodyEnum[];
  apiVersions: { name: string; value: string; serviceId: string }[];
  services: RustService[];
  hasOperations: boolean;
  xmlModels: RustXmlModel[];
  xmlPrefixes: [string, string][];
  uses: RustUses;
}

export interface RustUses {
  xml: boolean;
  regex: boolean;
  uuid: boolean;
  chrono: boolean;
  optionalPresence: boolean;
  bigInt: boolean;
  decimal: boolean;
  replyPaging: boolean;
  pageLinks: boolean;
  accept: boolean;
  shared: boolean;
  pathExpansion: boolean;
  mergePatch: boolean;
  webSocket: boolean;
  sse: boolean;
  jsonl: boolean;
  rawStream: boolean;
}

export interface RustXmlProp {
  wireName: string;
  xmlName: string;
  xmlNs?: string;
  attribute: boolean;
  unwrapped: boolean;
  isArray: boolean;
  itemName?: string;
  itemNs?: string;
  childModelKey?: string;
  wireKind: "string" | "number" | "boolean";
}

export interface RustXmlModel {
  key: string;
  typeName: string;
  rootName: string;
  rootNs?: string;
  props: RustXmlProp[];
  hasExtra: boolean;
}

export interface RustXmlBody {
  rootName: string;
  rootNs?: string;
  modelKey: string;
  isArray: boolean;
  itemName?: string;
}

export interface RustEnumMember {
  name: string;
  value: string | number;
  numericText?: string;
  valueKind: "string" | "int" | "float";
  docs?: string;
  deprecated?: string;
}

export interface RustEnum {
  id: string;
  name: string;
  subModule?: string;
  docs?: string;
  deprecated?: string;
  derives: string[];
  attrs: string[];
  /** `"string" | "int" | "bigint" | "float" | "mixed"`. */
  kind: "string" | "int" | "bigint" | "float" | "mixed";
  /** `features.enum-unknown`: adds `Unknown(String)` variant. */
  unknown: boolean;
  members: RustEnumMember[];
}

export interface RustOpenEnum {
  id: string;
  name: string;
  subModule?: string;
  docs?: string;
  deprecated?: string;
  derives: string[];
  attrs: string[];
  members: { constName: string; methodName: string; value: string; docs?: string; deprecated?: string }[];
}

export interface RustCodecSpec {
  /** Custom wire encoding helper if any. */
  wireKind?:
    | "string-number"
    | "string-bool"
    | "base64"
    | "base64url"
    | "http-date"
    | "unix-seconds"
    | "unix-milliseconds"
    | "duration-seconds"
    | "duration-milliseconds"
    | "delimited-array";
  delimiter?: string;
  /** Rust expression that encodes a value reference `v` to `serde_json::Value`. */
  encodeJson?: (expr: string) => string;
  /** Rust expression that decodes a `&serde_json::Value` `v` into `Result<T, String>`. */
  decodeJson?: (expr: string) => string;
}

export interface RustField {
  name: string;
  rawName: string;
  wireName: string;
  /** Full Rust field type (including `Option<...>`, `Box<...>`, or `OptionalValue<...>`). */
  type: string;
  /** Inner non-optional, non-boxed Rust type. */
  innerType: string;
  /** Whether the inner value is wrapped in `Box<...>` to break a recursive size cycle. */
  boxed: boolean;
  optional: boolean;
  nullable: boolean;
  /** True when `features.optional-presence` wraps this field in `OptionalValue<T>`. */
  optionalPresence: boolean;
  /** Wire encoding hint for custom JSON/text serialization. */
  wireEncoding?: RustWireEncoding;
  /** Default expression for the inner value (when declared). */
  defaultExpr?: string;
  /** Literal constraint, when the field type is a literal. */
  literalValue?: { kind: "string" | "number" | "boolean" | "null"; text: string };
  /** Generated validation check statements operating on `v: &InnerType` and `path: &str`. */
  checks: string[];
  /** Whether nested `validate()` should be called on the inner value. */
  validateNested?: boolean;
  /** Nested validation expression operating on `v` and `path`. */
  nestedValidateExpr?: string;
  docs?: string;
  deprecated?: string;
  attrs: string[];
  /** Fixed discriminator wire value on this concrete model, if any. */
  discriminatorDefault?: string;
  /** True when the field type is `Vec<u8>` (base64 in JSON). */
  isBytes: boolean;
  /** True when the inner type is `f32`/`f64` or contains floats (affects `Eq` derive). */
  hasFloat: boolean;
}

export type RustWireEncoding =
  | { kind: "base64" }
  | { kind: "base64url" }
  | { kind: "string-int"; rustType: string }
  | { kind: "string-float"; rustType: string }
  | { kind: "string-bool" }
  | { kind: "string-bigint" }
  | { kind: "string-decimal" }
  | { kind: "http-date"; chrono: boolean }
  | { kind: "unix-int"; rustType: string; chrono: boolean }
  | { kind: "duration-seconds"; rustType: string }
  | { kind: "duration-milliseconds"; rustType: string }
  | { kind: "delimited-array"; delimiter: string; itemType: string; itemParse: string; itemFormat: string }
  | {
      kind: "vec";
      elem: "base64" | "base64url" | "string-parse" | "string-bigint" | "string-decimal";
      elemType: string;
      elemNullable: boolean;
    }
  | {
      kind: "map";
      val: "base64" | "base64url" | "string-parse" | "string-bigint" | "string-decimal";
      valType: string;
      valNullable: boolean;
    };

export interface RustDiscriminatedBase {
  id: string;
  name: string;
  subModule?: string;
  docs?: string;
  deprecated?: string;
  derives: string[];
  attrs: string[];
  discriminatorProperty: string;
  variants: {
    variantName: string;
    value: string;
    typeName: string;
    boxed: boolean;
    /** Whether the variant itself is a nested discriminated base enum. */
    isNestedBase: boolean;
  }[];
}

export interface RustStruct {
  id: string;
  name: string;
  subModule?: string;
  docs?: string;
  deprecated?: string;
  derives: string[];
  attrs: string[];
  typeParameters: string[];
  fields: RustField[];
  additionalProperties?: {
    type: string;
    valueValidateExpr?: string;
    checks: string[];
    wireEncoding?: RustWireEncoding;
    isBytes: boolean;
  };
  forbidExtra: boolean;
  allowExtra: boolean;
  fixedDiscriminators: { wireName: string; value: string }[];
  validation: boolean;
}

export interface RustUnionVariant {
  variantName: string;
  tag?: string;
  type: string;
  boxed: boolean;
  jsonKind: "object" | "array" | "string" | "number" | "boolean" | "null" | "any";
  isLiteralOrEnum: boolean;
  isBytes: boolean;
  wireEncoding?: RustWireEncoding;
  parseExpr?: string;
  formatExpr?: string;
  validateExpr?: string;
  docs?: string;
}

export interface RustUnion {
  id: string;
  name: string;
  subModule?: string;
  docs?: string;
  deprecated?: string;
  derives: string[];
  attrs: string[];
  kind: "discriminated-none" | "discriminated-object" | "untagged";
  discriminatorProperty?: string;
  envelopeProperty?: string;
  variants: RustUnionVariant[];
}

export interface RustTuple {
  id: string;
  name: string;
  subModule?: string;
  docs?: string;
  deprecated?: string;
  derives: string[];
  attrs: string[];
  items: {
    name: string;
    type: string;
    boxed: boolean;
    wireEncoding?: RustWireEncoding;
    isBytes: boolean;
    checks: string[];
    validateExpr?: string;
  }[];
  validation: boolean;
}

export interface RustPart {
  field: string;
  rawField: string;
  wire: string;
  kind: "file" | "text" | "json";
  multi: boolean;
  optional: boolean;
  elementType: string;
  fieldType: string;
  contentType?: string;
  isBytes: boolean;
  wireEncoding?: RustWireEncoding;
  parseExpr: string;
  formatExpr: string;
  docs?: string;
}

export interface RustForm {
  id: string;
  name: string;
  docs?: string;
  parts: RustPart[];
  tuple: boolean;
}

export type RustBodyKind =
  | "json"
  | "xml"
  | "text"
  | "bytes"
  | "file"
  | "multipart"
  | "sse"
  | "jsonl"
  | "raw-bytes"
  | "raw-text";

export interface RustEvent {
  name: string;
  variantName: string;
  type: string;
  kind: "json" | "text";
  terminal: boolean;
}

export interface RustSseEventEnum {
  name: string;
  events: RustEvent[];
}

export interface RustResponseBodyVariant {
  variantName: string;
  type: string;
  kind: RustBodyKind;
  contentType: string;
  statusCodes: StatusCodes;
  form?: RustForm;
  xml?: RustXmlBody;
  formatExpr?: string;
}

export interface RustResponseBodyEnum {
  name: string;
  variants: RustResponseBodyVariant[];
}

export interface RustPagingStep {
  field: string;
  optional: boolean;
  wireName: string;
}

export type RustPagingField = { kind: "body"; steps: RustPagingStep[] } | { kind: "header"; header: string };

export interface RustPaging {
  items: RustPagingStep[];
  nextLink?: RustPagingField;
  prevLink?: RustPagingField;
  firstLink?: RustPagingField;
  lastLink?: RustPagingField;
  token?: { response: RustPagingField; paramName: string; paramType: string; paramOptional: boolean };
  offset?: { paramName: string; paramType: string; paramOptional: boolean };
  pageIndex?: { paramName: string; paramType: string; paramOptional: boolean };
  pageSize?: { paramName: string; paramType: string; paramOptional: boolean };
  itemType: string;
}

export interface RustParam {
  name: string;
  rawName: string;
  wireName: string;
  location: "path" | "query" | "header" | "cookie";
  /** Full Rust parameter type (`Option<T>` when optional). */
  type: string;
  /** Unwrapped Rust parameter type (`T`). */
  innerType: string;
  optional: boolean;
  array: boolean;
  explode: boolean;
  delimiter: string;
  itemType?: string;
  json?: boolean;
  isBytes: boolean;
  wireEncoding?: RustWireEncoding;
  /** Expression formatting `&T` to `String` (for scalar/enum/json text). */
  formatExpr: string;
  /** Expression parsing `&str` to `Result<T, String>`. */
  parseExpr: string;
  /** Expression formatting `&Item` to `String` when `array` is true. */
  itemFormatExpr?: string;
  /** Expression parsing `&str` to `Result<Item, String>` when `array` is true. */
  itemParseExpr?: string;
  checks: string[];
  validateExpr?: string;
  docs?: string;
  deprecated?: string;
}

export interface RustBody {
  name: string;
  rawName: string;
  /** Unwrapped Rust body type (for streams: item type; for multipart: form struct; for file: ApiFile). */
  innerType: string;
  /** Full parameter type (`Option<innerType>` when optional). */
  type: string;
  kind: RustBodyKind;
  contentType: string;
  optional: boolean;
  mergePatch: boolean;
  isBytes: boolean;
  wireEncoding?: RustWireEncoding;
  parseExpr?: string;
  formatExpr?: string;
  validateExpr?: string;
  docs?: string;
  form?: RustForm;
  xml?: RustXmlBody;
}

export interface RustResponseHeader {
  name: string;
  wireName: string;
  type: string;
  innerType: string;
  optional: boolean;
  parseExpr: string;
  formatExpr: string;
}

export interface RustResponse {
  statusCodes: StatusCodes;
  isError: boolean;
  body?: {
    type: string;
    kind: RustBodyKind;
    contentType: string;
    form?: RustForm;
    events?: RustEvent[];
    eventEnumName?: string;
    xml?: RustXmlBody;
    variantName?: string;
    isBytes: boolean;
    wireEncoding?: RustWireEncoding;
    parseExpr?: string;
    formatExpr?: string;
  };
  headers: RustResponseHeader[];
  description?: string;
}

export interface RustPathPiece {
  kind: "literal" | "param";
  text: string;
  operator?: string;
  exploded?: "array" | "record";
  continued?: boolean;
  wire?: string;
  optional?: boolean;
}

export interface RustOperation {
  id: string;
  /** Rust method name (`read`, `list_pets`). */
  name: string;
  rawName: string;
  verb: string;
  path: string;
  pieces: RustPathPiece[];
  docs?: string;
  deprecated?: string;
  params: RustParam[];
  body?: RustBody;
  responses: RustResponse[];
  defaultStatus: number;
  /** Rust success payload type (`()` for bodyless, single type, or generated `<Op>Body` enum when distinct). */
  successType: string;
  /** Generated `<Op>Body` enum name when multiple distinct success body types exist. */
  responseBodyEnum?: string;
  /** Generated `<Op>Event` enum name for typed SSE responses. */
  sseEventEnum?: string;
  /** True when the operation returns `Reply<successType>` (multiple success statuses or response headers). */
  reply: boolean;
  /** Stream kind when the success response is a stream. */
  stream?: RustBodyKind;
  /** True for `@meta("rust", #{ webSocket: true })`. */
  webSocket?: boolean;
  paging?: RustPaging;
  consumes?: (string | null)[];
  produces: string[];
  accept?: string;
  auth?: string[][];
}

export interface RustGroup {
  id: string;
  /** PascalCase name stem (`Pets`). */
  name: string;
  /** snake_case method/field stem (`pets`). */
  attr: string;
  docs?: string;
  operations: RustOperation[];
}

export interface RustAuth {
  id: string;
  /** snake_case field/builder method name (`bearer_auth`). */
  attr: string;
  kind: AuthKind | "custom";
  location: "header" | "query" | "cookie";
  wireName: string;
  docs: string;
}

export interface RustService {
  id: string;
  name: string;
  docs?: string;
  servers: ServerIR[];
  auth: RustAuth[];
  groups: RustGroup[];
}
