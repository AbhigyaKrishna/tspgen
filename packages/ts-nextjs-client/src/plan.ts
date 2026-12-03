import { reportDiagnostic as reportCoreDiagnostic, reportUnsupportedFeature, type FileSpec, type TargetContext } from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic } from "./lib.js";
import { NoTarget } from "@typespec/compiler";
import {
  modelsPrefix,
  relativeSpecifier,
  renderImports,
  type TsGroup,
  type TsImport,
  type TsIR,
  type TsOperation,
  type TsService,
  type TsStream,
} from "@abhigyakrishna/tspgen-typescript";
import { apiVersionOf } from "./api-version.js";
import { planEffectFile } from "./effect.js";
import { checkExactJson, encodesBodies, exactJson, exactJsonImports } from "./exact-json.js";
import { clientAuth, type ClientAuth } from "./auth.js";
import { nextExtras, type NextOpExtras } from "./extras.js";
import type { ReactQueryOutput } from "./flat-react-query.js";
import { planFlatFiles } from "./flat.js";
import { nextjsHelpers as h } from "./helpers.js";
import { names } from "./names.js";
import { OTEL_IMPORTS } from "./otel.js";
import { markWebSockets } from "./websocket.js";
import { groupedShape, infiniteOptions, itemsExpr, memberNamed, pagesLines, pagingPlan, readField, type TsPagingPlan } from "./paging.js";
import type { NextClientOptions } from "./options.js";
import { conversions, convertedImports } from "./conversions.js";
import { patchOf, prepareClient, requestHelpers } from "./prepare.js";
import { clientServers, type ClientServers } from "./servers.js";

const CORE = "client/core";
const SERVERS = "client/server-urls";
const Z: TsImport = { name: "z", from: "zod", typeOnly: false, external: true };

const value = (name: string, from: string): TsImport => ({ name, from, typeOnly: false });
const HTTP_ERROR_IMPORT: TsImport = { name: "HttpError", from: "api/errors", typeOnly: false, root: "models" };const type = (name: string, from: string): TsImport => ({ name, from, typeOnly: true });

/** TsIR plus the path from this target's output dir to the models output dir (see `modelsPrefix`). */
type PlanIR = TsIR & { modelsPrefix?: string };

function file(path: string, ir: PlanIR, imports: TsImport[], body: string, data: Record<string, unknown> = {}, directive?: string): FileSpec {
  return {
    path: `${path}.ts`,
    template: "ts/file",
    data: {
      imports: renderImports(path, imports, ir.importExtension, ir.modelsPrefix),
      body,
      zod: ir.zod,
      ...(directive ? { directive } : {}),
      ...data,
    },
  };
}

