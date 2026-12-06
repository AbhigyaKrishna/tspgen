import { NoTarget, type Program } from "@typespec/compiler";
import {
  apiVersionOptionSchema,
  compareRoutes,
  defineFeatures,
  groupRouteSets,
  routeVariants as expandRouteVariants,
  sortRoutes,
  type FileSpec,
  type RoutePiece,
} from "@tspgen/core";
import { reportDiagnostic } from "./lib.js";
import { moduleDir, relativeModelsPath, rustString, validModule, versionedModule } from "./naming.js";
import { swaggerOptionSchemas } from "./swagger.js";
import { qualifySelf, type RustGroup, type RustIR, type RustOperation, type RustParam } from "./transform/index.js";

/** JSON-schema property of a Rust target's `module` option. */
export function moduleOptionSchema(fallback: string): object {
  return {
    type: "string",
    default: fallback,
    description: "Rust module path of the generated target (e.g. client or pets::axum_server).",
  };
}

/** JSON-schema property of a Rust target's optional `models-path` override. */
export const modelsPathOptionSchema = {
  type: "string",
  nullable: true,
  description:
    "Explicit Rust path to the generated models module/crate (e.g. my_models_crate); derived via relative super:: path by default.",
} as const;

/** Shared server target features (`mocks`, `swagger-ui`, `opentelemetry`). */
export const rustServerFeatures = defineFeatures({
  mocks: {
    default: false,
    description: "Generate Mock<Group>Service implementations answering with sample values and MockAuthenticator.",
  },
  "swagger-ui": {
    default: false,
    description: "Serve a Swagger UI page and the OpenAPI document (options openapi-path, docs-route, openapi-route).",
  },
  opentelemetry: {
    default: false,
    description:
      "Record an OpenTelemetry server span per request using the global OpenTelemetry tracer (requires the opentelemetry crate).",
  },
});

/** Shared server target options schema properties. */
export function serverOptionsSchema(defaultSuffix: string) {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      module: moduleOptionSchema(defaultSuffix),
      "models-path": modelsPathOptionSchema,
      "max-body-size": {
        type: "integer",
        minimum: 0,
        default: 1048576,
        description: "Maximum buffered request body size in bytes (0 for unlimited; bodies exceeding it answer 413).",
      },
      "api-version": apiVersionOptionSchema,
      ...swaggerOptionSchemas,
    },
  } as const;
}

/** Resolves a Rust target's module path, output dir, and Rust path to the models module. */
export function targetModule(
  ir: RustIR,
  value: unknown,
  modelsPathOverride: unknown,
  defaultSuffix: string,
): { name: string; dir: string; modelsPath: string } {
  const baseModels = ir.allVersions ? ir.moduleName.replace(/::[^:]+$/, "") : ir.moduleName;
  const stem = baseModels.endsWith("::models")
    ? baseModels.slice(0, -"::models".length)
    : baseModels === "models"
      ? ""
      : baseModels;
  const fallback = stem ? `${stem}::${defaultSuffix}` : defaultSuffix;
  const raw = typeof value === "string" && value.trim() ? value.trim() : fallback;
  const name = versionedModule(raw, ir.allVersions);
  if (!validModule(name)) throw new Error(`'${name}' is not a valid Rust module path`);
  if (name === ir.moduleName) {
    throw new Error(`module '${name}' conflicts with the models module`);
  }
  const modelsPath =
    typeof modelsPathOverride === "string" && modelsPathOverride.trim()
      ? modelsPathOverride.trim()
      : relativeModelsPath(name, ir.moduleName);
  return { name, dir: moduleDir(name), modelsPath };
}

/** Parameter list for a Rust service trait method (after `&self, ctx: &RequestContext`). */
export function serviceMethodParams(
  op: RustOperation,
  modelsPath: string,
  wsSocketType?: string,
): { type: string; name: string }[] {
  const out: { type: string; name: string }[] = [{ type: `&${modelsPath}::runtime::RequestContext`, name: "ctx" }];
  if (op.webSocket && wsSocketType) {
    out.push({ type: wsSocketType, name: "socket" });
  }
  for (const p of op.params) {
    out.push({ type: qualifySelf(p.type, modelsPath), name: p.name });
  }
  if (op.body) {
    const b = op.body;
    let bodyType = qualifySelf(b.type, modelsPath);
    if (b.kind === "jsonl" || b.kind === "raw-bytes" || b.kind === "raw-text") {
      bodyType = `ApiStream<${qualifySelf(b.innerType, modelsPath)}>`;
    }
    out.push({ type: bodyType, name: b.name });
  }
  return out;
}

