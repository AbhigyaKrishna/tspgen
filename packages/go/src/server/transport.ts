import type { GoServerRoute } from "./routes.js";

/**
 * What a Go server target (net/http, Gin, …) supplies to the shared server kit: router and handler shape, route syntax,
 * path parameter access and its templates. Binding, validation, auth and the service contracts are shared.
 */
export interface GoServerTransport {
  /** Display name in diagnostics ("HTTP", "Gin"). */
  name: string;
  minimumVersion: string;
  /** Modules the generated server depends on; the server module must differ from them. */
  dependencies: string[];
  routerType: string;
  /** Type of the call-access argument (`features.call-access`) and the expression passing it. */
  callType: string;
  call: string;
  /** Template rendering one route registration around the shared handler body. */
  handlerTemplate: string;
  /** Template rendering NewHandler and the router's runtime helpers. */
  runtimeTemplate: string;
  moduleTemplate: string;
  /** Imports of the router's runtime (beyond the shared kit's). */
  imports: string[];
  /** Runtime identifiers the transport declares. */
  reservedNames: string[];
  /** A line above each Register function, or undefined. */
  registerComment?: string;
  /** Statements opening a handler (binding w and r). */
  prelude: string[];
  /** Statements syncing an updated request (e.g., auth or Last-Event-ID context) back to the router context. */
  syncRequest?: string[];
  /** Statements after a rejected request. */
  abort: string[];
  /** Statements recording a failure for application middleware. */
  record: (error: string) => string[];
  /** Route segment matching a parameter: one segment, or the rest of the path (`rest`). */
  routeParam: (key: string, rest: boolean) => string;
  /** The final route pattern (e.g. net/http's `{$}` for an exact trailing slash). */
  finishRoute: (path: string) => string;
  /** Go expression reading a path parameter's raw text; `fallible` when it returns (string, error). */
  pathValue: (key: string, rest: boolean) => { expression: string; fallible: boolean };
  /** Go expression reading the escaped text of the path segment matched by a wildcard, or of the rest of the path. */
  pathSegment: (key: string, rest: boolean) => string;
  /** Whether two accepted routes cannot coexist in the router (checked before rendering). */
  conflicts?: (first: GoServerRoute, second: GoServerRoute) => boolean;
}
