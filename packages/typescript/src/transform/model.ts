import type {
  ApiIR,
  ApiVersionConstant,
  AuthIR,
  AuthRequirementIR,
  HttpVerb,
  MetaScopes,
  ServerIR,
  StatusCodes,
} from "@abhigyakrishna/tspgen-core";
import type { TsImport } from "../imports.js";

/** A TypeScript type at a use site, with optional runtime schema expressions and the imports each needs. */
export interface TsTypeUse {
  text: string;
  imports: TsImport[];
  schema: string;
  schemaImports: TsImport[];
  /** Effect 4 codec expression and the model imports it needs. */
  effectSchema?: string;
  effectImports?: TsImport[];
  /**
   * The schema transforms values (it contains `dateTimeCodec`): `schema.parse(json)` decodes wire strings into
   * `Date`s, and `z.encode(schema, value)` / `schema.safeEncode(value)` validate `Date`s and return wire values.
   */
  codec?: true;
  /**
   * True only for a direct `dateUse` result (`text: "globalThis.Date"`): clients use this, not `text`, to decide
   * whether to call `.toISOString()` / `new Date(...)` on a value, so a model literally named `Date` cannot cause
   * a false match. Dropped by `arrayOf`/`recordOf`/`nullable` (their `text` is no longer exactly the global type).
   */
  date?: true;
  /** With `date`: a non-ISO wire form (`@encode(rfc7231)` / `@encode(unixTimestamp)`) parameters and headers use. */
  dateWire?: "rfc7231" | "unixTimestamp";
  /**
   * `big-numbers` "bigint"/"string": this value position itself may be a JSON number whose exact text the schema
   * needs (`int64` as `bigint`, `numeric` as its decimal text). Containers holding such a value (objects, arrays,
   * records, tuples) wrap their schema in `exactKeys` so the source text recorded by `parseJson` reaches it.
   * Kept by `nullable`/`unionOf`; containers do not inherit it.
   */
  exact?: true;
  /** A direct big-number use: `bigint`, or `text` (exact decimal/integer string); parameters and headers convert by it. */
  big?: "bigint" | "text";
  /** `features.format-checks`: the schemas check a string format (uuid, email, url), so a parameter counts as constrained. */
  checked?: true;
}

/** An element or attribute name of the generated XML codec. */
export interface TsXmlName {
  name: string;
  ns?: { namespace: string; prefix: string };
}

/** How the XML codec reads and writes one value. */
export type TsXmlValue =
  | "string"
  | "number"
  | "boolean"
  | { type: string }
  | { list: TsXmlValue; item: TsXmlName }
  | { map: TsXmlValue }
  | { unsupported: string };

export interface TsXmlField extends TsXmlName {
  /** JSON key of the property. */
  key: string;
  value: TsXmlValue;
  attribute?: true;
  /** The text content of the parent element. */
  text?: true;
  /** An array whose items (of type `value`) are directly in the parent element. */
  unwrapped?: true;
  required?: true;
  nullable?: true;
}

/** A model's fields (`rest`: the value type of its additional properties), or variants told apart by a field's value. */
export interface TsXmlType {
  fields?: TsXmlField[];
  rest?: TsXmlValue;
  by?: TsXmlField;
  variants?: Record<string, TsXmlValue>;
}

/** The generated XML codec (`encodeXml`, `decodeXml`): its output-relative file and the body types it knows. */
export interface TsXml {
  file: string;
  types: Record<string, TsXmlType>;
  /** By the key bodies name (`TsBody.xml` etc.). */
  roots: Record<string, TsXmlName & { value: TsXmlValue }>;
}

interface TsDeclBase {
  id: string;
  name: string;
  /** Output-relative path without extension: "models/Pet" (per-type layout) or "types" (single-file layout). */
  file: string;
  /** TypeSpec namespace of the source type ([] for anonymous types). */
  namespace: string[];
  docs?: string;
  deprecated?: string;
  meta: MetaScopes;
  /** Extra JSDoc lines from @meta. */
  jsdoc: string[];
}

export interface TsProperty {
  key: string;
  wireName: string;
  type: TsTypeUse;
  optional: boolean;
  docs?: string;
  deprecated?: string;
  /** JSON of the TypeSpec default, rendered as a JSDoc @default tag. */
  defaultDoc?: string;
  /** `features.defaults`: the default as a JavaScript expression, applied by the schemas to a missing key. */
  defaultValue?: string;
  meta: MetaScopes;
  readonly: boolean;
  jsdoc: string[];
}

export interface TsInterface extends TsDeclBase {
  kind: "interface";
  properties: TsProperty[];
  extends: TsTypeUse[];
  /** Type parameters of a generic interface (`Page<T>` → ["T"]); its zod schema is then a function. */
  typeParameters?: string[];
  /** Value type of additional (undeclared) properties: `...Record<string, T>` / an indexer in TypeSpec. */
  additional?: TsTypeUse;
  /** `interface X { … }` or `type X = { … };` (supertypes become an intersection); see the `declaration` option. */
  declaration: "interface" | "type";
}

