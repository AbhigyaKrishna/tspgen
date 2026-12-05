import {
  getDeprecationDetails,
  getDoc,
  getExamples,
  getOpExamples,
  getSummary,
  serializeValueAsJson,
  type Program,
  type Type,
} from "@typespec/compiler";
import type { DocInfo } from "./types.js";

export function docInfo(program: Program, type: Type): DocInfo {
  const info: DocInfo = {};
  const summary = getSummary(program, type);
  const doc = getDoc(program, type);
  const parts = [
    ...(summary && summary !== doc ? [summary] : []),
    ...(doc ? [doc] : []),
    ...exampleDocs(program, type),
  ];
  const docs = parts.join("\n\n");
  if (docs) info.docs = docs;
  const deprecated = getDeprecationDetails(program, type);
  if (deprecated) info.deprecated = deprecated.message;
  return info;
}

/** One paragraph per `@example` / `@opExample`, its values as JSON. */
function exampleDocs(program: Program, type: Type): string[] {
  const label = (title: string | undefined, description: string | undefined) =>
    ["Example", ...(title ? [` (${title})`] : []), ":", ...(description ? [` ${description}`] : [])].join("");
  if (type.kind === "Operation") {
    return getOpExamples(program, type).map((example) => {
      const lines = [label(example.title, example.description)];
      if (example.parameters)
        lines.push(`Parameters: ${JSON.stringify(serializeValueAsJson(program, example.parameters, type.parameters))}`);
      if (example.returnType)
        lines.push(`Returns: ${JSON.stringify(serializeValueAsJson(program, example.returnType, type.returnType))}`);
      return lines.join("\n");
    });
  }
  if (
    type.kind !== "Model" &&
    type.kind !== "Scalar" &&
    type.kind !== "Enum" &&
    type.kind !== "Union" &&
    type.kind !== "ModelProperty"
  )
    return [];
  return getExamples(program, type).map(
    (example) =>
      `${label(example.title, example.description)}\n${JSON.stringify(serializeValueAsJson(program, example.value, type))}`,
  );
}