function groupImports(ir: TsIR, g: TsGroup, encode = false): TsImport[] {
  const sockets = g.operations.filter((op) => op.webSocket);
  const ops = g.operations.filter((op) => !op.webSocket);
  const results = ops.map((op) => op.result);
  const variants = results.flatMap((r) => (r.kind === "union" ? r.decl.variants : []));
  const headers = variants.flatMap((v) => v.headers);
  const allStreams = [
    ...results.flatMap((r) => (r.kind === "single" && r.stream ? [r.stream] : [])),
    ...variants.flatMap((v) => (v.stream ? [v.stream] : [])),
  ];
  const streams = allStreams.filter((s) => s.protocol === undefined || s.protocol === "sse");
  // Single event streams go through sseStream (reconnection); event streams of result variants through streamEvents.
  const sseOps = ops.filter(h.isSse);
  const variantEvents = variants.some((v) => v.stream && (v.stream.protocol === undefined || v.stream.protocol === "sse"));
  const jsonLines = allStreams.filter((s) => s.protocol === "jsonl");
  const rawStreams = allStreams.filter((s) => s.protocol === "bytes" || s.protocol === "text");
  const reads = [
    ...results.flatMap((r) => (r.kind === "single" && r.read ? [r.read] : [])),
    ...variants.flatMap((v) => (v.body && v.read ? [v.read] : [])),
  ];
  const responses = [
    ...results.flatMap((r) => (r.kind === "single" && r.type.text !== "void" && !r.stream && !r.read && !r.headBoolean ? [r] : [])).map((r) => ({ type: r.type, xml: r.xml })),
    ...variants.flatMap((v) => (v.body && !v.read && !v.stream ? [{ type: v.body, xml: v.xml }] : [])),
  ];
  const bodies = responses.map((r) => r.type);
  const xmlErrors = ops.some((op) => op.errors.some((e) => e.xml !== undefined));
  const rawBodies = [
    ...results.flatMap((r) => (r.kind === "single" && r.read ? [r.type] : [])),
    ...variants.flatMap((v) => (v.body && v.read ? [v.body] : [])),
  ];
  const fields = ops.flatMap((op) => h.fields(op).map((f) => f.type));
  return [
    type("ClientConfig", CORE),
    ...(ops.length > 0 ? [type("RequestOptions", CORE), value("toError", CORE)] : []),
    ...(ops.length > sseOps.length ? [value("request", CORE)] : []),
    ...(sseOps.length > 0 ? [value("sseStream", CORE)] : []),
    ...(sockets.length > 0 ? [type("WebSocketOptions", CORE), value("openWebSocket", CORE), ...sockets.flatMap((op) => h.fields(op).flatMap((f) => [...f.type.imports, ...(ir.zod ? f.type.schemaImports : [])]))] : []),
    ...(responses.some((r) => r.xml === undefined) ? [value("parse", CORE)] : []),
    ...(responses.some((r) => r.xml !== undefined) ? [value("parseXml", CORE)] : []),
    ...(xmlErrors ? [value("xmlErrorBody", CORE)] : []),
    ...(ir.xml && ops.some((op) => op.body?.xml !== undefined) ? [{ ...value("encodeXml", ir.xml.file), root: "models" as const }] : []),
    ...(variantEvents ? [value("streamEvents", CORE)] : []),
    ...(jsonLines.length > 0 ? [value("streamJsonLines", CORE)] : []),
    ...(rawStreams.some((s) => s.protocol === "bytes") ? [value("streamBytes", CORE)] : []),
    ...(rawStreams.some((s) => s.protocol === "text") ? [value("streamText", CORE)] : []),
    ...(reads.includes("bytes") ? [value("readBytes", CORE)] : []),
    ...(reads.includes("file") ? [value("readFile", CORE)] : []),
    ...(reads.includes("multipart") ? [value("readMultipart", CORE)] : []),
    ...(reads.includes("text") ? [value("readText", CORE)] : []),
    ...rawBodies.flatMap((t) => t.imports),
    ...allStreams.flatMap((s) => s.type.imports),
    ...(headers.some((x) => !x.optional) ? [value("requireHeader", CORE)] : []),
    ...(headers.some((x) => x.optional) ? [value("optionalHeader", CORE), value("optionalEntry", CORE)] : []),
    ...ops.flatMap((op) => op.errors.flatMap((e) => [...e.errorClass.imports, ...(e.body?.imports ?? [])])),
    ...results.flatMap((r) => r.type.imports),
    ...headers.flatMap((x) => x.type.imports),
    ...fields.flatMap((t) => t.imports),
    ...(ops.some((op) => h.fields(op).length > 0 && op.params.some((p) => (p as { fill?: string }).fill === "id")) ? [value("repeatabilityRequestId", CORE)] : []),
    ...(encode && ops.some((op) => patchOf(op)?.codec) ? [value("patchBody", CORE)] : []),
    ...(ir.zod
      ? [
          Z,
          ...ops.flatMap((op) => convertedImports(op, encode, Z)),
          ...fields.flatMap((t) => t.schemaImports),
          ...bodies.flatMap((t) => t.schemaImports),
          ...streams.flatMap((t) => (t.events ? t.type.schemaImports : [])),
          ...jsonLines.flatMap((t) => t.type.schemaImports),
          ...ops.flatMap((op) => op.errors.flatMap((e) => (e.body?.codec ? e.body.schemaImports : []))),
        ]
      : []),
    ...bodies.flatMap((t) => t.imports),
  ];
}

