import type {
  ApiIR,
  AuthRequirementIR,
  ConstraintsIR,
  FileBodyIR,
  PagingIR,
  ParamIR,
  PartIR,
  ResponseIR,
  TypeRef,
  XmlPropertyIR,
} from "@abhigyakrishna/tspgen-core";
import type { GoOptions } from "../options.js";

export interface GoType {
  text: string;
  /** A model pointer or nullable type already carries an absence marker. */
  pointer: boolean;
  imports?: string[];
}

export interface GoField {
  name: string;
  type: GoType;
  wireName: string;
  optional: boolean;
  ref: TypeRef;
  constraints?: ConstraintsIR;
  default?: unknown;
  docs?: string;
  /** An optional nullable field typed `Optional[T]` (features.optional-presence). */
  presence?: boolean;
  /** XML form, for models reachable from an XML body. */
  xml?: XmlPropertyIR;
}

interface GoDeclaration {
  id: string;
  name: string;
  namespace: string;
  docs?: string;
}

/** A discriminator a variant model writes and checks; `values[0]` is the one written. */
export interface GoUnionTag {
  property: string;
  /** TypeSpec name of a `@discriminator` property, whose overrides may have another JSON name. */
  name?: string;
  values: string[];
}

export interface GoStruct extends GoDeclaration {
  kind: "struct";
  fields: GoField[];
  tags: GoUnionTag[];
  /** The map holding JSON properties the model does not declare (`...Record<T>`, `extends Record<T>`). */
  additional?: { type: GoType; ref: TypeRef };
  typeParameters: string[];
  /** A tuple value type: fields are fixed positions encoded as a JSON array. */
  tuple: boolean;
  validation: boolean;
  validator: boolean;
  defaults: boolean;
  /** `false` when `New<Name>` belongs to a union variant constructor; defaults still apply when decoding. */
  hasConstructor?: boolean;
}

export interface GoEnum extends GoDeclaration {
  kind: "enum";
  base: "string" | "int64" | "float64";
  members: { name: string; value: string | number; docs?: string }[];
  /** A union widened by `string`: any string is valid; the constants name the known values. */
  open: boolean;
  unknown: boolean;
  /** Members mix string and numeric values: the Go type holds each member's text and the codec keeps its JSON kind. */
  mixed: boolean;
}

export interface GoAlias extends GoDeclaration {
  kind: "alias";
  type: GoType;
}

export interface GoUnionVariant {
  name: string;
  type: GoType;
  values: string[];
  /** First JSON byte class for untagged dispatch: `{ [ " 0 t`, or `*` for any. */
  kind: string;
  literal?: string;
  shape: string;
  /**
   * Parameter text rank by TypeSpec scalar: 0 none (bytes, unknown), 1 exact (`members`), 2 boolean, 3 integer family,
   * 4 float/decimal family, 5 other scalar with a non-string Go type, 6 string-typed (incl. open enums).
   */
  text: number;
  /** Exact texts for rank 1 (literal text or enum member values). */
  members: string[];
  docs?: string;
}

export interface GoUnion extends GoDeclaration {
  kind: "union";
  variants: GoUnionVariant[];
  discriminator?: { property: string; envelope: "none" | "object"; envelopeProperty: string };
  unknown: boolean;
  validation: boolean;
  /** Every variant has a text rank, so the union implements MarshalText/UnmarshalText. */
  text: boolean;
}

export type GoDecl = GoStruct | GoEnum | GoAlias | GoUnion;

export interface GoIR {
  api: ApiIR;
  packageName: string;
  module: string;
  declarations: GoDecl[];
  options: GoOptions;
  /** Runtime types for string-encoded scalars (`@encode(string)`) used by the API. */
  stringScalars: GoStringScalar[];
  /** Import paths of optional libraries the API's types map to (see `GO_LIBRARIES`). */
  libraries: string[];
  /** Runtime `@encode` wire types the API uses (`HTTPDate`, `PipeDelimited`, …). */
  wireTypes: string[];
  /** Operations carry XML bodies: the models runtime has the XML codec. */
  xml: boolean;
  /** Parameters, headers or XML carry base64 bytes: the parameter codec handles `[]byte`. */
  bytesText: boolean;
}

/** A runtime named type holding `base` that is encoded as a JSON string. */
export interface GoStringScalar {
  name: string;
  base: string;
  /** Unbounded `integer` as `json.Number`: decoded text must be an integer. */
  integer: boolean;
  /** A library value type (shopspring Decimal) embedded rather than converted. */
  library?: boolean;
}

/** How an HTTP body travels: JSON, scalar text, raw bytes, a file, multipart parts, or a stream. */
export type GoBodyKind =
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

export interface GoBody {
  kind: GoBodyKind;
  docs?: string;
  type: TypeRef;
  optional: boolean;
  contentTypes: string[];
  constraints?: ConstraintsIR;
  /** JSON Lines item type. */
  item?: TypeRef;
  /** Root element of an XML body ("prefix|namespace|name"). */
  xmlRoot?: string;
  parts?: PartIR[];
  file?: FileBodyIR;
}

export interface GoResponse {
  response: ResponseIR;
  body?: GoBody;
}

export interface GoOperation {
  id: string;
  name: string;
  verb: string;
  path: string;
  /** RFC 6570 URI template of the path (see `OperationIR.uriTemplate`). */
  uriTemplate?: string;
  params: ParamIR[];
  body?: GoBody;
  /** Success responses, lowest status first. */
  successes: GoResponse[];
  /** The first success response. */
  success: ResponseIR;
  /** The first success response's status (a range's start). */
  status: number;
  /** One fixed-status success without headers: methods return its body directly. */
  simple: boolean;
  group: string;
  namespace: string;
  serviceId: string;
  errors: ResponseIR[];
  auth?: AuthRequirementIR;
  paging?: PagingIR;
  /** `@meta("go", #{ webSocket: true })`: a GET handshake upgraded to a WebSocket connection. */
  webSocket?: boolean;
  /** Another operation has the same verb and path. */
  shared?: boolean;
  docs?: string;
}
