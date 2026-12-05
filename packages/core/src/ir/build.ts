import type { Model, Program } from "@typespec/compiler";
import { buildServices } from "./services.js";
import type { SseLibraries } from "./sse.js";
import { TypeCollector } from "./type-collector.js";
import type { ApiIR } from "./types.js";
import { resolveServices, type ResolvedService, type VersioningApi } from "./versioning.js";
import type { XmlLibrary } from "./xml.js";

export interface BuildOptions {
  /** Preserve the standard date/time and duration wire encodings. */
  wireEncodings?: boolean;
  /**
   * Preserve `@encode(string)` on every numeric and boolean scalar (as `wireEncoding`) without the other wire
   * encodings; implied by `wireEncodings`.
   */
  stringEncodings?: boolean;
  /** Preserve tuple values as named, fixed-position models for languages supporting them. */
  tuples?: boolean;
  /** Preserve HTTP File responses for transports supporting file downloads. */
  fileResponses?: boolean;
  multipartResponses?: boolean;
  /** Preserve declared JSON-lines request and response streams. */
  jsonLines?: boolean;
  /** Preserve streams alongside response metadata and alternate success variants. */
  streamingResponses?: boolean;
  /** Expose custom declared HTTP streams as raw byte or text chunks. */
  rawStreams?: boolean;
  /** Preserve the text of numeric literals JavaScript numbers cannot represent exactly. */
  exactLiterals?: boolean;
  /** Rename same-named interfaces of different namespaces, for languages without a scheme of their own. */
  uniqueGroups?: boolean;
  /** Describe the XML form of models and properties in specs with XML bodies (`ModelIR.xml`, `PropertyIR.xml`). */
  xml?: boolean;
  /** `@typespec/xml` (`loadXmlLibrary`): attributes, unwrapping and namespaces; names are resolved without it. */
  xmlLibrary?: XmlLibrary;
  /** Generate context-specific HTTP payload models using lifecycle visibility and PATCH optionality. */
  payloadVisibility?: boolean;
  /**
   * Collect expressible template models once as generic models (default true); a function decides per template
   * declaration (false: one model per instance).
   */
  generics?: boolean | ((declaration: Model) => boolean);
  /**
   * `@typespec/versioning` (see `loadVersioning`). Without it, versioned services are built unmutated
   * (every type, property and operation of every version).
   */
  versioning?: VersioningApi;
  /** Version (enum member name or value) of the versioned services to build; the latest when unset. */
  version?: string;
  /**
   * Services already resolved with `resolveServices` (which reports whether resolution failed); `versioning`
   * and `version` are then unused. Otherwise services are resolved here and a service without the version
   * is skipped.
   */
  services?: ResolvedService[];
  /**
   * The SSE libraries (`loadSseLibraries`) for typed event streams; without them every `text/event-stream`
   * response is untyped.
   */
  sse?: SseLibraries;
}

export function buildApiIR(program: Program, options: BuildOptions = {}): ApiIR {
  const collector = new TypeCollector(program, {
    generics: options.generics ?? true,
    sse: options.sse,
    tuples: options.tuples,
    fileResponses: options.fileResponses,
    jsonLines: options.jsonLines,
    exactLiterals: options.exactLiterals,
    payloadVisibility: options.payloadVisibility,
    wireEncodings: options.wireEncodings,
    stringEncodings: options.stringEncodings,
    multipartResponses: options.multipartResponses,
    streamingResponses: options.streamingResponses,
    rawStreams: options.rawStreams,
    uniqueGroups: options.uniqueGroups,
    xml: options.xml,
    xmlLibrary: options.xmlLibrary,
  });
  const resolved = options.services ?? resolveServices(program, options.versioning, options.version).services;
  const services = buildServices(program, collector, resolved, options.sse);
  return { services, types: collector.getTypes(), customScalars: collector.getCustomScalars() };
}
