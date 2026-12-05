import { lineComments } from "@abhigyakrishna/tspgen-core";
import type { TsDecl, TsEnum, TsInterface, TsProperty, TsResultVariant } from "./transform/model.js";

/** Helpers exposed to templates as `it.h`. */
export const tsHelpers = {
  /** `text` as `//` line comments (header text). */
  lineComment(text: string): string {
    return lineComments(text, "//");
  },
  /** JSDoc block (with trailing newline) or "" when there is nothing to document. */
  jsdoc(docs?: string, indent = "", deprecated?: string, defaultDoc?: string, extra: readonly string[] = []): string {
    const sanitize = (text: string) => text.replaceAll("*/", "* /").replaceAll(/\r\n|\r|\n|\u2028|\u2029/g, "\n");
    const lines = [
      ...(docs ? sanitize(docs).split("\n") : []),
      ...(deprecated ? sanitize(`@deprecated ${deprecated}`).split("\n") : []),
      ...(defaultDoc !== undefined ? sanitize(`@default ${defaultDoc}`).split("\n") : []),
      ...extra.flatMap((line) => sanitize(line).split("\n")),
    ];
    if (lines.length === 0) return "";
    return `${indent}/**\n${lines.map((l) => `${indent} *${l ? ` ${l}` : ""}`).join("\n")}\n${indent} */\n`;
  },
  literal(value: string | number | boolean): string {
    return typeof value === "string" ? JSON.stringify(value) : String(value);
  },
  str(value: string): string {
    return JSON.stringify(value);
  },
  /** `// ── Title ───…` padded to 80 columns (including `indent`). */
  banner(title: string, indent = ""): string {
    const safe = title.replaceAll(/[\r\n\u2028\u2029]+/g, " ");
    const head = `${indent}// ── ${safe} `;
    return head + "─".repeat(Math.max(3, 80 - head.length));
  },
  /** The enum's declaration per `style`: literal union, tuple + derived type, or TypeScript enum (+ tuple). */
  enumType(d: TsEnum): string {
    const literals = d.members.map((m) => tsHelpers.literal(m.value));
    const tuple = d.values ? `export const ${d.values} = [${literals.join(", ")}] as const;` : "";
    if (d.style === "enum") {
      const members = d.members.map(
        (m) => `${tsHelpers.jsdoc(m.docs, "  ", m.deprecated)}  ${m.name} = ${tsHelpers.literal(m.value)},`,
      );
      return `export enum ${d.name} {\n${members.join("\n")}\n}${tuple ? `\n\n${tuple}` : ""}`;
    }
    const open = tsHelpers.openTypes(d);
    return tuple
      ? `${tuple}\n\nexport type ${d.name} = (typeof ${d.values})[number]${open};`
      : `export type ${d.name} = ${literals.length > 0 ? literals.join(" | ") : "never"}${open};`;
  },
  /** ` | (string & {})` / ` | (number & {})` widening an open enum (`features.enum-unknown`), else "". */
  openTypes(d: TsEnum): string {
    if (!d.open) return "";
    const kinds = new Set(d.members.map((m) => typeof m.value));
    return [...kinds]
      .toSorted()
      .map((k) => ` | (${k} & {})`)
      .join("");
  },
  /** zod schema of an enum: the enum object or const-array tuple when there is one, else the literal values. */
  enumSchema(d: TsEnum): string {
    const closed = tsHelpers.closedEnumSchema(d);
    if (!d.open || d.members.length === 0) return closed;
    const kinds = [...new Set(d.members.map((m) => typeof m.value))]
      .toSorted()
      .map((k) => (k === "string" ? "z.string()" : "z.number()"));
    return `z.union([${closed}, ${kinds.join(", ")}])`;
  },
  closedEnumSchema(d: TsEnum): string {
    if (d.members.length === 0) return "z.never()";
    const strings = d.members.every((m) => typeof m.value === "string");
    if (d.style === "enum") return `z.enum(${d.name})`;
    if (strings && d.style === "const-array" && d.values) return `z.enum(${d.values})`;
    const literals = d.members.map((m) => tsHelpers.literal(m.value));
    return strings
      ? `z.enum([${literals.join(", ")}])`
      : `z.union([${literals.map((l) => `z.literal(${l})`).join(", ")}])`;
  },
  /** Effect schema expression for a declaration; named references suspend to support cycles. */
  effectSchema(d: TsDecl): string {
    if (d.kind === "alias") return d.type.effectSchema!;
    if (d.kind === "enum") {
      if (d.members.length === 0) return "Schema.Never";
      if (d.style === "enum") return `Schema.Enum(${d.name})`;
      const literals = `Schema.Literals([${d.members.map((m) => tsHelpers.literal(m.value)).join(", ")}])`;
      if (!d.open) return literals;
      const kinds = [...new Set(d.members.map((m) => typeof m.value))]
        .toSorted()
        .map((k) => (k === "string" ? "Schema.String" : "Schema.Finite"));
      return `Schema.Union([${literals}, ${kinds.join(", ")}]) as unknown as Schema.Codec<${d.name}, unknown>`;
    }
    const fields = d.properties.map((p) => {
      const schema = p.defaultValue
        ? `${p.type.effectSchema}.pipe(Schema.withDecodingDefaultKey(Effect.succeed(${p.defaultValue})))`
        : p.optional
          ? `Schema.optionalKey(${p.type.effectSchema})`
          : p.type.effectSchema;
      return `${p.key}: ${p.readonly ? schema : `Schema.mutableKey(${schema})`}`;
    });
    const indent = d.typeParameters?.length ? "  " : "";
    const struct = `Schema.Struct({\n${fields.map((field) => `${indent}  ${field},`).join("\n")}\n${indent}})`;
    const exact = tsHelpers.exactArgs(d);
    const schema = exact && !d.extends.length && !d.additional ? `exactKeysEffect(${struct}, ${exact})` : struct;
    // External supertypes have no runtime schema, matching the Zod schema's opaque extension.
    if (!d.extends.length && !d.additional) return schema;
    const typeParameters = d.typeParameters?.length ? `<${d.typeParameters.join(", ")}>` : "";
    // Declared keys keep their own schemas: the additional-properties record covers only the other keys.
    const declared = JSON.stringify(d.properties.map((p) => p.wireName));
    const key =
      d.additional && d.properties.length > 0
        ? `Schema.String.check(Schema.makeFilter((key: string) => !${declared}.includes(key)))`
        : "Schema.String";
    const rest = d.additional ? `Schema.mutableKey(${d.additional.effectSchema})` : "Schema.Unknown";
    const withRest = `Schema.StructWithRest(${schema}, [Schema.Record(${key}, ${rest})])`;
    return `${exact ? `exactKeysEffect(${withRest}, ${exact})` : withRest} as unknown as Schema.Codec<${d.name}${typeParameters}, unknown>`;
  },
  /**
   * `exactKeys` arguments of an interface whose properties may hold exact numbers (`big-numbers`): their wire names,
   * or `"*"` (minus the other declared keys) when the additional properties may; undefined when none may.
   */
  exactArgs(d: TsInterface): string | undefined {
    if (d.additional?.exact) {
      const except = d.properties.filter((p) => !p.type.exact).map((p) => p.wireName);
      return except.length ? `"*", ${JSON.stringify(except)}` : '"*"';
    }
    const keys = d.properties.filter((p) => p.type.exact).map((p) => p.wireName);
    return keys.length ? JSON.stringify(keys) : undefined;
  },
  /** A property's zod schema: `.default(…)` (features.defaults), `.exactOptional()`, or as is. */
  zodProperty(p: TsProperty): string {
    if (p.defaultValue) return `${p.type.schema}.default(() => (${p.defaultValue}))`;
    return p.optional ? `${p.type.schema}.exactOptional()` : p.type.schema;
  },
  /**
   * Value type of an interface's index signature: the additional-properties type, widened by every declared
   * property's type (TypeScript checks declared properties against the indexer), plus `undefined` for optional ones.
   */
  indexType(d: TsInterface): string {
    const additional = d.additional!.text;
    if (additional === "unknown") return additional;
    const texts = new Set([additional, ...d.properties.map((p) => p.type.text)]);
    if (d.properties.some((p) => p.optional)) texts.add("undefined");
    return [...texts].map((t) => (/ \| | & |^\{/.test(t) && texts.size > 1 ? `(${t})` : t)).join(" | ");
  },
  /** `{ status: 201; body: Pet; headers: { location: string } }` */
  resultVariant(v: TsResultVariant): string {
    const fields = [`status: ${v.status ?? "number"}`];
    if (v.body) fields.push(`body: ${v.body.text}`);
    if (v.headers.length > 0) {
      fields.push(
        `headers: { ${v.headers.map((h) => `${h.name}${h.optional ? "?" : ""}: ${h.type.text}`).join("; ")} }`,
      );
    }
    return `{ ${fields.join("; ")} }`;
  },
};
