import type { ApiIR, AuthKind, ServerIR, StatusCodes } from "@abhigyakrishna/tspgen-core";
import type { ExtraPolicy, JavaSerializer, JavaUuidMode, JavaVersion } from "../lib.js";

/** Java IR: models, runtime/codecs, XML shapes and HTTP operations shared by all Java targets. */
export interface JavaIR {
  api: ApiIR;
  /** Models Java package (e.g. `com.acme.pets.models`). */
  packageName: string;
  /** Models directory relative to models output dir (`com/acme/pets/models`). */
  packagePath: string;
  /** Runtime support package (`<packageName>.runtime`). */
  runtimePackage: string;
  /** Runtime directory relative to models output dir. */
  runtimePath: string;
  /** Target Java language version (`"11" | "17" | "21"`). */
  javaVersion: JavaVersion;
  /** JSON serializer (`"jackson" | "gson"`). */
  serializer: JavaSerializer;
  /** Unknown JSON property policy (`"ignore" | "allow" | "forbid"`). */
  extra: ExtraPolicy;
  /** UUID mapping (`"string" | "java"`). */
  uuid: JavaUuidMode;
  /** Active version when `version: "all"` is used. */
  allVersions?: string;
  docs: boolean;
  validation: boolean;
  enums: JavaEnum[];
  openEnums: JavaOpenEnum[];
  /** Discriminated base interfaces (sealed on Java 17/21 when same-package). */
  interfaces: JavaInterface[];
  /** Concrete model classes (topologically ordered bases first). */
  classes: JavaClass[];
  /** Discriminated and untagged unions. */
  unions: JavaUnion[];
  /** Fixed-position tuple types. */
  tuples: JavaTuple[];
  /** Multipart form models. */
  forms: JavaForm[];
  apiVersions: { name: string; value: string; serviceId: string }[];
  services: JavaService[];
  hasOperations: boolean;
  xmlModels: JavaXmlModel[];
  xmlPrefixes: [string, string][];
  uses: JavaUses;
}

export interface JavaUses {
  xml: boolean;
  optionalPresence: boolean;
  replyPaging: boolean;
  pageLinks: boolean;
  accept: boolean;
  shared: boolean;
  pathExpansion: boolean;
  mergePatch: boolean;
  webSocket: boolean;
}

