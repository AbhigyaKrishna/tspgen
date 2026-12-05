/** Decorator data keyed by fully-qualified decorator name; one args array per application. */
export type DecoratorData = Record<string, unknown[][]>;

export type TypeRef =
  /** `args`: type arguments of a generic model (one with `typeParameters`). */
  | { kind: "named"; id: string; args?: TypeRef[] }
  /** A type parameter of the enclosing generic model. */
  | { kind: "typeParam"; name: string }
  | { kind: "array"; of: TypeRef; delimiter?: string }
  | { kind: "map"; of: TypeRef }
  /** `encoding: "string"`: `@encode(string)` on an integer or decimal (property or scalar): a JSON string on the wire. */
  | { kind: "scalar"; name: string; custom?: CustomScalarIR; encoding?: "string"; wireEncoding?: WireEncodingIR }
  | { kind: "literal"; value: string | number | boolean | null; numericText?: string }
  | { kind: "nullable"; of: TypeRef }
  /** `Http.File` or a model extending it: each language maps it to its built-in file type. */
  | { kind: "file" }
  | { kind: "unknown" };

/** A user-declared scalar; `name` on the TypeRef is its TypeSpec std root. */
export interface WireEncodingIR {
  name: string;
  type: string;
}

export interface CustomScalarIR extends DocInfo {
  id: string;
  name: string;
  /** TypeSpec namespace of the scalar. */
  namespace: string[];
  /** The std scalar this scalar ultimately extends (same as `TypeRef.name` on a ref to it). */
  root: string;
  /**
   * `@encode(string)` nearest along this scalar's own chain (itself, else its base scalars up to `root`); absent
   * without one. Independent of any `@encode` a property applies to a use of this scalar (see `TypeRef.encoding`).
   */
  encoding?: "string";
  wireEncoding?: WireEncodingIR;
  /** `@format` nearest along the scalar's base chain (e.g. "uuid"). */
  format?: string;
  /** Constraints inherited from the scalar's base chain; nearest declaration wins. */
  constraints?: ConstraintsIR;
  decorators: DecoratorData;
  /**
   * Decorators of the enclosing namespaces, outermost first; present only when one of them has non-TypeSpec
   * decorators. Used for `@meta` feature overrides (`features`, e.g. `docs`), which namespaces pass on to the
   * scalars they enclose — same as `NamedTypeBase.namespaceDecorators` for models, enums and unions.
   */
  namespaceDecorators?: DecoratorData[];
}

/** TypeSpec constraint decorators on a property (or its scalar type). */
export interface ConstraintsIR {
  /** Bounds whose exact value is not representable as a JavaScript number. */
  numericBounds?: Partial<Record<NumericBound, string>>;
  /** Logical ISO values of date/time/duration bounds. */
  scalarBounds?: Partial<Record<NumericBound, string>>;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  minValue?: number;
  maxValue?: number;
  minValueExclusive?: number;
  maxValueExclusive?: number;
  pattern?: string;
}

export type NumericBound = "minValue" | "maxValue" | "minValueExclusive" | "maxValueExclusive";

export interface DocInfo {
  docs?: string;
  deprecated?: string;
}

interface NamedTypeBase extends DocInfo {
  id: string;
  name: string;
  namespace: string[];
  decorators: DecoratorData;
  /**
   * Decorators of the enclosing namespaces, outermost first; present only when one of them has non-TypeSpec
   * decorators. Used for `@meta` feature overrides (`features`), which namespaces pass on to their types.
   */
  namespaceDecorators?: DecoratorData[];
}

