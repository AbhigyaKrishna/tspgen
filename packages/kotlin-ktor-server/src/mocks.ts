import { NoTarget, type Program } from "@typespec/compiler";
import type { FileSpec, OperationIR, ResponseIR } from "@abhigyakrishna/tspgen-core";
import {
  headerRef,
  kotlinString as str,
  organizeImports,
  paramDecode,
  codecImports,
  reportDiagnostic,
  serializerExpr,
  serializerImports,
  camel,
  type KotlinIR,
  type KtOperation,
  type KtPart,
  type KtResponse,
  type KtResultVariant,
  type KtService,
  type KtStream,
  type KtTypeUse,
} from "@abhigyakrishna/tspgen-kotlin";
import type { ServerOperation } from "./context.js";
import { ktorServerHelpers } from "./helpers.js";
import type { KtorServerOptions } from "./options.js";
import { NoSample, Samples, text } from "./samples.js";
import type { ServerUnit } from "./units.js";

interface Expr {
  code: string;
  imports: string[];
}

/** Builds `Mock<Service>` implementations answering sample values. */
export class MockBuilder {
  private readonly samples: Samples;
  private readonly operations: Map<string, OperationIR>;

  constructor(
    private readonly program: Program,
    private readonly ir: KotlinIR,
    preciseNumbers: boolean,
    private readonly supportPkg: string,
  ) {
    this.samples = new Samples(ir.api, preciseNumbers);
    this.operations = new Map(
      ir.api.services.flatMap((s) => s.groups.flatMap((g) => g.operations.map((op) => [op.id, op] as const))),
    );
  }

  /** `Mock<Service>.kt` of one unit. */
  service(
    unit: ServerUnit,
    pkg: string,
    dir: string,
    options: KtorServerOptions,
    typeImports: string[],
    annotations: (id: string) => string[],
  ): FileSpec {
    const imports: string[] = [
      ...typeImports,
      ...(pkg === this.supportPkg ? [] : ["serverJson", "decodeParam"].map((f) => `${this.supportPkg}.${f}`)),
    ];
    const methods = unit.operations.map((op) => {
      const body = this.body(op);
      imports.push(...body.imports);
      const fields = ktorServerHelpers.requestFields(op);
      const params =
        options["handler-shape"] === "request-object" && fields.length > 0
          ? [
              ...(options.features["call-access"] ? ["call: ApplicationCall"] : []),
              `request: ${unit.serviceName}.${ktorServerHelpers.requestName(op)}`,
            ].join(", ")
          : ktorServerHelpers.handlerParams(op, options);
      const result = op.result.type.text === "Unit" ? "" : `: ${op.result.type.text}`;
      return {
        name: op.name,
        params,
        result,
        body: body.code,
        annotations: annotations(op.id).filter((a) => a.startsWith("@Deprecated")),
      };
    });
    return {
      path: `${dir}/Mock${unit.serviceName}.kt`,
      template: "kotlin/file",
      data: {
        package: pkg,
        imports: organizeImports(
          [...imports, ...(options.features["call-access"] ? ["io.ktor.server.application.ApplicationCall"] : [])],
          pkg,
        ),
        body: "ktor-server/mock-service",
        unit,
        methods,
      },
    };
  }

  private body(op: ServerOperation): Expr {
    if (op.result.type.text === "Unit") return { code: "", imports: [] };
    try {
      if (op.sseEvents) throw new NoSample("features.sse-resume streams have no sample");
      const source = this.operations.get(op.id);
      const responses = op.responses.filter((r) => !r.isError);
      const sources = source?.responses.filter((r) => !r.isError) ?? [];
      let failure: Error | undefined;
      for (const [i, response] of responses.entries()) {
        try {
          return this.response(op, response, sources[i], i);
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          failure = error;
        }
      }
      throw failure ?? new NoSample("it has no success response");
    } catch (error) {
      if (!(error instanceof NoSample)) throw error;
      reportDiagnostic(this.program, {
        code: "mock-sample",
        format: { operation: op.id, reason: error.message },
        target: NoTarget,
      });
      return { code: `TODO(${str(`No sample value: ${error.message}`)})`, imports: [] };
    }
  }

  private response(op: KtOperation, response: KtResponse, source: ResponseIR | undefined, index: number): Expr {
    if (op.result.kind === "single") return this.value(op.result.type, response, source, op.result.stream);
    const variant: KtResultVariant = op.result.decl.variants[index];
    const status =
      variant.status === undefined
        ? [String(typeof variant.statusCodes === "object" ? variant.statusCodes.start : 200)]
        : [];
    const body = variant.body ? [this.value(variant.body, response, source, variant.stream)] : [];
    const headers = variant.headers.map((h): Expr => {
      const ref = source?.headers.find((x) => x.wireName === h.wireName);
      if (h.optional || !ref) return { code: "null", imports: [] };
      return {
        code: paramDecode(str(text(this.samples.json(headerRef(ref.type)))), h.type),
        imports: codecImports(h.type),
      };
    });
    const args = [...status.map((code) => ({ code, imports: [] })), ...body, ...headers];
    const name = `${op.result.decl.name}.${variant.name}`;
    return {
      code: args.length > 0 ? `${name}(${args.map((a) => a.code).join(", ")})` : name,
      imports: [...op.result.type.imports, ...args.flatMap((a: Expr) => a.imports)],
    };
  }

