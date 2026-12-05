import type { TargetContext } from "@abhigyakrishna/tspgen-core";
import { operationApiVersion, type GoAuthScheme } from "../http/auth.js";
import { httpOperationPlan } from "../http/operations.js";
import type { GoServerOptions, GoWireOptions } from "../options.js";
import type { GoIR } from "../transform.js";
import { handlerLines, segmentVariable } from "./handler.js";
import { routeMedia, type GoServerRoute } from "./routes.js";
import type { GoServerTransport } from "./transport.js";

export function serverOperationPlan(
  route: GoServerRoute,
  ir: GoIR,
  ctx: TargetContext,
  options: GoServerOptions,
  transport: GoServerTransport,
  wire: GoWireOptions,
  schemes: GoAuthScheme[],
) {
  const plan = httpOperationPlan(route.op, ir, ctx, options, "server");
  const matched = new Map(
    [...route.matchers].flatMap(([key, matcher]) =>
      [...matcher.params].map(([name, info]) => [name, { ...info, variable: segmentVariable(key) }] as const),
    ),
  );
  const params = plan.params
    .map((param) => ({
      ...param,
      key: route.keys.get(param.wireName),
      rest: route.rest.has(param.wireName),
      match: matched.get(param.wireName),
    }))
    // On a shared route the dispatch has already checked Accept, which may hold wildcards.
    .map((param) => {
      const type =
        route.sharedMedia && param.location === "header" && param.wireName.toLowerCase() === "accept"
          ? route.op.params.find((item) => item.location === "header" && item.wireName === param.wireName)?.type
          : undefined;
      return type?.kind === "literal" && typeof type.value === "string" ? { ...param, negotiated: type.value } : param;
    });
  const parameters = [{ name: "ctx", type: "context.Context" }];
  const serviceArguments = ["r.Context()"];
  if (ctx.features.values["call-access"]) {
    parameters.push({ name: "call", type: transport.callType });
    serviceArguments.push(transport.call);
  }
  const hasIndividualParams = options["handler-shape"] === "params";
  if (hasIndividualParams) {
    for (const field of plan.request.fields) {
      parameters.push({ name: field.name.replace(/^./, (letter) => letter.toLowerCase()), type: field.type });
      serviceArguments.push(`request.${field.name}`);
    }
  } else {
    parameters.push({ name: "request", type: plan.request.name });
    serviceArguments.push("request");
  }
  if (plan.webSocket) {
    parameters.push({ name: "conn", type: "*websocket.Conn" });
    serviceArguments.push("conn");
  }
  const declaresRequest = !hasIndividualParams || params.length > 0 || !!plan.body;
  const version = operationApiVersion(route.op, ir, options["api-version"]);
  const operation = {
    ...plan,
    path: route.path,
    paths: route.paths,
    params,
    parameters,
    arguments: serviceArguments,
    declaresRequest,
  };
  const handler = handlerLines(operation, {
    transport,
    wire,
    schemes,
    ...(route.op.auth ? { auth: route.op.auth.options } : {}),
    ...(version ? { apiVersion: version } : {}),
    parameters,
    arguments: serviceArguments,
    declaresRequest,
    shared: route.shared === true,
    matchers: route.matchers,
  });
  return {
    ...operation,
    primary: route.primary,
    route: `${route.op.verb} ${route.path}`,
    media: routeMedia(route.op),
    matchers: route.matchers,
    handler: handler.join("\n"),
  };
}

export type GoServerOperation = ReturnType<typeof serverOperationPlan>;
