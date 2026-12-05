import { NoTarget, type Program, type Type } from "@typespec/compiler";
import { metaStrings, reportDiagnostic } from "@abhigyakrishna/tspgen-core";
import { kotlinString, type KotlinIR } from "@abhigyakrishna/tspgen-kotlin";
import type { ServerOperation } from "./context.js";
import type { KtorServerOptions } from "./options.js";
import { builtinStyles, type RoutingStyle } from "./styles.js";
import type { ServerUnit } from "./units.js";

const TARGET_NAME = "@abhigyakrishna/tspgen-kotlin-ktor-server";

/** The `@meta("kotlin:ktor-server", …)` keys this target reads, for plugins that write or read them. */
export interface KtorServerMeta {
  /** Generate a native WebSocket route and pass its scoped session to the service. */
  webSocket?: boolean;
  annotations?: string[];
  /** Auth provider names: renders `authenticate(...)` as the outermost wrapper. */
  authenticate?: string[];
  /** Wrapper calls around the route, outermost first (dsl routing only). */
  wrap?: string[];
  /** Extra imports for the routes file. */
  imports?: string[];
  /** Route-set function the operation is mounted in (dsl routing only). */
  routeSet?: string;
  /** Service parameters supplied by a route-handler expression; `replaces` drops those request parameters. */
  context?: { name: string; type: string; expr: string; replaces?: string[] }[];
}

export interface AuthCombination {
  name: string;
  alternatives: string[][];
}

export interface ServerOpExtras {
  combination?: AuthCombination;
  annotations: string[];
  /**
   * Provider names of the route's `authenticate(...)` wrapper, empty without one: the `authenticate` meta key,
   * else the scheme ids of the wrapper generated from `@useAuth`. A routing style or routes template rendering
   * `authenticate(<names as strings>)` from this keeps protecting routes, but only `auth` (or `authProviders`,
   * `authStrategy` and `authOptional`) says everything the wrapper needs.
   */
  authenticate: string[];
  /** Kotlin expressions naming those providers: string literals, or the `auth-providers` expressions. */
  authProviders: string[];
  /** `AuthenticationStrategy` member the wrapper passes as `strategy` (import `io.ktor.server.auth.AuthenticationStrategy`). */
  authStrategy?: "Required";
  /** The wrapper passes `optional = true`. */
  authOptional?: boolean;
  /** The route's `authenticate(...)` wrapper call (at most one), rendered from the fields above. */
  auth: string[];
  /** Full wrapper chain, outermost first: `auth`, then `wrap`. */
  wrap: string[];
  /** Extra imports for the routes file (`imports` key). */
  imports: string[];
  routeSet?: string;
}

/** A route's `authenticate(...)` wrapper: provider names and expressions (parallel), and its arguments. */
interface AuthWrapper {
  names: string[];
  providers: string[];
  strategy?: "Required";
  optional?: boolean;
  combination?: AuthCombination;
}

function renderAuth(wrapper: AuthWrapper): string {
  const args = [
    ...wrapper.providers,
    ...(wrapper.strategy ? [`strategy = AuthenticationStrategy.${wrapper.strategy}`] : []),
    ...(wrapper.optional ? ["optional = true"] : []),
  ];
  return `authenticate(${args.join(", ")})`;
}

export function serverExtras(
  program: Program,
  units: ServerUnit[],
  options: KtorServerOptions,
): Record<string, ServerOpExtras> {
  const extras: Record<string, ServerOpExtras> = {};
  for (const unit of units) {
    for (const op of unit.operations) {
      const meta = op.meta["kotlin:ktor-server"] ?? {};
      const names = metaStrings(program, meta, "authenticate", op.id);
      const [routeSet] = metaStrings(program, meta, "routeSet", op.id);
      const wrapper: AuthWrapper | undefined =
        names.length > 0 ? { names, providers: names.map((n) => kotlinString(n)) } : generatedAuth(op, options);
      const auth = wrapper ? [renderAuth(wrapper)] : [];
      extras[op.id] = {
        annotations: metaStrings(program, meta, "annotations", op.id),
        authenticate: wrapper?.names ?? [],
        authProviders: wrapper?.providers ?? [],
        ...(wrapper?.strategy ? { authStrategy: wrapper.strategy } : {}),
        ...(wrapper?.optional ? { authOptional: true } : {}),
        ...(wrapper?.combination ? { combination: wrapper.combination } : {}),
        auth,
        // A wrapper declared both on the namespace and on the operation renders once.
        wrap: [...new Set([...auth, ...metaStrings(program, meta, "wrap", op.id)])],
        imports: metaStrings(program, meta, "imports", op.id),
        ...(routeSet ? { routeSet } : {}),
      };
    }
  }
  return extras;
}