export interface ModelIR extends NamedTypeBase {
  kind: "model";
  /** Fixed-position tuple represented by item1, item2, ... properties; JSON is an array. */
  tuple?: boolean;
  properties: PropertyIR[];
  baseId?: string;
  additionalProperties?: TypeRef;
  /** mapping: discriminator value → model id */
  discriminator?: { property: string; mapping: Record<string, string> };
  /**
   * Template-instance arguments (`Page<Pet>` → [Pet]) of a mapped instance collected per use
   * (`generics: false`, or a template that cannot be generic); absent otherwise.
   */
  templateArgs?: TypeRef[];
  /** Type parameter names of a generic model (`Page<T>` → ["T"]); its uses are `named` refs with `args`. */
  typeParameters?: string[];
  /** Declares `HttpPart` properties: a multipart body shape, never serialized as JSON. */
  multipart?: boolean;
  xml?: XmlIR;
}

export interface PropertyIR extends DocInfo {
  name: string;
  wireName: string;
  xml?: XmlPropertyIR;
  type: TypeRef;
  optional: boolean;
  default?: unknown;
  /** Present only when at least one constraint applies. */
  constraints?: ConstraintsIR;
  decorators: DecoratorData;
}

export interface EnumIR extends NamedTypeBase {
  kind: "enum";
  members: EnumMemberIR[];
}

export interface EnumMemberIR extends DocInfo {
  name: string;
  value: string | number;
  numericText?: string;
  decorators: DecoratorData;
}

export interface UnionIR extends NamedTypeBase {
  kind: "union";
  variants: UnionVariantIR[];
  discriminator?: { property: string; envelope: "object" | "none"; envelopeProperty: string };
  /**
   * An `@events` union (`@typespec/events`): the events of a typed server-sent event stream, one per variant, in
   * declaration order. `variants` then hold the event payload types.
   */
  events?: EventIR[];
  /** JSON-lines items use the declared union's JSON wire shape rather than SSE event envelopes. */
  jsonLines?: boolean;
}

/** One event of an `@events` union. */
export interface EventIR {
  /** SSE `event:` field value: the variant name, "message" for an unnamed variant. */
  name: string;
  /** Payload type: the `@data` property's type of an event envelope, else the variant's type. */
  payload: TypeRef;
  /**
   * Payload content type: its `@contentType`; otherwise "text/plain" for string (and string literal) payloads,
   * "application/json" for the others.
   */
  contentType: string;
  /** `@terminalEvent`: the server ends the stream after this event. */
  terminal: boolean;
  docs?: string;
}

/** A streamed response body. */
export interface StreamIR {
  protocol: "sse";
  /** Events of a typed stream (the response body type is the `@events` union); absent for an untyped stream. */
  events?: EventIR[];
}

export interface UnionVariantIR extends DocInfo {
  decorators?: DecoratorData;
  name?: string;
  type: TypeRef;
}

export type TypeIR = ModelIR | EnumIR | UnionIR;

export interface ApiIR {
  services: ServiceIR[];
  types: TypeIR[];
  /**
   * Every distinct user-declared scalar referenced (as `TypeRef.custom`) anywhere in `services`/`types`, one entry
   * per TypeSpec `Scalar` (see `TypeCollector.getCustomScalars`): every `TypeRef.custom` pointing at the same
   * scalar is the very same object, so mutating an entry here (e.g. `stripDocs` deleting `docs`) is visible through
   * every reference.
   */
  customScalars: CustomScalarIR[];
}

export interface ServiceIR extends DocInfo {
  id: string;
  name: string;
  title?: string;
  namespace: string[];
  servers: ServerIR[];
  auth: AuthIR[];
  /** The version generated, for a `@versioned` service (the `version` option, or its latest version). */
  version?: { name: string; value: string };
  groups: OperationGroupIR[];
}

export interface ServerIR {
  url: string;
  description?: string;
  parameters: string[];
  /** The `{name}` variables of `url`, in declaration order; present only when there are any. */
  variables?: ServerVariableIR[];
}

export interface ServerVariableIR extends DocInfo {
  name: string;
  /** Default value as text; a variable without one must be supplied. */
  default?: string;
  /** Allowed values (an enum or string-literal union). */
  values?: string[];
}