/** core.ts reads XML responses. */
function xmlImports(ir: TsIR): TsImport[] {
  if (!ir.xml) return [];
  return [
    { name: "decodeXml", from: ir.xml.file, typeOnly: false, root: "models" },
    { name: "XmlBody", from: ir.xml.file, typeOnly: true, root: "models" },
  ];
}

/** First elements of every query key; versions generated together never share cached data. */
export function queryKeyPrefix(options: NextClientOptions, ctx: TargetContext): string[] {
  const version = ctx.emitterOptions["all-versions"];
  return [...(options["query-key-prefix"] ? [options["query-key-prefix"]] : []), ...(typeof version === "string" ? [version] : [])];
}

export function planNextFiles(tsIR: TsIR, options: NextClientOptions, ctx: TargetContext): FileSpec[] {
  markWebSockets(ctx.program, tsIR.services.flatMap((s) => s.groups.flatMap((g) => g.operations)));
  const ir: PlanIR = { ...prepareClient(tsIR, options), modelsPrefix: modelsPrefix(ctx.outputDir, ctx.modelsOutputDir) };
  if (options["client-style"] === "flat") return planFlatFiles(ir, options, ctx);
  const effectClient = options.features.effect === true;
  checkExactJson(ctx, ir, effectClient);
  reportUnsupportedFeature(ctx.program, ctx.features, "validate", 'client-style "grouped"');
  reportUnsupportedFeature(ctx.program, ctx.features, "qualified-names", 'client-style "grouped"');
  reportUnsupportedFeature(ctx.program, ctx.features, "error-getters", 'client-style "grouped"; use the typed error classes');
  const services = ir.services.filter((s) => s.groups.length > 0);
  if (services.length === 0) return [];
  const groups = services.flatMap((s) => s.groups);
  const extras = nextExtras(ctx, groups);
  for (const g of groups) {
    for (const op of g.operations) {
      if (op.body && !h.isJson(op) && !h.isUpload(op) && !op.body.binary && !op.body.jsonLines && !op.body.rawStream) {
        reportDiagnostic(ctx.program, {
          code: "non-json-body",
          format: { operation: op.id, contentType: op.body!.contentType },
          target: NoTarget,
        });
      }
    }
  }
  const actions = options.features["server-actions"];
  if (!actions) reportUnsupportedFeature(ctx.program, ctx.features, "server-only", "`features.server-actions` off");
  // Server Actions validate their input without undefined-valued keys.
  const withoutUndefined = ir.zod && actions && groups.some((g) => actionOps(g).some(h.hasParams));
  // PartSpec, toFormData and the multipart/file request branches only when an operation uploads.
  const uploads = groups.some((g) => g.operations.some(h.isUpload));
  // EventSpec, readEvents and streamEvents only when an operation streams server-sent events.
  const ops = groups.flatMap((g) => g.operations);
  const variantStreams: TsStream[] = ops.flatMap((op) => (op.result.kind === "union" ? op.result.decl.variants.flatMap((v) => (v.stream ? [v.stream] : [])) : []));
  const opStreams = [...ops.flatMap((op) => (op.result.kind === "single" && op.result.stream ? [op.result.stream] : [])), ...variantStreams];
  const streams = opStreams.some((s) => s.protocol === undefined || s.protocol === "sse");
  const responseReads = ops.flatMap((op) => (op.result.kind === "single" ? [op.result.read] : op.result.decl.variants.map((v) => v.read)));
  // Services using @useAuth schemes the client can send, by service id; the auth runtime only when there is one.
  const auth: Record<string, ClientAuth> = {};
  for (const s of services) {
    const found = clientAuth(ctx.program, s, "the Next.js client");
    if (found) auth[s.id] = found;
  }
  const auths = Object.values(auth);
  const otel = options.features.opentelemetry;
  const exact = exactJson(ir, effectClient);
  const bigintKeys = exact && ir.bigNumbers === "bigint";
  const paging = options.features.paging ? groupedPaging(ctx, services, auth, ir.zod, extras, (s) => apiVersionOf(ir, options, s), otel, bigintKeys, options.features["page-links"]) : {};
  if (!options.features.paging) reportUnsupportedFeature(ctx.program, ctx.features, "page-links", "`features.paging` off");
  const servers: Record<string, ClientServers> = {};
  for (const s of services) {
    const found = clientServers(s, SERVERS);
    if (found) servers[s.id] = found;
  }
  const helpers = requestHelpers(ops, options);
  const links = Object.values(paging).some((p) => p.link !== undefined);
  const files: FileSpec[] = [
    file(CORE, ir, [HTTP_ERROR_IMPORT, ...exactJsonImports(ir, effectClient), ...(otel ? OTEL_IMPORTS : []), ...xmlImports(ir), ...(helpers.patch && ir.zod ? [Z] : [])], "ts-nextjs/core", {
      helpers,
      ...conversions(ops, encodesBodies(ir, effectClient), ir.zod),
      xml: ir.xml !== undefined,
      accepts: ops.some((op) => op.accept !== undefined),
      exact,
      withoutUndefined,
      uploads,
      streams,
      sseOps: ops.some(h.isSse),
      binary: ops.some((op) => op.body?.binary === true),
      webSockets: ops.some((op) => op.webSocket === true),
      jsonLinesRequests: ops.some((op) => op.body?.jsonLines !== undefined),
      jsonLinesResponses: opStreams.some((s) => s.protocol === "jsonl"),
      rawStreamResponses: [...new Set(opStreams.flatMap((s) => (s.protocol === "bytes" || s.protocol === "text" ? [s.protocol] : [])))],
      rawStreamRequests: ops.some((op) => op.body?.rawStream !== undefined),
      reads: [...new Set(responseReads.filter((r) => r !== undefined))],
      auth: auths.length > 0,
      apiVersion: services.some((s) => apiVersionOf(ir, options, s) !== undefined) ? options["api-version"] : undefined,
      dates: ir.dateType === "date" || exact,
      links,
      otel,
    }),
  ];
  for (const s of services) {
    for (const g of s.groups) {
      const pagingImports = g.operations.flatMap((op) => (paging[op.id] ? op.paging!.itemType.imports : []));
      files.push(file(names.groupFile(g), ir, [...groupImports(ir, g, encodesBodies(ir, effectClient)), ...pagingImports], "ts-nextjs/group", { group: g, extras, auth: auth[s.id], apiVersion: apiVersionOf(ir, options, s), paging, exact: encodesBodies(ir, effectClient), otel }));
    }
  }
  files.push(
    file(
      "client/index",
      ir,
      [
        type("ClientConfig", CORE),
        ...(auths.some((a) => a.members.length > 0) ? [type("AuthCredential", CORE)] : []),
        ...(auths.some((a) => a.basic) ? [type("BasicCredentials", CORE)] : []),
        ...groups.map((g) => value(names.groupClass(g), names.groupFile(g))),
        ...Object.values(servers).flatMap((s) => s.imports),
      ],
      "ts-nextjs/index",
      {
        services,
        auth,
        servers,
        exports: [CORE, ...(Object.keys(servers).length > 0 ? [SERVERS] : []), ...groups.map(names.groupFile), ...(options.features.effect ? ["client/effect"] : [])].map((f) => relativeSpecifier("client/index", f, ir.importExtension)),
      },
    ),
  );
  if (Object.keys(servers).length > 0) files.push(file(SERVERS, ir, [], "ts-nextjs/servers", { servers: Object.values(servers) }));
  const reactQuery = options.features["react-query"];
  if (!reactQuery) reportUnsupportedFeature(ctx.program, ctx.features, "hooks", "`features.react-query` off");
  if (reactQuery) {
    files.push(...reactQueryFiles(ir, services, extras, { hooks: options.features.hooks, keyPrefix: queryKeyPrefix(options, ctx) }, paging, bigintKeys));
  }
  if (actions) files.push(...actionFiles(ir, services, options, auth, options.features["server-only"]));
  if (options.features.effect) files.push(planEffectFile(ir, options, ctx, paging));
  return files;
}