/** Return type of a Rust async service trait method (`Result<..., ApiError>`). */
export function serviceMethodReturn(op: RustOperation, modelsPath: string): string {
  const err = `${modelsPath}::runtime::ApiError`;
  if (op.webSocket) return `::std::result::Result<(), ${err}>`;
  const okInner = qualifySelf(op.successType, modelsPath);
  if (op.reply) return `::std::result::Result<${modelsPath}::runtime::Reply<${okInner}>, ${err}>`;
  if (op.stream) return `::std::result::Result<ApiStream<${okInner}>, ${err}>`;
  return `::std::result::Result<${okInner}, ${err}>`;
}

/** Generates `services.rs` declaring all `<Group>Service` async traits. */
export function serviceFiles(
  ir: RustIR,
  mod: { name: string; dir: string; modelsPath: string },
  wsSocketType?: string,
): FileSpec[] {
  return [
    {
      path: `${mod.dir}/services.rs`,
      template: "rust/server/services",
      data: {
        ir,
        modelsPath: mod.modelsPath,
        groups: groupsOf(ir),
        wsSocketType,
      },
    },
  ];
}

/** All operation groups across every service. */
export function groupsOf(ir: RustIR): RustGroup[] {
  return ir.services.flatMap((s) => s.groups);
}

/** Parameters read from the request by location. */
export function paramsAt(op: RustOperation, location: RustParam["location"]): RustParam[] {
  return op.params.filter((p) => p.location === location);
}

export { compareRoutes, type RoutePiece };

/**
 * Expands an operation's RFC 6570 path pieces into concrete server routes (one per optional-parameter combination).
 * Throws for `#fragment` expressions.
 */
export function routeVariants(op: RustOperation): RoutePiece[][] {
  return expandRouteVariants(op.pieces);
}

export interface ServerRoute {
  group: RustGroup;
  op: RustOperation;
  serviceId: string;
  route: RoutePiece[];
  variant: number;
}

export type RouteSet = ServerRoute[];

/** Returns every routable server route sorted most-specific first; skips unsupported routes with warning diagnostics. */
export function orderedRoutes(
  ir: RustIR,
  program: Program,
  target: string,
  skip: (op: RustOperation) => string | undefined = () => undefined,
): ServerRoute[] {
  const all: ServerRoute[] = [];
  for (const service of ir.services) {
    for (const group of service.groups) {
      for (const op of group.operations) {
        let variants: RoutePiece[][];
        try {
          variants = routeVariants(op);
        } catch (error) {
          reportDiagnostic(program, {
            code: "unsupported-server-route",
            format: { target, id: op.id, reason: (error as Error).message },
            target: NoTarget,
          });
          continue;
        }
        const reason = skip(op);
        if (reason !== undefined) {
          reportDiagnostic(program, {
            code: "unsupported-server-route",
            format: { target, id: op.id, reason },
            target: NoTarget,
          });
          continue;
        }
        variants.forEach((route, variant) => all.push({ group, op, serviceId: service.id, route, variant }));
      }
    }
  }
  return sortRoutes(all);
}

/** Groups routes sharing verb + path shape (`@sharedRoute`) so servers dispatch them by Content-Type / Accept. */
export function routeSets(routes: ServerRoute[], program: Program, target: string): RouteSet[] {
  return groupRouteSets(routes, (entry, clash) => {
    reportDiagnostic(program, {
      code: "unsupported-server-route",
      format: {
        target,
        id: entry.op.id,
        reason: `it shares its method and path with '${clash.op.id}' and no Accept or Content-Type tells them apart`,
      },
      target: NoTarget,
    });
  });
}

/** Formats a `RoutePiece[]` as a Rust slice expression of `RouteSegment` values for the zero-dep route matcher. */
export function routeSegmentsExpr(route: RoutePiece[], modelsPath: string): { expr: string; displayPath: string } {
  const items: string[] = [];
  let displayPath = "";
  for (const piece of route) {
    if (piece.kind === "literal") {
      items.push(`${modelsPath}::runtime::RouteSegment::Literal(${rustString(piece.text)})`);
      displayPath += piece.text;
    } else {
      items.push(
        `${modelsPath}::runtime::RouteSegment::Param { name: ${rustString(piece.text)}, catch_all: ${piece.catchAll ? "true" : "false"} }`,
      );
      displayPath += `{${piece.wire}}`;
    }
  }
  return { expr: `&[${items.join(", ")}]`, displayPath };
}

/** Rust `&[Option<&str>]` expression for negotiated consumes/produces arrays. */
export function rustNullableStrSlice(values: (string | null)[]): string {
  return `&[${values.map((v) => (v === null ? "::std::option::Option::None" : `::std::option::Option::Some(${rustString(v)})`)).join(", ")}]`;
}

/** Rust `&[&str]` expression for produces arrays. */
export function rustStrSlice(values: string[]): string {
  return `&[${values.map((v) => rustString(v)).join(", ")}]`;
}

/** API version constant name for a service, when versioned. */
export function apiVersionOf(ir: RustIR, serviceId: string): string | undefined {
  return ir.apiVersions.find((v) => v.serviceId === serviceId)?.name;
}