export interface TsAlias extends TsDeclBase {
  kind: "alias";
  type: TsTypeUse;
}

export interface TsEnumMember {
  name: string;
  value: string | number;
  docs?: string;
  deprecated?: string;
  meta: MetaScopes;
}

/** How an enum (or closed string-literal union) is declared; see the `enum-style` option. */
export type EnumStyle = "union-const" | "union" | "enum" | "const-array";

export interface TsEnum extends TsDeclBase {
  kind: "enum";
  members: TsEnumMember[];
  style: EnumStyle;
  /** `features.enum-unknown`: the type and schemas also accept values outside the members. */
  open?: boolean;
  /**
   * Name of an exported const tuple of the values: the `values` meta, else `<Name>Values` with style `const-array`.
   * The type is derived from it, except with style `enum`.
   */
  values?: string;
}

export type TsDecl = TsInterface | TsAlias | TsEnum;

export interface TsParam {
  name: string;
  wireName: string;
  location: "path" | "query" | "header" | "cookie";
  type: TsTypeUse;
  /** True when constraint decorators refined `type.schema`. */
  constrained: boolean;
  optional: boolean;
  explode: boolean;
  /** `@encode(ArrayEncoding.*Delimited)`: array items are joined by this delimiter into one value. */
  delimiter?: string;
  deprecated?: string;
  /** A structured value (record, model, tuple): sent as its JSON text. */
  json?: true;
  docs?: string;
}

export interface TsBody {
  name: string;
  docs?: string;
  deprecated?: string;
  type: TsTypeUse;
  contentType: string;
  optional: boolean;
  kind: "single" | "multipart" | "file";
  /** Parts of a multipart body, in declaration order. */
  parts?: TsPart[];
  /** A file body: `type` is `globalThis.Blob`. */
  file?: { isText: boolean; contentTypes: string[] };
  /** A raw binary body (`bytes` with a non-JSON content type): sent as is. */
  binary?: true;
  /** A JSON Lines request stream: `type` is an (async) iterable of items, sent one JSON value per line. */
  jsonLines?: TsTypeUse;
  /** A scalar body with a non-JSON (text) media type: sent as its text. */
  text?: true;
  /** An XML body: the XML codec's key of its type. */
  xml?: string;
  /** Every declared media type, when there is more than one. */
  contentTypes?: string[];
  /** A raw custom request stream (`features.raw-streams`): chunks of bytes or text, sent as they come. */
  rawStream?: "bytes" | "text";
}

/** One part of a multipart body. */
export interface TsPart {
  /** Wire part name. */
  name: string;
  /** Key of the part's property on the body object (its JSON wire name). */
  key: string;
  kind: "file" | "text" | "json";
  multi: boolean;
  optional: boolean;
  /** Type of one value (`globalThis.Blob` for file parts). */
  type: TsTypeUse;
  /** Declared content types; [] when any. */
  contentTypes: string[];
}

export interface TsHeader {
  name: string;
  wireName: string;
  type: TsTypeUse;
  optional: boolean;
}

export interface TsResultVariant {
  /** How a non-JSON body is read (see `TsRead`). */
  read?: TsRead;
  /** A streamed body (server-sent events, JSON Lines): `body` is an `AsyncIterable` read lazily from the response. */
  stream?: TsStream;
  /** An XML body: the XML codec's key of its type. */
  xml?: string;
  parts?: TsPart[];
  statusCodes: StatusCodes;
  /** Fixed status; absent for ranges/default (the variant's `status` is then `number`). */
  status?: number;
  body?: TsTypeUse;
  contentType?: string;
  headers: TsHeader[];
}

export interface TsResultDecl {
  name: string;
  file: string;
  variants: TsResultVariant[];
}

/** A streamed response: the method yields `type`s (`result.type` is `AsyncIterable<type>`). */
export interface TsStream {
  /**
   * `sse`: server-sent events (default); `jsonl`: JSON Lines, one JSON value per line; `bytes` / `text`: raw
   * transport chunks of a custom stream (`features.raw-streams`), `Uint8Array`s or decoded strings.
   */
  protocol?: "sse" | "jsonl" | "bytes" | "text";
  /** Declared media type of a raw stream (its charset decodes text chunks). */
  contentType?: string;
  /** Element type: the events union of a typed stream, else `SseMessage`. */
  type: TsTypeUse;
  /** How each event of a typed stream is recognized and decoded. */
  events?: TsEvent[];
}

/** One event of a typed stream, as the client runtime decodes it. */
export interface TsEvent {
  /** SSE `event:` value. */
  event: string;
  /** How `data:` decodes: JSON, or text kept as a string / read as a number or boolean. */
  data: "json" | "text" | "number" | "boolean";
  /** Wire `data:` of a literal payload: the event is recognized by it and carries `value`. */
  literal?: string;
  value?: string | number | boolean | null;
  terminal: boolean;
}