/** XML form of a declaration or property (`BuildOptions.xml`, specs with an XML body only). */
export interface XmlIR {
  /** Element or attribute name (`@encodedName("application/xml", …)` / `@Xml.name`, else the declared name). */
  name: string;
  ns?: XmlNamespaceIR;
}

export interface XmlNamespaceIR {
  namespace: string;
  prefix: string;
}

export interface XmlPropertyIR extends XmlIR {
  /** `@Xml.attribute`: an attribute of the parent element. */
  attribute?: boolean;
  /** `@Xml.unwrapped`: array items directly in the parent; a scalar as the parent's text content. */
  unwrapped?: boolean;
  /** Element name of one item of an array property (its type's XML name). */
  item?: XmlIR;
}

/** An auth scheme; `ServiceIR.auth` lists every scheme the service or any of its operations uses. */
export interface AuthIR {
  /** Scheme id (the scheme model's name); a different scheme reusing an id gets `_` appended, as in OpenAPI output. */
  id: string;
  type: "http" | "apiKey" | "oauth2" | "openIdConnect" | "noAuth";
  scheme?: string;
  in?: "header" | "query" | "cookie";
  name?: string;
}

export interface OperationGroupIR extends DocInfo {
  id: string;
  name: string;
  namespace: string[];
  decorators: DecoratorData;
  /**
   * Decorators of the namespaces enclosing the group, outermost first (the group's own excluded), excluding the
   * global namespace.
   */
  namespaceDecorators: DecoratorData[];
  /**
   * Where `id`/`decorators`/`docs` come from: `"interface"` normally, or `"namespace"` for operations declared
   * directly in a namespace (no interface) — that namespace's own `@meta` checks (`checkMetaFeatures`) already
   * ran as `"namespace"` while walking every namespace in the program, so it must not be checked again as
   * `"interface"` (an override level like `"model"` allows one kind and not the other).
   */
  container: "interface" | "namespace";
  operations: OperationIR[];
}

export type HttpVerb = "get" | "put" | "post" | "patch" | "delete" | "head";

export interface OperationIR extends DocInfo {
  id: string;
  name: string;
  verb: HttpVerb;
  path: string;
  /** The RFC 6570 URI template (`/pets{/id}{?limit}`): path expansion operators and optional segments. */
  uriTemplate?: string;
  params: ParamIR[];
  body?: BodyIR;
  responses: ResponseIR[];
  decorators: DecoratorData;
  /** Resolved `@useAuth` (operation, then interface, then enclosing namespaces); absent when none applies. */
  auth?: AuthRequirementIR;
  /** A `@list` operation (TypeSpec 1.x paging) whose paging shape clients can follow; absent otherwise. */
  paging?: PagingIR;
}

/**
 * How a `@list` operation pages: where each page carries its items and the links/token to the next page (from the
 * success response), and which request parameters select a page. A next link or continuation token, when present,
 * is what clients follow; otherwise they step `offset` (by the item count) or `pageIndex` (by one).
 */
export interface PagingIR {
  /** The `@pageItems` array of the success response body. */
  items: PagingFieldIR;
  /** Item type of `items`. */
  itemType: TypeRef;
  nextLink?: PagingFieldIR;
  prevLink?: PagingFieldIR;
  firstLink?: PagingFieldIR;
  lastLink?: PagingFieldIR;
  /** `@continuationToken` on both sides: read from the response, sent back through the request parameter. */
  continuationToken?: { response: PagingFieldIR; request: PagingParamIR };
  offset?: PagingParamIR;
  pageIndex?: PagingParamIR;
  pageSize?: PagingParamIR;
}

/** A paging value of the success response: a property path in its body, or one of its headers. */
export interface PagingFieldIR {
  location: "body" | "header";
  /** body: properties from the body root to the value; header: the one header property. */
  path: PagingSegmentIR[];
  /** Header field name (location "header"). */
  header?: string;
}