  private value(type: KtTypeUse, response: KtResponse, source: ResponseIR | undefined, stream?: KtStream): Expr {
    if (stream) {
      const item = this.streamItem(stream, response, source);
      return { code: `kotlinx.coroutines.flow.flowOf(${item.code})`, imports: item.imports };
    }
    if (type.file) return this.file(type);
    if (type.multipart) return this.multipart(type, source);
    if (type.text === "ByteArray") return { code: '"sample".encodeToByteArray()', imports: [] };
    if (!source?.body) throw new NoSample("its response has no body");
    return this.decode(type, this.samples.json(source.body.type));
  }

  private file(type: KtTypeUse): Expr {
    return {
      code: `${type.text.replace(/\?$/, "")}(filename = "sample.txt", contentType = "text/plain", bytes = "sample".encodeToByteArray())`,
      imports: type.imports,
    };
  }

  private decode(type: KtTypeUse, json: string): Expr {
    if (type.text === "String" && !type.serializer) return { code: str(text(json)), imports: [] };
    const serializer = type.xml ? undefined : serializerExpr(type);
    return {
      code: `serverJson.decodeFromString${serializer ? `(${serializer}, ` : `<${type.text}>(`}${str(json)})`,
      imports: [...type.imports, ...(serializer ? serializerImports(type) : [])],
    };
  }

  private streamItem(stream: KtStream, response: KtResponse, source: ResponseIR | undefined): Expr {
    if (stream.protocol === "bytes") return { code: '"sample".encodeToByteArray()', imports: [] };
    if (stream.protocol === "text") return { code: '"sample"', imports: [] };
    if (stream.protocol === "jsonl") {
      if (!source?.body?.jsonLines) throw new NoSample("its stream has no item type");
      return this.decode(stream.type, this.samples.json(source.body.jsonLines));
    }
    if (!stream.events) return { code: `${stream.type.text}(data = "sample")`, imports: stream.type.imports };
    const ref = source?.body?.type;
    const union = ref?.kind === "named" ? this.ir.api.types.find((t) => t.id === ref.id) : undefined;
    const events = union?.kind === "union" ? (union.events ?? []) : [];
    const index = Math.max(
      0,
      stream.events.events.findIndex((e) => !e.terminal),
    );
    const event = stream.events.events[index];
    const name = `${stream.events.name}.${event.name}`;
    if (!event.data) return { code: name, imports: [stream.events.fqn] };
    const payload = this.decode(event.data, this.samples.json(events[index].payload));
    return { code: `${name}(${payload.code})`, imports: [stream.events.fqn, ...payload.imports] };
  }

  private multipart(type: KtTypeUse, source: ResponseIR | undefined): Expr {
    const refs = source?.body?.multipart?.parts ?? [];
    const part = (p: KtPart, i: number): Expr => {
      if (p.kind === "file") return this.file(p.type);
      const json = this.samples.json(refs[i].type);
      return p.kind === "json"
        ? this.decode(p.type, json)
        : { code: paramDecode(str(text(json)), p.type), imports: codecImports(p.type) };
    };
    const fields = type.multipart!.parts.flatMap((p, i) => {
      if (p.optional) return [];
      const value = part(p, i);
      return [{ code: `${p.name} = ${p.multi ? `listOf(${value.code})` : value.code}`, imports: value.imports }];
    });
    return {
      code: `${type.text}(${fields.map((f) => f.code).join(", ")})`,
      imports: [...type.imports, ...fields.flatMap((f) => f.imports)],
    };
  }
}

/** `<Service>MockServer.kt`: a runnable entry point serving the mocks. */
export function mockServerFile(
  service: KtService,
  units: ServerUnit[],
  pkg: string,
  dir: string,
  providers: string[],
  extraImports: string[],
): FileSpec {
  return {
    path: `${dir}/${service.name}MockServer.kt`,
    template: "kotlin/file",
    data: {
      package: pkg,
      imports: organizeImports(
        [
          "io.ktor.server.cio.CIO",
          "io.ktor.server.engine.embeddedServer",
          ...units.filter((u) => u.package && u.package !== pkg).map((u) => `${u.package}.Mock${u.serviceName}`),
          ...(providers.length > 0
            ? [
                "io.ktor.server.application.install",
                "io.ktor.server.auth.Authentication",
                "io.ktor.server.auth.UserIdPrincipal",
                ...extraImports,
              ]
            : []),
        ],
        pkg,
      ),
      body: "ktor-server/mock-server",
      service,
      moduleFn: `${camel(service.name)}Module`,
      mocks: units.map((u) => `Mock${u.serviceName}()`),
      providers,
    },
  };
}
