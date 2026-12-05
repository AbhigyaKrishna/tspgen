import type { FileSpec, OperationIR, ResponseIR, TypeRef } from "@abhigyakrishna/tspgen-core";
import {
  propertyKey,
  type TsHeader,
  type TsImport,
  type TsIR,
  type TsOperation,
  type TsPart,
  type TsResultVariant,
  type TsTypeUse,
  type TsService,
} from "@abhigyakrishna/tspgen-typescript";
import { names } from "./names.js";
import type { PlannedService, SchemaDialect } from "./plan.js";
import { Sampler } from "./samples.js";

const MOCKS = "server/mocks";
const MAIN = "server/main";

type Planned = PlannedService & { service: TsService };
type MakeFile = (path: string, ir: TsIR, imports: TsImport[], body: string, data?: Record<string, unknown>) => FileSpec;

/** `mocks`: handlers returning sample values, and a server using them. */
export function mockFiles(
  ir: TsIR,
  dialect: SchemaDialect | undefined,
  planned: readonly Planned[],
  file: MakeFile,
  docs = false,
): FileSpec[] {
  const operations = new Map<string, OperationIR>(
    ir.api.services.flatMap((s) =>
      s.groups.flatMap((g) => g.operations.map((op): [string, OperationIR] => [`${s.id} ${op.id}`, op])),
    ),
  );
  const sampler = new Sampler(ir.api);
  const imports: TsImport[] = [];
  const handlersFrom = (p: Planned): TsImport => ({
    name: names.serviceHandlers(p.service),
    from: names.serviceFile(p.service),
    typeOnly: true,
  });

  /** A sample of a body or header as a handler returns it; undefined when the type has none. */
  const valueOf = (type: TsTypeUse, ref: TypeRef): string | undefined => {
    const found = sampler.sample(ref);
    if (!found) return undefined;
    const json = JSON.stringify(found.value, null, 2);
    if (type.codec && dialect) {
      imports.push(dialect.base, ...dialect.imports(type));
      return dialect.decode(dialect.schema(type), json);
    }
    return `${json} as unknown as ${use(type)}`;
  };
  const use = (type: TsTypeUse): string => {
    imports.push(...type.imports);
    return type.text;
  };
  const headerOf = (h: TsHeader, ref: TypeRef): string | undefined => {
    if (h.type.date) return 'new Date("2024-01-01T00:00:00Z")';
    if (h.type.big === "bigint") return "1n";
    const found = sampler.sample(ref);
    return found && `${JSON.stringify(found.value)} as ${use(h.type)}`;
  };
  const partOf = (part: TsPart, ref: TypeRef): string | undefined => {
    const value = part.kind === "file" ? 'new Blob(["sample"])' : valueOf(part.type, ref);
    return value && part.multi ? `[${value}]` : value;
  };
  const bodyOf = (
    r: Pick<TsResultVariant, "stream" | "read" | "parts" | "contentType">,
    type: TsTypeUse,
    response: ResponseIR,
  ): string | undefined => {
    if (r.stream) return "(async function* () {})()";
    if (r.read === "bytes") return "new Uint8Array([115, 97, 109, 112, 108, 101])";
    if (r.read === "file")
      return `new Blob(["sample"], { type: ${JSON.stringify(r.contentType ?? "application/octet-stream")} })`;
    if (r.read === "text" && type.date) return 'new Date("2024-01-01T00:00:00Z")';
    if (r.read === "multipart") {
      const refs = response.body!.multipart!.parts;
      const members = (r.parts ?? []).flatMap((part, i) => {
        const value = partOf(part, refs[i].type);
        return value === undefined ? [] : [`${propertyKey(part.key)}: ${value}`];
      });
      return `{ ${members.join(", ")} } as unknown as ${use(type)}`;
    }
    return valueOf(type, response.body!.type);
  };
  const result = (op: TsOperation, declared: OperationIR): string => {
    const r = op.result;
    const success = declared.responses.find((x) => !x.isError)!;
    const none = `throw new Error("No sample value of ${op.id}");`;
    if (r.kind === "single") {
      if (r.type.text === "void" && !r.stream) return "";
      const value = bodyOf(r, r.type, success);
      return value === undefined ? none : `return ${value};`;
    }
    const variant = r.decl.variants[0];
    const response = success;
    const status = variant.status ?? (typeof variant.statusCodes === "object" ? variant.statusCodes.start : 200);
    const members = [`status: ${status}`];
    if (variant.body) {
      const body = bodyOf(variant, variant.body, response);
      if (body === undefined) return none;
      members.push(`body: ${body}`);
    }
    const headers = variant.headers.flatMap((h, i) => {
      const value = headerOf(h, response.headers[i].type);
      return value === undefined ? [] : [`${propertyKey(h.name)}: ${value}`];
    });
    if (variant.headers.length > 0) members.push(`headers: { ${headers.join(", ")} }`);
    return `return { ${members.join(", ")} };`;
  };

  const services = planned.map((p) => ({
    name: mockName(p.service),
    type: names.serviceHandlers(p.service),
    title: p.service.name,
    groups: p.groups.map((eg) => ({
      property: names.groupProperty(eg.group),
      operations: eg.operations.map((op) => {
        if (p.socketOps.has(op))
          return {
            name: op.name,
            params: op.params.length > 0 ? "_params, socket" : "socket",
            body: "socket.close();",
          };
        return { name: op.name, params: "", body: result(op, operations.get(`${p.service.id} ${op.id}`)!) };
      }),
    })),
  }));
  const routed = planned.filter((p) => p.routed);
  const main = planned.map((p) => ({
    mocks: mockName(p.service),
    ...(p.routed ? { router: names.router(p.service) } : {}),
    ...(p.sockets ? { attach: names.attach(p.service) } : {}),
    auth:
      p.authIds.length > 0
        ? `{ auth: { ${p.authIds.map((id) => `${propertyKey(id)}: () => true`).join(", ")} } }`
        : undefined,
  }));
  return [
    file(MOCKS, ir, [...planned.map(handlersFrom), ...imports], "ts-express/mocks", { services }),
    file(
      MAIN,
      ir,
      [
        { name: "default as express", from: "express", typeOnly: false, external: true },
        ...(docs ? [{ name: "createDocsRouter", from: "server/docs", typeOnly: false }] : []),
        ...planned.map((p): TsImport => ({ name: mockName(p.service), from: MOCKS, typeOnly: false })),
        ...routed.map((p): TsImport => ({
          name: names.router(p.service),
          from: names.serviceFile(p.service),
          typeOnly: false,
        })),
        ...planned
          .filter((p) => p.sockets)
          .map((p): TsImport => ({
            name: names.attach(p.service),
            from: names.serviceFile(p.service),
            typeOnly: false,
          })),
      ],
      "ts-express/main",
      { services: main, docs },
    ),
  ];
}

function mockName(s: TsService): string {
  return `mock${names.serviceHandlers(s)}`;
}