/** What templates/ts-nextjs/paging-methods.eta renders for one operation (both client styles). */
export interface PagingView {
  op: string;
  strategy: TsPagingPlan["strategy"];
  pages: string;
  items: string;
  signature: string;
  pageType: string;
  itemType: string;
  pagesLines: string[];
  itemsLine: string;
  pageSize: boolean;
  link?: { name: string; lines: string[] };
  /** `page-links`: methods fetching the page another link of a page points to. */
  links?: { name: string; kind: string; next: string; call: string }[];
  /** grouped style: the React Query infinite hook. */
  infinite?: { hook: string; pageParam: string; lines: string[]; key: string };
  plan: TsPagingPlan;
}

/** `page-links`: the previous/first/last page methods of an operation following next links. */
export function pageLinkViews(plan: TsPagingPlan, opName: string, taken: Set<string>, linkCall: (link: string) => string): NonNullable<PagingView["links"]> {
  if (!plan.link) return [];
  return (["prev", "first", "last"] as const).flatMap((kind) => {
    const field = plan.paging[`${kind}Link`];
    if (!field) return [];
    const name = memberNamed(`${opName}${kind.charAt(0).toUpperCase()}${kind.slice(1)}Page`, taken);
    return [{ name, kind: kind === "prev" ? "previous" : kind, next: readField(field, "from").expr, call: linkCall("String(target)") }];
  });
}

