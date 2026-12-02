import type { ApiIR, AuthKind, ServerIR, StatusCodes } from "@abhigyakrishna/tspgen-core";
import type { ExtraPolicy } from "../lib.js";

/** Python IR: the models module plus the HTTP operations every Python target shares. */
export interface PyIR {
  api: ApiIR;
  /** Dotted import path of the models package. */
  packageName: string;
  /** Directory of the models package, relative to the models output dir. */
  packagePath: string;
  extra: ExtraPolicy;
  docs: boolean;
  typeVars: PyTypeVar[];
  enums: PyEnum[];
  /** Classes in definition order (bases first). */
  classes: PyClass[];
  /** Type aliases in definition order, emitted after every class. */
  aliases: PyAlias[];
  apiVersions: { name: string; value: string; serviceId: string }[];
  services: PyService[];
  /** Multipart form classes of request and response bodies. */
  forms: PyForm[];
  /** Operations that exist in any service. */
  hasOperations: boolean;
}

export interface PyTypeVar {
  name: string;
  /** TypeSpec type parameter name. */
  param: string;
}

export interface PyEnum {
  id: string;
  name: string;
  docs?: string;
  /** `features.enum-unknown`: unknown wire values decode to UNKNOWN pseudo-members. */
  unknown?: boolean;
  /** Mixin base: `str`, `int`, `float`, or "" for a mixed enum. */
  base: string;
  members: { name: string; value: string; docs?: string }[];
}

export interface PyField {
  name: string;
  wireName: string;
  /** Annotation text (unquoted; the module uses postponed evaluation). */
  annotation: string;
  /** ` = ...` assignment text, "" when the field is required without a default. */
  assign: string;
  docs?: string;
  optional: boolean;
  nullable: boolean;
}

export interface PyClass {
  id: string;
  name: string;
  docs?: string;
  deprecated?: string;
  bases: string[];
  fields: PyField[];
  /** `model_config` keyword arguments. */
  config: string[];
  /** Value annotation of additional properties (`__pydantic_extra__`). */
  extra?: string;
}

export interface PyAlias {
  id: string;
  name: string;
  docs?: string;
  value: string;
}

export type PyBodyKind = "json" | "text" | "bytes" | "file" | "multipart" | "sse" | "jsonl" | "raw-bytes" | "raw-text";

/** One part of a multipart form. */
export interface PyPart {
  /** Python field of the form class. */
  field: string;
  /** Wire part name. */
  wire: string;
  kind: "file" | "text" | "json";
  multi: boolean;
  optional: boolean;
  /** Annotation of one part value inside the models module (`_api.File` for files). */
  annotation: string;
  /** The same annotation outside the models module. */
  qualified: string;
  contentType?: string;
}

/** A multipart form: a dataclass in the models module. */
export interface PyForm {
  id: string;
  name: string;
  docs?: string;
  parts: PyPart[];
  tuple: boolean;
}

/** One event of a typed server-sent event stream. */
export interface PyEvent {
  name: string;
  annotation: string;
  kind: "json" | "text";
  terminal: boolean;
}

export interface PyPaging {
  /** Python attribute path from the page body to its items. */
  items: string[];
  nextLink?: string[];
  token?: { response: string[]; param: string };
  offset?: string;
  pageIndex?: string;
  pageSize?: string;
  /** Annotation of one item. */
  item: string;
}

export interface PyParam {
  /** Python argument name. */
  name: string;
  wireName: string;
  location: "path" | "query" | "header" | "cookie";
  /** Annotation of the argument, without `| None` for optional parameters. */
  annotation: string;
  optional: boolean;
  /** Query/header array sent as repeated values (`explode`) or joined by `delimiter`. */
  array: boolean;
  explode: boolean;
  delimiter: string;
  /** Annotation of one array item (array parameters). */
  item?: string;
  /** A structured value (model, record, tuple, tagged union) sent as JSON text. */
  json?: boolean;
  docs?: string;
  deprecated?: string;
}

export interface PyBody {
  name: string;
  /** Annotation of the argument (for streamed bodies: one item; for forms: the form class). */
  annotation: string;
  kind: PyBodyKind;
  contentType: string;
  optional: boolean;
  docs?: string;
  form?: PyForm;
}

export interface PyResponseHeader {
  name: string;
  wireName: string;
  annotation: string;
  optional: boolean;
}

export interface PyResponse {
  statusCodes: StatusCodes;
  /** Python expression of the status: `200`, `(400, 499)`, or `None` for default. */
  statusExpr: string;
  isError: boolean;
  body?: { annotation: string; kind: PyBodyKind; contentType: string; form?: PyForm; events?: PyEvent[] };
  headers: PyResponseHeader[];
  description?: string;
}

export interface PyPathPiece {
  kind: "literal" | "param";
  /** Literal text, or the Python argument name. */
  text: string;
  /** RFC 6570 operator of a parameter: "" simple, "+" reserved, "#", "/", ".", ";". */
  operator?: string;
  /** Not the first variable of its expression (`{a,b}`). */
  continued?: boolean;
  wire?: string;
  optional?: boolean;
}

export interface PyOperation {
  id: string;
  /** Name of the operation's `OperationSpec` constant in the models package's `operations` module. */
  spec: string;
  /** Python method name. */
  name: string;
  verb: string;
  /** TypeSpec route path (`/pets/{id}`). */
  path: string;
  /** Path split into literal text and parameters (path segments joined with "/"). */
  pieces: PyPathPiece[];
  docs?: string;
  deprecated?: string;
  params: PyParam[];
  body?: PyBody;
  responses: PyResponse[];
  /** Status a plain (non-Reply) service result is sent with. */
  defaultStatus: number;
  /** Annotation of the success value (union of success bodies; `None` without one). */
  successAnnotation: string;
  /** Whether a success response declares headers or several statuses (results are `Reply`). */
  reply: boolean;
  /** The success body is a stream (SSE, JSON Lines, raw); `successAnnotation` is then one element. */
  stream?: PyBodyKind;
  /** `@meta("python", #{ webSocket: true })`: the operation is a WebSocket handshake. */
  webSocket?: boolean;
  paging?: PyPaging;
  /** `@useAuth` alternatives (scheme attr names); absent when none applies. */
  auth?: string[][];
}

export interface PyGroup {
  id: string;
  /** Class-name stem (`Pets`). */
  name: string;
  /** Attribute / function stem (`pets`). */
  attr: string;
  docs?: string;
  operations: PyOperation[];
}

export interface PyAuth {
  id: string;
  /** snake_case attribute / argument name. */
  attr: string;
  /** `custom`: a scheme without generated credential handling (clients: `custom_auth`; servers: the authenticator). */
  kind: AuthKind | "custom";
  location: "header" | "query" | "cookie";
  /** Header, query parameter or cookie name the credential travels in. */
  wireName: string;
  docs: string;
}

export interface PyService {
  id: string;
  name: string;
  /** Name of the service's auth scheme table in the `operations` module. */
  authTable: string;
  docs?: string;
  servers: ServerIR[];
  auth: PyAuth[];
  groups: PyGroup[];
}