export interface JavaXmlProp {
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

export interface JavaXmlModel {
  key: string;
  typeFqn: string;
  codecExpr: string;
  rootName: string;
  rootNs?: string;
  props: JavaXmlProp[];
  hasExtra: boolean;
}

export interface JavaXmlBody {
  rootName: string;
  rootNs?: string;
  modelKey: string;
  isArray: boolean;
  itemName?: string;
}

export interface JavaEnumMember {
  name: string;
  /** Raw JSON literal value (`"active"` or `1` or `1.5`). */
  value: string | number;
  /** Exact numeric text when numeric. */
  numericText?: string;
  /** Java expression for the member's value. */
  javaValue: string;
  /** Whether the JSON wire kind is string, integer, or decimal/float. */
  valueKind: "string" | "int" | "double";
  docs?: string;
  deprecated?: string;
}

export interface JavaEnum {
  id: string;
  name: string;
  packageName: string;
  packagePath: string;
  fqn: string;
  docs?: string;
  deprecated?: string;
  annotations: string[];
  /** Underlying Java value type: `java.lang.String`, `java.lang.Long`, `java.math.BigInteger`, `java.lang.Double`, or `java.lang.Object`. */
  valueType: string;
  /** `"string" | "int" | "bigint" | "double" | "mixed"`. */
  kind: "string" | "int" | "bigint" | "double" | "mixed";
  /** `features.enum-unknown`: emit extensible class with `UNKNOWN` instances instead of `enum`. */
  unknown: boolean;
  members: JavaEnumMember[];
}

export interface JavaOpenEnum {
  id: string;
  name: string;
  packageName: string;
  packagePath: string;
  fqn: string;
  docs?: string;
  deprecated?: string;
  annotations: string[];
  members: { name: string; value: string; docs?: string; deprecated?: string }[];
}

export interface JavaField {
  name: string;
  getter: string;
  setter: string;
  wireName: string;
  /** Boxed Java type (e.g. `java.lang.String`, `java.util.List<com.acme.Pet>`). */
  type: string;
  /** Unwrapped inner type when `optionalPresence` wraps it in `OptionalValue<T>`. */
  innerType: string;
  /** `ModelCodec<innerType>` Java expression. */
  codecExpr: string;
  optional: boolean;
  nullable: boolean;
  /** True when `features.optional-presence` wraps this field in `OptionalValue<innerType>`. */
  optionalPresence: boolean;
  /** True when the field type is `byte[]` (uses `Arrays.equals`/`Arrays.hashCode`). */
  isByteArray: boolean;
  /** Java expression for the default value, when one is defined. */
  defaultExpr?: string;
  /** Exact literal check expression / value if the property type is a literal. */
  literalValue?: { kind: "string" | "number" | "boolean" | "null"; text: string };
  /** Generated validation check statements (operating on local variable `v`). */
  checks: string[];
  docs?: string;
  deprecated?: string;
  annotations: string[];
  /** Whether this property is declared on a superclass already (for non-discriminated extends). */
  inherited?: boolean;
  /** Whether this property is a discriminator fixed to a literal value. */
  discriminatorDefault?: string;
}

export interface JavaInterface {
  id: string;
  name: string;
  packageName: string;
  packagePath: string;
  fqn: string;
  docs?: string;
  deprecated?: string;
  annotations: string[];
  /** Parent discriminated interface FQNs, if nested. */
  parentInterfaces: string[];
  /** Direct permitted subtype FQNs. */
  permits: string[];
  /** True if all permitted subtypes live in the same package (allows Java 17/21 `sealed interface`). */
  canSeal: boolean;
  /** Discriminator wire property name. */
  discriminatorProperty: string;
  /** Discriminator wire value → subtype FQN + codec expression. */
  mapping: { value: string; fqn: string; codecExpr: string }[];
  /** Common getter signatures declared on the base model. */
  getters: { getter: string; type: string; docs?: string }[];
}

export interface JavaClass {
  id: string;
  name: string;
  packageName: string;
  packagePath: string;
  fqn: string;
  docs?: string;
  deprecated?: string;
  annotations: string[];
  /** Generic type parameter names (`["T"]`). */
  typeParameters: string[];
  /** Non-discriminated base class FQN, if any. */
  extendsFqn?: string;
  /** Implemented discriminated base interface FQNs. */
  implementsFqns: string[];
  /** True if another non-discriminated class extends this one (cannot be `final`). */
  isSubclassed: boolean;
  /** Own + inherited fields (for discriminated bases, all properties; for class extends, own fields + superFields). */
  fields: JavaField[];
  /** Inherited fields from `extendsFqn` (passed to `super(...)`). */
  superFields: JavaField[];
  /** Value type for `...Record<T>` additional properties, if present. */
  additionalProperties?: { type: string; codecExpr: string; checks: string[] };
  /** Whether unknown JSON keys are forbidden on this class. */
  forbidExtra: boolean;
  /** Whether unknown JSON keys are retained in `extraProperties` when `extra: "allow"` is configured. */
  allowExtra: boolean;
  /** Fixed discriminator entries written automatically on encode. */
  fixedDiscriminators: { wireName: string; value: string }[];
  /** Whether validation checks exist on this class. */
  validation: boolean;
}

export interface JavaUnionVariant {
  /** Nested variant class/record name (`StringVariant`, `DogVariant`, etc.). */
  className: string;
  /** Factory method stem (`ofString`, `ofDog`). */
  factoryName: string;
  /** Wire tag value for `@discriminated` unions. */
  tag?: string;
  /** Java type of the variant payload. */
  type: string;
  /** `ModelCodec<type>` expression. */
  codecExpr: string;
  /** Expected JSON kind for untagged union disambiguation: `"object" | "array" | "string" | "number" | "boolean" | "null" | "any"`. */
  jsonKind: "object" | "array" | "string" | "number" | "boolean" | "null" | "any";
  isByteArray: boolean;
  /** True when the variant is a literal or enum (first matching wins on overlap). */
  isLiteralOrEnum: boolean;
  docs?: string;
}

export interface JavaUnion {
  id: string;
  name: string;
  packageName: string;
  packagePath: string;
  fqn: string;
  docs?: string;
  deprecated?: string;
  annotations: string[];
  /** `"discriminated-none" | "discriminated-object" | "untagged"`. */
  kind: "discriminated-none" | "discriminated-object" | "untagged";
  discriminatorProperty?: string;
  envelopeProperty?: string;
  variants: JavaUnionVariant[];
}

export interface JavaTuple {
  id: string;
  name: string;
  packageName: string;
  packagePath: string;
  fqn: string;
  docs?: string;
  deprecated?: string;
  annotations: string[];
  items: { name: string; getter: string; type: string; codecExpr: string; isByteArray: boolean; checks: string[] }[];
  validation: boolean;
}

export interface JavaPart {
  field: string;
  getter: string;
  setter: string;
  wire: string;
  kind: "file" | "text" | "json";
  multi: boolean;
  optional: boolean;
  /** Java type of one part element (`ApiFile`, `String`, model FQN, etc.). */
  elementType: string;
  /** Java field type (`List<elementType>` when `multi`, else `elementType`). */
  fieldType: string;
  /** Codec expression for json/text part elements. */
  codecExpr: string;
  contentType?: string;
  docs?: string;
}

export interface JavaForm {
  id: string;
  name: string;
  packageName: string;
  packagePath: string;
  fqn: string;
  docs?: string;
  parts: JavaPart[];
  tuple: boolean;
}

export type JavaBodyKind =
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

export interface JavaEvent {
  name: string;
  type: string;
  codecExpr: string;
  kind: "json" | "text";
  terminal: boolean;
}

export interface JavaPagingStep {
  getter: string;
  wireName: string;
}

export type JavaPagingField = { kind: "body"; steps: JavaPagingStep[] } | { kind: "header"; header: string };

export interface JavaPaging {
  items: JavaPagingStep[];
  nextLink?: JavaPagingField;
  prevLink?: JavaPagingField;
  firstLink?: JavaPagingField;
  lastLink?: JavaPagingField;
  token?: { response: JavaPagingField; paramName: string; paramType: string };
  offset?: { paramName: string; paramType: string };
  pageIndex?: { paramName: string; paramType: string };
  pageSize?: { paramName: string; paramType: string };
  itemType: string;
}

export interface JavaParam {
  name: string;
  wireName: string;
  location: "path" | "query" | "header" | "cookie";
  type: string;
  codecExpr: string;
  optional: boolean;
  array: boolean;
  explode: boolean;
  delimiter: string;
  itemType?: string;
  itemCodecExpr?: string;
  json?: boolean;
  checks: string[];
  docs?: string;
  deprecated?: string;
}

export interface JavaBody {
  name: string;
  /** Java type (for streams: element type; for multipart: form FQN; for file: ApiFile). */
  type: string;
  codecExpr: string;
  kind: JavaBodyKind;
  contentType: string;
  optional: boolean;
  mergePatch: boolean;
  docs?: string;
  form?: JavaForm;
  xml?: JavaXmlBody;
}

export interface JavaResponseHeader {
  name: string;
  wireName: string;
  type: string;
  codecExpr: string;
  optional: boolean;
}

export interface JavaResponse {
  statusCodes: StatusCodes;
  isError: boolean;
  body?: {
    type: string;
    codecExpr: string;
    kind: JavaBodyKind;
    contentType: string;
    form?: JavaForm;
    events?: JavaEvent[];
    xml?: JavaXmlBody;
  };
  headers: JavaResponseHeader[];
  description?: string;
}

export interface JavaPathPiece {
  kind: "literal" | "param";
  text: string;
  operator?: string;
  exploded?: "array" | "record";
  continued?: boolean;
  wire?: string;
  optional?: boolean;
}

export interface JavaOperation {
  id: string;
  /** Constant name in `Operations.java` (`PETS_READ`). */
  spec: string;
  /** Java method name (`read`). */
  name: string;
  verb: string;
  path: string;
  pieces: JavaPathPiece[];
  docs?: string;
  deprecated?: string;
  params: JavaParam[];
  body?: JavaBody;
  responses: JavaResponse[];
  defaultStatus: number;
  /** Java success payload type (`Void` for bodyless, single type, or `Object` when multiple distinct success body types). */
  successType: string;
  /** True when the operation returns `Reply<successType>` (multiple success statuses or response headers). */
  reply: boolean;
  /** Stream kind when the success response is a stream. */
  stream?: JavaBodyKind;
  /** True for `@meta("java", #{ webSocket: true })`. */
  webSocket?: boolean;
  paging?: JavaPaging;
  consumes?: (string | null)[];
  produces: string[];
  accept?: string;
  auth?: string[][];
}

export interface JavaGroup {
  id: string;
  /** Class name stem (`Pets`). */
  name: string;
  /** Method/field stem (`pets`). */
  attr: string;
  docs?: string;
  operations: JavaOperation[];
}

export interface JavaAuth {
  id: string;
  /** camelCase field/builder method name (`bearerAuth`). */
  attr: string;
  kind: AuthKind | "custom";
  location: "header" | "query" | "cookie";
  wireName: string;
  docs: string;
}

export interface JavaService {
  id: string;
  name: string;
  authTable: string;
  docs?: string;
  servers: ServerIR[];
  auth: JavaAuth[];
  groups: JavaGroup[];
}