/** Grouped style: paging helpers by operation id; shapes the client cannot page are reported. */
function groupedPaging(ctx: TargetContext, services: TsService[], auth: Record<string, ClientAuth>, zod: boolean, extras: Record<string, NextOpExtras>, apiVersionFor: (s: TsService) => string | undefined, otel = false, bigintKeys = false, pageLinks = false): Record<string, PagingView> {
  const out: Record<string, PagingView> = {};
  for (const s of services) {
    for (const g of s.groups) {
      const taken = new Set(g.operations.map((op) => op.name));
      for (const op of g.operations) {
        const plan = pagingPlan(op, taken);
        if (plan && "reason" in plan) {
          reportCoreDiagnostic(ctx.program, { code: "unsupported-paging", format: { operation: op.id, reason: `${plan.reason} (Next.js client)` }, target: NoTarget });
          continue;
        }
        if (!plan) continue;
        const has = h.hasParams(op);
        const paramsType = names.params(g, op);
        const shape = groupedShape(op, plan, "params", paramsType, has);
        const forward = [...(has ? ["params"] : []), "options"].join(", ");
        const call = (args: string[]) => `this.${op.name}(${[...args, "options"].join(", ")})`;
        const linkCall = (link: string) => `this.${plan.link}(${[link, ...(has ? ["params"] : []), "options"].join(", ")})`;
        const linkOp = { ...op, params: op.params.filter((p) => p.location === "header" || p.location === "cookie") };
        delete linkOp.body;
        const factories = h.errorFactories(op);
        const hookShape = groupedShape(op, plan, "params", paramsType, has);
        const prop = names.groupProperty(g);
        out[op.id] = {
          op: op.name,
          strategy: plan.strategy,
          pages: plan.pages,
          items: plan.items,
          signature: h.signature(g, op),
          pageType: op.result.type.text,
          itemType: op.paging!.itemType.text,
          pagesLines: pagesLines(plan, shape, call, linkCall, op.name),
          itemsLine: `for await (const page of this.${plan.pages}(${forward})) yield* ${itemsExpr(plan, "page")};`,
          pageSize: hookShape.pageSize !== undefined,
          ...(pageLinks ? { links: pageLinkViews(plan, op.name, taken, linkCall) } : {}),
          ...(plan.link
            ? {
                link: {
                  name: plan.link,
                  lines: [
                    "const res = await request(",
                    "  this.config,",
                    "  {",
                    '    method: "GET",',
                    "    path: link,",
                    "    link: true,",
                    ...(otel ? [`    route: ${JSON.stringify(op.path)},`] : []),
                    ...h.specLines(linkOp, auth[s.id]?.descriptor(op), apiVersionFor(s)).map((l) => `    ${l}`),
                    "  },",
                    `  ${h.optionsExpr(extras[op.id])},`,
                    ");",
                    ...h.successLines(op, zod),
                    factories.length === 0 ? "throw await toError(res, {});" : `throw await toError(res, { ${factories.join(", ")} });`,
                  ],
                },
              }
            : {}),
          infinite: {
            hook: `useInfinite${g.name}${op.name.charAt(0).toUpperCase()}${op.name.slice(1)}`,
            key: `[...${names.keys(s)}.${prop}.all, ${JSON.stringify(op.name)}, "infinite"${has ? (bigintKeys ? ", keyPart(params)" : ", params") : ""}]`,
            ...(() => {
              const { pageParam, lines } = infiniteOptions(
                plan,
                hookShape,
                (args) => `client.${prop}.${op.name}(${[...args, "{ signal }"].join(", ")})`,
                (link) => `client.${prop}.${plan.link}(${[link, ...(has ? ["params"] : []), "{ signal }"].join(", ")})`,
              );
              return { pageParam, lines };
            })(),
          },
          plan,
        };
      }
    }
  }
  return out;
}