/** Native wrappers handle simple requirements; compound alternatives use isolated provider evaluation. */
function generatedAuth(op: ServerOperation, options: KtorServerOptions): AuthWrapper | undefined {
  if (!options.features.auth || !op.auth) return undefined;
  const alternatives = op.auth.options.map((option) => [...new Set(option)]);
  const required = alternatives.filter((option) => option.length > 0);
  if (required.length === 0) return undefined;
  const of = (ids: string[]) => ({
    names: ids,
    providers: ids.map((id) => options["auth-providers"]?.[id] ?? kotlinString(id)),
  });
  if (alternatives.length > 1 && required.some((alternative) => alternative.length > 1)) {
    const name = `tspgen:${op.id}`;
    return {
      names: [name],
      providers: [kotlinString(name)],
      ...(required.length < alternatives.length ? { optional: true } : {}),
      combination: {
        name,
        alternatives: alternatives.map((alternative) =>
          alternative.map((id) => options["auth-providers"]?.[id] ?? kotlinString(id)),
        ),
      },
    };
  }
  if (required.length < alternatives.length) return { ...of([...new Set(required.flat())]), optional: true };
  if (required.length === 1 && required[0].length > 1) return { ...of(required[0]), strategy: "Required" };
  return of(required.flat());
}

/**
 * Templates rendering `authenticate(...)` wrappers per built-in style. A routing style from a plugin, or one of these
 * templates overridden, may render only `ServerOpExtras.authenticate` (provider names, as before generated auth),
 * which drops a wrapper's `strategy`/`optional` and `auth-providers` expressions: warn for routes needing them.
 */
const WRAPPER_TEMPLATES: Record<string, string[]> = {
  dsl: ["ktor-server/routes/dsl", "ktor-server/routes/dsl-nodes"],
  resources: ["ktor-server/routes/resources"],
};

export function checkAuthRendering(
  program: Program,
  options: KtorServerOptions,
  style: RoutingStyle,
  units: ServerUnit[],
  extras: Record<string, ServerOpExtras>,
  overridden: (template: string) => boolean,
): void {
  const name = options["routing-style"];
  const where =
    builtinStyles[name] !== style
      ? `routing style '${name}'`
      : WRAPPER_TEMPLATES[name]?.filter(overridden).map((t) => `overridden template '${t}'`)[0];
  if (!where) return;
  for (const op of units.flatMap((u) => u.operations)) {
    const e = extras[op.id];
    const mapped = e.authProviders.some((p, i) => p !== kotlinString(e.authenticate[i]));
    if (!e.authStrategy && !e.authOptional && !mapped) continue;
    reportDiagnostic(program, {
      code: "auth-wrapper-not-rendered",
      format: { operation: op.id, wrapper: e.auth[0], where },
      target: operationTarget(program, op.id),
    });
  }
}

/** The TypeSpec operation an operation id names, for diagnostics; `NoTarget` when it does not resolve. */
function operationTarget(program: Program, id: string): Type | typeof NoTarget {
  const [type] = program.resolveTypeReference(id);
  return type?.kind === "Operation" ? type : NoTarget;
}

/**
 * `auth-providers` expressions must not be blank (an error: `authenticate(, …)` would not compile); a key naming
 * no auth scheme of any service is likely a typo or a scheme renamed by deduplication (`ApiKeyAuth_`): warn.
 */
export function checkAuthProviders(program: Program, ir: KotlinIR, options: KtorServerOptions): boolean {
  const providers = options["auth-providers"] ?? {};
  const blank = Object.keys(providers).filter((key) => providers[key].trim() === "");
  if (blank.length > 0) {
    reportDiagnostic(program, {
      code: "invalid-target-options",
      format: {
        name: TARGET_NAME,
        errors: blank.map((key) => `auth-providers.${key} must be a Kotlin expression, not blank`).join("; "),
      },
      target: NoTarget,
    });
    return false;
  }
  const ids = [...new Set(ir.services.flatMap((s) => s.auth.filter((a) => a.type !== "noAuth").map((a) => a.id)))];
  for (const key of Object.keys(providers)) {
    if (ids.includes(key)) continue;
    reportDiagnostic(program, {
      code: "unknown-auth-provider",
      format: { key, ids: ids.length > 0 ? ids.join(", ") : "none" },
      target: NoTarget,
    });
  }
  return true;
}

/** `wrap`, `routeSet` and `nest-routes` are dsl-only; other styles must not silently drop guards. */
export function checkDslOnly(
  options: KtorServerOptions,
  units: ServerUnit[],
  extras: Record<string, ServerOpExtras>,
): void {
  if (options["routing-style"] === "dsl") return;
  const used =
    options.features["nest-routes"] ||
    units.some((u) =>
      u.operations.some((op) => {
        const e = extras[op.id];
        return e.routeSet !== undefined || e.wrap.length > e.auth.length;
      }),
    );
  if (used) {
    throw new Error(
      `'wrap', 'routeSet' and 'nest-routes' need routing-style "dsl" (got "${options["routing-style"]}")`,
    );
  }
}
