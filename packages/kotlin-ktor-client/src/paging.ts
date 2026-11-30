import type { KtOperation, KtPagingField, KtPagingParam } from "@abhigyakrishna/tspgen-kotlin";

/** What the paging template renders for one `@list` operation (see `pagingPlan`). */
export interface KtorPagingPlan {
  /** `<op>Pages`: a Flow of whole pages. */
  pages: string;
  /** `<op>Items`: a Flow of the pages' items. */
  items: string;
  /** `<op>NextPage` (next-link paging): fetches the page at a link. */
  nextPage?: string;
  strategy: "link" | "token" | "offset" | "pageIndex";
  pageType: string;
  itemType: string;
  imports: string[];
  /** Arguments forwarding every method parameter (`name = name`), with the paging input replaced by `cursor`. */
  args(cursor?: string): string;
  /** Kotlin expression reading the page's items (non-null: `orEmpty()` when nullable). */
  itemsOf(page: string): string;
  /** next link / continuation token of a page; nullable when `nullable`. */
  next?: { expr(page: string): string; nullable: boolean };
  /** Initial cursor expression (token: the request value; offset/pageIndex: value or zero). */
  initial?: string;
  /** offset/pageIndex: the page size parameter compared with the item count, when declared. */
  pageSize?: { name: string; nullable: boolean };
  /** Header and cookie parameters a next-link request forwards. */
  linkParams: string[];
}

function read(field: KtPagingField, root: string): { expr: string; nullable: boolean } {
  let expr = root;
  let nullable = false;
  for (const segment of field.path) {
    expr += `${nullable ? "?." : "."}${segment.name}`;
    if (segment.presence) {
      // OptionalValue<T>: Absent (and an explicit null) read as null; the is-check infers T from the property.
      expr += `.let { if (it is ${segment.presence}.Present) it.value else null }`;
      nullable = true;
    } else nullable ||= segment.nullable;
  }
  return { expr, nullable };
}

const ZERO: Record<string, string> = { Int: "0", Long: "0L" };

/**
 * The paging helpers of `op`, `undefined` when it has no paging a client can follow (no next link, continuation
 * token, offset or page index), or `{ reason }` when its shape is one this client cannot express.
 */
export function pagingPlan(op: KtOperation, taken: Set<string>): KtorPagingPlan | { reason: string } | undefined {
  const paging = op.paging;
  if (!paging) return undefined;
  const strategy = paging.nextLink ? "link" : paging.continuationToken ? "token" : paging.offset ? "offset" : paging.pageIndex ? "pageIndex" : undefined;
  if (!strategy) return undefined;
  const result = op.result;
  if (result.kind !== "single" || result.stream || result.type.text === "Unit") {
    return { reason: "returns several success responses, response headers or no JSON body, which the Kotlin client does not read as one page" };
  }
  const fields = [paging.items, paging.nextLink, paging.continuationToken?.response].filter((f): f is KtPagingField => f !== undefined);
  if (fields.some((f) => f.location !== "body")) return { reason: "reads a paging value from a response header" };
  const name = (suffix: string) => {
    const base = `${op.name.replaceAll("`", "")}${suffix}`;
    let candidate = base;
    for (let i = 2; taken.has(candidate); i++) candidate = `${base}${i}`;
    taken.add(candidate);
    return candidate;
  };
  let input: KtPagingParam | undefined;
  let initial: string | undefined;
  if (strategy === "token") {
    input = paging.continuationToken!.request;
    if (input.location === "body") {
      if (!op.body || op.body.optional || op.body.kind !== "single") return { reason: "sends its continuation token in an optional or non-JSON body" };
      initial = input.presence
        ? `${op.body.name}.${input.name}.let { if (it is ${input.presence}.Present) it.value else null }`
        : `${op.body.name}.${input.name}`;
    } else initial = input.name;
  } else if (strategy === "offset" || strategy === "pageIndex") {
    input = strategy === "offset" ? paging.offset! : paging.pageIndex!;
    const zero = input.type ? ZERO[input.type.text] : undefined;
    if (input.location === "body" || !zero) return { reason: `declares its @${strategy} outside the parameters or with a type other than Int or Long` };
    const declared = op.params.find((p) => p.name === input!.name);
    initial = declared?.optional || declared?.type.nullable ? `${input.name} ?: ${zero}` : input.name;
  }
  const args = (cursor?: string) => [
    ...op.params.map((p) => `${p.name} = ${cursor !== undefined && input && input.location !== "body" && p.name === input.name ? cursor : p.name}`),
    ...(op.body
      ? [`${op.body.name} = ${cursor !== undefined && input?.location === "body" ? `${op.body.name}.copy(${input.name} = ${input.presence ? `${input.presence}.Present(${cursor})` : cursor})` : op.body.name}`]
      : []),
  ].join(", ");
  const items = (page: string) => {
    const r = read(paging.items, page);
    return r.nullable ? `${r.expr}.orEmpty()` : r.expr;
  };
  const nextField = strategy === "link" ? paging.nextLink : strategy === "token" ? paging.continuationToken!.response : undefined;
  const size = paging.pageSize && paging.pageSize.location !== "body" ? op.params.find((p) => p.name === paging.pageSize!.name) : undefined;
  const plan: KtorPagingPlan = {
    pages: name("Pages"),
    items: name("Items"),
    ...(strategy === "link" ? { nextPage: name("NextPage") } : {}),
    strategy,
    pageType: result.type.text,
    itemType: paging.itemType.text,
    imports: ["kotlinx.coroutines.flow.flow", ...paging.itemType.imports],
    args,
    itemsOf: items,
    ...(nextField ? { next: { expr: (page: string) => read(nextField, page).expr, nullable: read(nextField, "p").nullable } } : {}),
    ...(initial ? { initial } : {}),
    ...(size && (strategy === "offset" || strategy === "pageIndex") ? { pageSize: { name: size.name, nullable: size.optional || size.type.nullable } } : {}),
    linkParams: op.params.filter((p) => p.location === "header" || p.location === "cookie").map((p) => p.name),
  };
  return plan;
}
