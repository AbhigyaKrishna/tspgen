import type { GoHTTPOperation, GoOperation } from "@abhigyakrishna/tspgen-go";

type Param = GoHTTPOperation["params"][number];

const CONDITIONS: Record<string, { name: string; date: boolean; what: string }> = {
  "if-match": { name: "WithIfMatch", date: false, what: 'the resource\'s ETag is one of etags (as received, or "*")' },
  "if-none-match": {
    name: "WithIfNoneMatch",
    date: false,
    what: 'the resource\'s ETag is none of etags (as received, or "*")',
  },
  "if-modified-since": { name: "WithIfModifiedSince", date: true, what: "the resource changed after date" },
  "if-unmodified-since": { name: "WithIfUnmodifiedSince", date: true, what: "the resource did not change after date" },
};

/** Go expression for a time's text in a date header, by the header's declared encoding. */
function dateText(source: GoOperation, param: Param, time: string): string | undefined {
  let type = source.params.find((item) => item.location === "header" && item.wireName === param.wireName)?.type;
  if (type?.kind === "nullable") type = type.of;
  if (type?.kind !== "scalar") return undefined;
  const encoding = type.wireEncoding?.name ?? type.custom?.wireEncoding?.name;
  if (type.name === "utcDateTime" || type.name === "offsetDateTime") {
    if (encoding === "unixTimestamp") return `strconv.FormatInt(${time}.Unix(), 10)`;
    if (encoding === "rfc3339") return `${time}.UTC().Format(time.RFC3339)`;
  } else if (type.name !== "string") {
    return undefined;
  }
  return `${time}.UTC().Format(http.TimeFormat)`;
}

function headers(op: GoHTTPOperation): Param[] {
  return op.params.filter((param) => param.location === "header" && !param.literal && param.codec !== "json");
}

/** Methods of the request struct setting its declared conditional headers. */
export function conditionMethods(source: GoOperation, op: GoHTTPOperation): string[] {
  return headers(op).flatMap((param) => {
    const condition = CONDITIONS[param.wireName.toLowerCase()];
    const field = op.request.fields.find((item) => item.name === param.field);
    const text = condition?.date ? dateText(source, param, "date") : undefined;
    if (!condition || !field || (condition.date && (text === undefined || param.codec !== "text"))) return [];
    const open = (parameters: string) => [
      `// ${condition.name} returns the request, sent only if ${condition.what}.`,
      `func (request ${op.request.name}) ${condition.name}(${parameters}) ${op.request.name} {`,
      `var value ${field.type}`,
    ];
    const close = [`request.${param.field} = value`, "return request", "}", ""];
    if (condition.date) return [...open("date time.Time"), `_ = models.DecodeParameter(${text}, &value)`, ...close];
    const decode =
      param.codec === "list"
        ? '_ = models.DecodeParameterValues(etags, &value, true, ",")'
        : '_ = models.DecodeParameter(strings.Join(etags, ", "), &value)';
    return [...open("etags ...string"), decode, ...close];
  });
}

/** Statements filling Repeatability headers the caller left out; they run once, so retries send the same values. */
export function repeatabilityLines(source: GoOperation, op: GoHTTPOperation): string[] {
  return headers(op)
    .filter((param) => param.codec === "text")
    .flatMap((param) => {
      const name = param.wireName.toLowerCase();
      const text =
        name === "repeatability-request-id"
          ? "newRepeatabilityID()"
          : name === "repeatability-first-sent"
            ? dateText(source, param, "time.Now()")
            : undefined;
      if (!text) return [];
      return [
        `if reflect.ValueOf(request.${param.field}).IsZero() {`,
        `if err = models.DecodeParameter(${text}, &request.${param.field}); err != nil {`,
        "return",
        "}",
        "}",
      ];
    });
}

export function usesRepeatability(op: GoOperation): boolean {
  return op.params.some(
    (param) =>
      param.location === "header" &&
      param.wireName.toLowerCase() === "repeatability-request-id" &&
      param.type.kind !== "literal",
  );
}

/** Whether a JSON body is a merge patch, whose null properties are deletions. */
export function mergePatch(contentType: string | undefined): boolean {
  return contentType?.split(";")[0]!.trim().toLowerCase() === "application/merge-patch+json";
}

export const NULL_PROPERTIES = {
  name: "NullProperties",
  type: "[]string",
  docs: [
    'NullProperties names properties sent as null, which a merge patch deletes: JSON Pointers such as "/nickname" or "/address/city".',
  ],
};