const QUERIES = "client/react-query/queries";
const HOOKS = "client/react-query/hooks";

function paramsImports(g: TsGroup, ops: TsOperation[]): TsImport[] {
  return ops.filter(h.hasParams).map((op) => type(names.params(g, op), names.groupFile(g)));
}

function reactQueryFiles(ir: TsIR, services: TsService[], extras: Record<string, NextOpExtras>, rq: ReactQueryOutput, paging: Record<string, PagingView>, bigintKeys = false): FileSpec[] {
  const queryOps = (g: TsGroup) => g.operations.filter((op) => h.isQuery(op) && h.isHookable(op));
  const mutationOps = (g: TsGroup) => g.operations.filter((op) => !h.isQuery(op) && h.isHookable(op));
  const groups = services.flatMap((s) => s.groups);
  // useInfinite hooks: paging operations the hooks cover.
  const infinite = (g: TsGroup) => g.operations.filter((op) => paging[op.id] !== undefined && h.isHookable(op));
  const infiniteOps = groups.flatMap(infinite);
  const queries = file(
    QUERIES,
    ir,
    [
      { name: "queryOptions", from: "@tanstack/react-query", typeOnly: false, external: true },
      ...services.map((s) => type(names.apiClient(s), "client/index")),
      ...groups.flatMap((g) => paramsImports(g, queryOps(g))),
    ],
    "ts-nextjs/queries",
    { services, queryOps, extras, keyPrefix: rq.keyPrefix, bigintKeys },
  );
  const hooks = file(
    HOOKS,
    ir,
    [
      { name: "useMutation", from: "@tanstack/react-query", typeOnly: false, external: true },
      { name: "useQuery", from: "@tanstack/react-query", typeOnly: false, external: true },
      { name: "UseMutationOptions", from: "@tanstack/react-query", typeOnly: true, external: true },
      { name: "UseQueryOptions", from: "@tanstack/react-query", typeOnly: true, external: true },
      { name: "createContext", from: "react", typeOnly: false, external: true },
      { name: "createElement", from: "react", typeOnly: false, external: true },
      { name: "useContext", from: "react", typeOnly: false, external: true },
      { name: "ReactNode", from: "react", typeOnly: true, external: true },
      ...services.map((s) => type(names.apiClient(s), "client/index")),
      ...services.flatMap((s) => [value(names.keys(s), QUERIES), value(names.queries(s), QUERIES)]),
      ...groups.flatMap((g) => [...paramsImports(g, queryOps(g)), ...paramsImports(g, mutationOps(g))]),
      ...groups.flatMap((g) => [...queryOps(g), ...mutationOps(g)].flatMap((op) => op.result.type.imports)),
      ...(infiniteOps.length > 0
        ? [
            { name: "useInfiniteQuery", from: "@tanstack/react-query", typeOnly: false, external: true },
            { name: "UseInfiniteQueryOptions", from: "@tanstack/react-query", typeOnly: true, external: true },
            { name: "InfiniteData", from: "@tanstack/react-query", typeOnly: true, external: true },
          ]
        : []),
      ...groups.flatMap((g) => paramsImports(g, infinite(g))),
      ...infiniteOps.flatMap((op) => op.result.type.imports),
    ],
    "ts-nextjs/hooks",
    { services, queryOps, mutationOps, infinite, paging, bigintKeys: bigintKeys && infiniteOps.some(h.hasParams) },
    "use client",
  );
  return rq.hooks ? [queries, hooks] : [queries];
}

