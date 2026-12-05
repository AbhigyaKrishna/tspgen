import {
  serializerExpr,
  serializerImports,
  type KtBody,
  type KtOperation,
  type KtParam,
  type KtTypeUse,
} from "@abhigyakrishna/tspgen-kotlin";

/** A parameter the client fills in when the caller leaves it out: the value it takes. */
export type FilledParam = KtParam & { fill?: string };

/** A merge-patch body: the parameter naming the properties sent as null. */
export type MergePatchBody = KtBody & { mergePatch?: string };

export interface ConditionParam {
  /** Property of `RequestConditions`. */
  field: string;
  param: string;
  required: boolean;
  /** The parameter's value from the (non-null) condition. */
  value(expr: string): string;
}

export type HelperGap = (reason: string) => void;

export interface HelpedOperation extends KtOperation {
  body?: MergePatchBody;
  conditions?: { name: string; params: ConditionParam[]; undeclared: string[] };
}

export function mergePatchOf(body: KtBody | undefined): string | undefined {
  return body && "mergePatch" in body && typeof body.mergePatch === "string" ? body.mergePatch : undefined;
}

const CONDITIONS: Record<string, string> = {
  "if-match": "ifMatch",
  "if-none-match": "ifNoneMatch",
  "if-modified-since": "ifModifiedSince",
  "if-unmodified-since": "ifUnmodifiedSince",
};

function plainType(p: KtParam): string {
  return p.type.text.replace(/\?$/, "");
}

/** The type a custom scalar (typealias, value class) stands for. */
function baseType(type: KtTypeUse): KtTypeUse {
  return type.underlying ? baseType(type.underlying) : type;
}

/** `expr`, a value of the parameter's base type, as its own type. */
function wrapped(type: KtTypeUse, expr: string): string {
  if (!type.underlying) return expr;
  const inner = wrapped(type.underlying, expr);
  return type.wrapper === "value-class" ? `${type.text.replace(/\?$/, "")}(${inner})` : inner;
}

function isInstant(type: KtTypeUse): boolean {
  return (
    type.text.replace(/\?$/, "") === "Instant" &&
    type.imports.some((i) => i === "java.time.Instant" || i === "kotlin.time.Instant")
  );
}

function conditionField(p: KtParam): string | undefined {
  const field = p.location === "header" ? CONDITIONS[p.wireName.toLowerCase()] : undefined;
  if (!field) return undefined;
  const base = baseType(p.type);
  return (field.endsWith("Since") ? isInstant(base) : base.text.replace(/\?$/, "") === "String") ? field : undefined;
}

/** Imports of the dates of `RequestConditions`; undefined when no operation takes one. */
export function conditionDateImports(ops: KtOperation[]): string[] | undefined {
  const date = ops.flatMap((op) => op.params).find((p) => conditionField(p)?.endsWith("Since"));
  return date && baseType(date.type).imports;
}

/** The value a left-out repeatability header gets; undefined for other parameters. */
function fillOf(p: KtParam): string | undefined {
  if (p.location !== "header") return undefined;
  const base = baseType(p.type);
  const value = () => {
    switch (p.wireName.toLowerCase()) {
      case "repeatability-request-id":
        if (base.uuid === "kotlin") return "Uuid.random()";
        if (base.uuid === "java") return "java.util.UUID.randomUUID()";
        return base.text.replace(/\?$/, "") === "String" ? "java.util.UUID.randomUUID().toString()" : undefined;
      case "repeatability-first-sent":
        if (!isInstant(base)) return undefined;
        return base.imports.includes("java.time.Instant")
          ? "java.time.Instant.now()"
          : "kotlin.time.Clock.System.now()";
      default:
        return undefined;
    }
  };
  const fill = value();
  return fill && wrapped(p.type, fill);
}

function unique(base: string, op: KtOperation): string {
  const taken = new Set([...op.params.map((p) => p.name), ...(op.body ? [op.body.name] : [])]);
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
  return name;
}

function isMergePatch(body: KtBody): boolean {
  return (
    body.kind === "single" &&
    !body.rawStream &&
    !body.jsonLines &&
    !body.type.xml &&
    MERGE_PATCH.test(body.contentType) &&
    !["ByteArray", "String"].includes(body.type.text.replace(/\?$/, ""))
  );
}

const REPEATABILITY = new Set(["repeatability-request-id", "repeatability-first-sent"]);
const MERGE_PATCH = /^application\/merge-patch\+json\s*(;|$)/i;

/** features.request-helpers: an operation with its conditions, filled parameters and merge-patch nulls; `gap` reports what gets none. */
export function withRequestHelpers(op: KtOperation, gap: HelperGap): HelpedOperation {
  const params = op.params.map((p): FilledParam => {
    const fill = fillOf(p);
    if (fill) return { ...p, fill, optional: false, type: { ...p.type, text: plainType(p), nullable: false } };
    const wire = p.wireName.toLowerCase();
    if (p.location === "header" && (REPEATABILITY.has(wire) || (CONDITIONS[wire] && !conditionField(p)))) {
      gap(`the header '${p.wireName}' of '${op.id}': type ${p.type.text} cannot be filled in`);
    }
    return p;
  });
  const conditions = params.flatMap((p): ConditionParam[] => {
    const field = conditionField(p);
    return field ? [{ field, param: p.name, required: !p.optional, value: (expr) => wrapped(p.type, expr) }] : [];
  });
  if (
    op.body &&
    !isMergePatch(op.body) &&
    (op.body.contentTypes ?? [op.body.contentType]).some((t) => MERGE_PATCH.test(t))
  ) {
    gap(
      `the body of '${op.id}': properties can only be set to null in a JSON object sent as application/merge-patch+json`,
    );
  }
  const body: MergePatchBody | undefined =
    op.body && isMergePatch(op.body) ? { ...op.body, mergePatch: unique("nullProperties", op) } : op.body;
  return {
    ...op,
    params,
    ...(body ? { body } : {}),
    ...(conditions.length > 0
      ? {
          conditions: {
            name: unique("conditions", op),
            params: conditions,
            undeclared: Object.values(CONDITIONS).filter((f) => !conditions.some((c) => c.field === f)),
          },
        }
      : {}),
  };
}

/** Statements setting a merge-patch body. */
export function mergePatchLines(body: MergePatchBody, httpRef: string): string[] {
  const serializer = serializerExpr({ ...body.type, text: body.type.text.replace(/\?$/, ""), nullable: false });
  const json = (value: string) =>
    `${httpRef}.apiJson.encodeToJsonElement(${serializer ? `${serializer}, ` : ""}${value})`;
  const element = body.optional ? `${body.name}?.let { ${json("it")} }` : json(body.name);
  return [`setBody(mergePatch(${element}, ${body.mergePatch}))`];
}

export function mergePatchImports(op: KtOperation): string[] {
  return op.body && mergePatchOf(op.body)
    ? ["kotlinx.serialization.json.encodeToJsonElement", ...serializerImports(op.body.type)]
    : [];
}