/**
 * How a non-JSON success body is read: `bytes` as a `Uint8Array`, `file` as a `Blob` (a `File` when the response
 * names one), `multipart` as an object of its parts.
 */
export type TsRead = "bytes" | "file" | "multipart" | "text";

export type TsResult =
  | {
      kind: "single";
      type: TsTypeUse;
      status: number;
      contentType?: string;
      stream?: TsStream;
      read?: TsRead;
      parts?: TsPart[];
      xml?: string;
      headBoolean?: true;
    }
  | { kind: "union"; type: TsTypeUse; decl: TsResultDecl };

export interface TsErrorClass {
  name: string;
  file: string;
  body: TsTypeUse;
}

export interface TsError {
  statusCodes: StatusCodes;
  body?: TsTypeUse;
  contentType?: string;
  /** An XML body: the XML codec's key of its type. */
  xml?: string;
  /** The error class thrown for this response (`HttpError` when there is no body). */
  errorClass: TsTypeUse;
}

export interface TsOperation {
  id: string;
  name: string;
  verb: HttpVerb;
  path: string;
  /** RFC 6570 URI template of the path (see `OperationIR.uriTemplate`). */
  uriTemplate?: string;
  docs?: string;
  deprecated?: string;
  meta: MetaScopes;
  params: TsParam[];
  body?: TsBody;
  result: TsResult;
  errors: TsError[];
  /** Resolved `@useAuth` requirement (see `AuthRequirementIR`); absent without one. */
  auth?: AuthRequirementIR;
  /** Set by the Next.js client target for `webSocket` meta: the method opens a WebSocket instead of fetching. */
  webSocket?: true;
  /** Media types the client asks for: XML responses, and operations sharing a route that return different types. */
  accept?: string;
  /** A `@list` operation's paging; absent otherwise. */
  paging?: TsPaging;
}

/** A paging value read from a page: JSON keys from the response body root (or one header). */
export interface TsPagingField {
  location: "body" | "header";
  /** `key`: the property key (JSON name); `nullable`: it may be absent or null. */
  path: { key: string; nullable: boolean }[];
  header?: string;
}

/** A paging request input: a parameter (`TsParam.name`), or a top-level property of the body (its JSON key). */
export interface TsPagingParam {
  location: "query" | "header" | "path" | "cookie" | "body";
  name: string;
  wireName: string;
}

/** A `@list` operation's paging (see `PagingIR`) with TypeScript names. */
export interface TsPaging {
  itemType: TsTypeUse;
  items: TsPagingField;
  nextLink?: TsPagingField;
  prevLink?: TsPagingField;
  firstLink?: TsPagingField;
  lastLink?: TsPagingField;
  continuationToken?: { response: TsPagingField; request: TsPagingParam };
  offset?: TsPagingParam;
  pageIndex?: TsPagingParam;
  pageSize?: TsPagingParam;
}

export interface TsGroup {
  id: string;
  name: string;
  docs?: string;
  meta: MetaScopes;
  operations: TsOperation[];
}

export interface TsService {
  id: string;
  name: string;
  docs?: string;
  /** Every auth scheme the service or its operations use. */
  auth: AuthIR[];
  groups: TsGroup[];
  /** The service's servers (`@server`); absent without any. */
  servers?: ServerIR[];
}

export interface TsIR {
  declarations: TsDecl[];
  errorClasses: TsErrorClass[];
  results: TsResultDecl[];
  services: TsService[];
  /** True when some service has operations (api/ files are emitted). */
  apiActive: boolean;
  zod: boolean;
  effect?: boolean;
  /** The generated `SseMessage` interface, when an operation streams untyped server-sent events. */
  sseMessage?: TsInterface;
  /** The generated XML codec, when some body is XML. */
  xml?: TsXml;
  /** "" or ".js" — suffix for relative imports. */
  importExtension: string;
  /** "per-type": models/<Name>.ts; "single-file": every model in types.ts. */
  layout: "per-type" | "single-file";
  /** "date": `utcDateTime` is `Date` via the zod codec `dateTimeCodec` (only with zod); "string" otherwise. */
  dateType: "string" | "date";
  /** `big-numbers` option: how `int64`/`uint64`/`integer`/`numeric`/`decimal` are represented (wire stays a JSON number). */
  bigNumbers?: "number" | "bigint" | "string";
  /** Some type use reads an exact JSON number: clients and servers parse/serialize JSON with `parseJson`/`stringifyJson` (codecs file). */
  exactJson?: boolean;
  /** Output-relative file declaring `dateTimeCodec` ("models/codecs" or "types"), when some type use is a `Date`. */
  codecsFile?: string;
  /** Names of the date codecs the codecs file declares (`dateTimeCodec`, `httpDateCodec`, `unixTimestampCodec`). */
  codecs?: string[];
  /** `models/index.ts` is generated (per-type layout); false: `API_VERSION` goes to `models/api-version.ts`. */
  barrel: boolean;
  /** Version constants of the versioned services (models barrel, or types.ts in the single-file layout). */
  apiVersions: ApiVersionConstant[];
  api: ApiIR;
}