/** One property along a paging path. */
export interface PagingSegmentIR {
  /** TypeSpec property name. */
  name: string;
  /** JSON name (`@encodedName("application/json", …)`, else `name`). */
  wireName: string;
  /** Id of the named model declaring the property (its `ModelIR`), when it is one. */
  model?: string;
}

/** A paging request input: an operation parameter (`ParamIR.name`), or a property of the request body. */
export interface PagingParamIR {
  location: "query" | "header" | "path" | "cookie" | "body";
  /** `ParamIR.name` of a parameter; the top-level body property's name for "body". */
  name: string;
  wireName: string;
  /** location "body": properties from the body root (one, the only shape supported). */
  path?: PagingSegmentIR[];
}

/**
 * An operation's auth requirement: any one of `options` suffices, and each option lists scheme ids
 * (`AuthIR.id`) that are all required. `NoAuth` is an empty option: `@useAuth(NoAuth)` is `[[]]`,
 * `@useAuth(A | NoAuth)` is `[["A"], []]`, `@useAuth(A & B)` is `[["A", "B"]]`.
 */
export interface AuthRequirementIR {
  options: string[][];
}

export interface ParamIR extends DocInfo {
  name: string;
  wireName: string;
  location: "path" | "query" | "header" | "cookie";
  type: TypeRef;
  optional: boolean;
  explode: boolean;
  constraints?: ConstraintsIR;
}

export interface BodyIR {
  /** Tuple-form multipart data preserves positional parts as well as explicit names. */
  tupleMultipart?: boolean;
  /** The item type of a declared JSON-lines request stream. */
  jsonLines?: TypeRef;
  /** Custom declared stream, exposed as wire chunks without inferring item framing. */
  rawStream?: "bytes" | "text";
  /** Name of the explicit `@body` parameter, when there is one. */
  name?: string;
  /** Doc comment of the explicit `@body` parameter. */
  docs?: string;
  /** Deprecation metadata of the explicit `@body` parameter, when retained by the language. */
  deprecated?: string;
  type: TypeRef;
  contentTypes: string[];
  optional: boolean;
  kind: "single" | "multipart" | "file";
  /** Constraint decorators of the explicit `@body` parameter. */
  constraints?: ConstraintsIR;
  /** Parts of a `multipart` body (model form), in declaration order. */
  parts?: PartIR[];
  /** A `file` body (`Http.File`). */
  file?: FileBodyIR;
}

/** One part of a model-form `@multipartBody`. */
export interface PartIR {
  /** Wire part name. */
  name: string;
  /** Property of the multipart body model defining the part. */
  property: string;
  optional: boolean;
  /** `HttpPart<T>[]`: the part may repeat. */
  multi: boolean;
  kind: "file" | "text" | "json";
  /** Value type of one part: `{ kind: "file" }` for files, else the part's `T`. */
  type: TypeRef;
  /** Allowed part content types; for file parts the declared file content types ([] when any). */
  contentTypes: string[];
  docs?: string;
}

export interface FileBodyIR {
  /** The file contents are declared as `string` rather than `bytes`. */
  isText: boolean;
  /** Declared file content types ([] when any). */
  contentTypes: string[];
}

export type StatusCodes = number | { start: number; end: number } | "default";

export interface ResponseIR {
  statusCodes: StatusCodes;
  description?: string;
  isError: boolean;
  headers: HeaderIR[];
  /**
   * `stream`: a server-sent event success response (`text/event-stream`). Its `type` is the `@events` union of a
   * typed stream, the declared body type (string) otherwise. Other protocols use `jsonLines` or `rawStream`.
   */
  body?: {
    type: TypeRef;
    contentTypes: string[];
    stream?: StreamIR;
    file?: FileBodyIR;
    jsonLines?: TypeRef;
    rawStream?: "bytes" | "text";
    multipart?: { parts: PartIR[]; tuple: boolean };
  };
}

export interface HeaderIR {
  name: string;
  wireName: string;
  type: TypeRef;
  optional: boolean;
}
