import type { ExtensionRegistry } from "@abhigyakrishna/tspgen-core";
import { ktorServerHelpers, needsDslRoute, rawBytesType, receivesJson, receivesXml } from "./helpers.js";
import type { KtorServerOptions } from "./options.js";
import type { ServerUnit } from "./units.js";

/** Registry kind plugins use to add routing styles: `ctx.registry.register(ROUTING_STYLE_KIND, name, style)`. */
export const ROUTING_STYLE_KIND = "ktor-server.routing-style";

export interface RoutingStyle {
  /** Logical template name rendering one unit's routes file. */
  template: string;
  /** Imports for the routes file (type imports are added automatically). */
  imports(unit: ServerUnit, options: KtorServerOptions): string[];
  /** Fully-qualified Ktor plugins the generated module installs, e.g. Resources. */
  plugins?: string[];
}

function routeImports(unit: ServerUnit): string[] {
  const ops = unit.operations;
  return [
    "io.ktor.http.HttpStatusCode",
    "io.ktor.server.response.respond",
    "io.ktor.server.routing.Route",
    ...(ops.some((o) => o.body && !o.upload && !receivesJson(o) && !receivesXml(o) && !o.body.optional)
      ? ["io.ktor.server.request.receive"]
      : []),
    ...(ops.some((o) => o.body && !o.upload && !receivesJson(o) && !receivesXml(o) && o.body.optional)
      ? ["io.ktor.server.request.receiveNullable"]
      : []),
    ...ops.flatMap((o) => o.upload?.routeImports ?? []),
    ...(ops.some(respondsBytes) ? ["io.ktor.http.ContentType", "io.ktor.server.response.respondBytes"] : []),
    ...(ops.some((o) => o.result.kind === "sealed" && o.result.decl.variants.some((v) => v.headers.length > 0))
      ? ["io.ktor.server.response.header"]
      : []),
  ];
}

/** Some success body is written as bytes of its declared content type. */
function respondsBytes(op: ServerUnit["operations"][number]): boolean {
  const bodies =
    op.result.kind === "single"
      ? op.result.stream
        ? []
        : [op.result]
      : op.result.decl.variants.flatMap((v) =>
          v.body && !v.stream ? [{ type: v.body, contentType: v.contentType }] : [],
        );
  return bodies.some((b) => rawBytesType(b.type, b.contentType) !== undefined);
}

function verbs(unit: ServerUnit, pkg: string): string[] {
  return [
    ...new Set(
      unit.operations.flatMap((operation) =>
        operation.dispatch
          ? ["io.ktor.server.routing.route", "io.ktor.http.HttpMethod"]
          : operation.webSocket
            ? "io.ktor.server.websocket.webSocket"
            : `${needsDslRoute(operation) ? "io.ktor.server.routing" : pkg}.${operation.verb}`,
      ),
    ),
  ];
}

export const builtinStyles: Record<string, RoutingStyle> = {
  dsl: {
    template: "ktor-server/routes/dsl",
    imports: (unit) => [...routeImports(unit), ...verbs(unit, "io.ktor.server.routing")],
  },
  resources: {
    template: "ktor-server/routes/resources",
    plugins: ["io.ktor.server.resources.Resources"],
    imports: (unit) => {
      const resourceOps = unit.operations.filter((op) => !needsDslRoute(op));
      return [
        ...routeImports(unit),
        ...verbs(unit, "io.ktor.server.resources"),
        ...(resourceOps.length > 0 ? ["io.ktor.resources.Resource", "kotlinx.serialization.Serializable"] : []),
        ...(resourceOps.some((op) => ktorServerHelpers.resourceParams(op).some((p) => p.serialName))
          ? ["kotlinx.serialization.SerialName"]
          : []),
      ];
    },
  },
};

export function resolveStyle(name: string, registry: ExtensionRegistry): RoutingStyle {
  const style = registry.get<RoutingStyle>(ROUTING_STYLE_KIND, name) ?? builtinStyles[name];
  if (!style) {
    const available = [...Object.keys(builtinStyles), ...registry.names(ROUTING_STYLE_KIND)];
    throw new Error(`unknown routing style '${name}' (available: ${available.join(", ")})`);
  }
  return style;
}