const RESULT = "client/actions/result";
const SERVER_CLIENT = "client/actions/server-client";

// Server Action results cross the server/client boundary: raw bodies (Uint8Array, Blob, multipart parts) stay client-only.
const actionOps = (g: TsGroup) => g.operations.filter((op) => !h.isQuery(op) && h.isHookable(op) && !h.readsRaw(op));

/** `import "<module>";` lines ahead of a planned file's other imports. */
function withSideEffectImports(spec: FileSpec, modules: readonly string[]): FileSpec {
  const imports = spec.data.imports as string[];
  return { ...spec, data: { ...spec.data, imports: [...modules.map((m) => `import "${m}";`), ...imports] } };
}

function actionFiles(
  ir: TsIR,
  services: TsService[],
  options: NextClientOptions,
  auth: Record<string, ClientAuth>,
  serverOnly: boolean,
): FileSpec[] {
  const serverClient = file(
    SERVER_CLIENT,
    ir,
    [
      type("ClientConfig", CORE),
      ...services.map((s) => value(names.apiClient(s), "client/index")),
      ...services.filter((s) => auth[s.id]).map((s) => type(names.auth(s), "client/index")),
    ],
    "ts-nextjs/server-client",
    { services, env: options["base-url-env"], auth },
  );
  // Only server-client.ts: the "use server" action files are imported by Client Components on purpose.
  const files: FileSpec[] = [
    file(RESULT, ir, [HTTP_ERROR_IMPORT], "ts-nextjs/action-result"),
    serverOnly ? withSideEffectImports(serverClient, ["server-only"]) : serverClient,
  ];
  for (const s of services) {
    for (const g of s.groups) {
      const ops = actionOps(g);
      if (ops.length === 0) continue;
      files.push(
        file(
          names.actionsFile(g),
          ir,
          [
            value(names.serverClient(s), SERVER_CLIENT),
            value("runAction", RESULT),
            type("ActionResult", RESULT),
            ...paramsImports(g, ops),
            ...(ir.zod ? ops.filter(h.hasParams).map((op) => value(`${names.params(g, op)}Schema`, names.groupFile(g))) : []),
            ...(ir.zod && ops.some(h.hasParams) ? [value("withoutUndefined", CORE)] : []),
            ...ops.flatMap((op) => op.result.type.imports),
          ],
          "ts-nextjs/actions",
          { service: s, group: g, operations: ops },
          "use server",
        ),
      );
    }
  }
  return files;
}

export type { NextOpExtras, TsOperation, TsService };