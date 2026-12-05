import { NoTarget } from "@typespec/compiler";
import type { PartIR, TargetContext } from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic } from "../lib.js";
import type { GoIR, GoOperation } from "../transform/model.js";
import type { GoServerOperation } from "./operations.js";
import { NoSample, Samples } from "./samples.js";

type Body = NonNullable<GoServerOperation["successes"][number]["body"]>;

const q = (value: string) => JSON.stringify(value);

class MockPlanner {
  private readonly samples: Samples;
  constructor(ir: GoIR) {
    this.samples = new Samples(ir);
  }

  private decode(call: string): string[] {
    return [`if err := ${call}; err != nil {`, "return nil, err", "}"];
  }

  private json(text: string, target: string, shape: string): string[] {
    return this.decode(`models.DecodeJSON([]byte(${q(text)}), &${target}, true, false, false, ${q(shape)})`);
  }

  private parts(form: NonNullable<Body["form"]>, parts: PartIR[], target: string): string[] {
    return form.parts.flatMap((part, index) => {
      const ref = parts[index].type;
      const field = `${target}.${part.field}`;
      if (part.kind === "file") {
        const file = '&File{Filename: "sample.bin", Contents: []byte("sample")}';
        return [`${field} = ${part.multi ? `${part.type}{${file}}` : file}`];
      }
      if (part.optional) return [];
      if (part.kind === "json") {
        const json = this.samples.json(ref);
        return part.multi ? this.json(`[${json}]`, field, `a${part.shape}`) : this.json(json, field, part.shape);
      }
      const text = this.samples.text(ref);
      return this.decode(
        part.multi
          ? `models.DecodeParameterValues([]string{${q(text)}}, &${field}, true, "")`
          : `models.DecodeParameter(${q(text)}, &${field})`,
      );
    });
  }

  private body(body: Body, op: GoOperation, index: number, target: string): string[] {
    const source = op.successes[index].body!;
    switch (body.kind) {
      case "json":
      case "xml":
        return this.json(this.samples.json(source.type), target, body.shape);
      case "text":
        return this.decode(`models.DecodeParameter(${q(this.samples.text(source.type))}, &${target})`);
      case "bytes":
        return [`${target} = []byte("sample")`];
      case "file":
        return [`${target} = &File{Filename: "sample.bin", Contents: []byte("sample")}`];
      case "multipart":
        return [`${target} = &${body.form!.name}{}`, ...this.parts(body.form!, source.parts ?? [], target)];
      case "raw-bytes":
      case "raw-text":
        return [`${target} = strings.NewReader("sample")`];
      // A nil iterator is an empty stream.
      case "sse":
      case "jsonl":
        return [];
    }
  }

  method(plan: GoServerOperation, op: GoOperation): string[] {
    if (plan.webSocket || !plan.responseType) return ["return nil"];
    const success = plan.successes[0];
    if (plan.simple) {
      return [`var result ${plan.responseType}`, ...this.body(success.body!, op, 0, "result"), "return result, nil"];
    }
    const lines = [`result := &${plan.response!.name}{StatusCode: ${success.defaultStatus}}`];
    for (const [index, header] of success.headers.entries()) {
      const ref = op.successes[0].response.headers[index].type;
      const target = `result.${header.field}`;
      try {
        if (header.codec === "json") lines.push(...this.json(this.samples.json(ref), target, header.shape));
        else if (header.codec === "list" && ref.kind === "array") {
          lines.push(
            ...this.decode(
              `models.DecodeParameterValues([]string{${q(this.samples.text(ref.of))}}, &${target}, true, "")`,
            ),
          );
        } else lines.push(...this.decode(`models.DecodeParameter(${q(this.samples.text(ref))}, &${target})`));
      } catch (error) {
        if (!(error instanceof NoSample) || !header.optional) throw error;
      }
    }
    if (success.body) lines.push(...this.body(success.body, op, 0, `result.${success.body.field}`));
    return [...lines, "return result, nil"];
  }
}

export interface GoMockMethod {
  name: string;
  parameters: string;
  results: string;
  lines: string[];
}

/** MockService methods; an operation without a sample answers 501, with a warning. */
export function mockMethods(
  plans: GoServerOperation[],
  operations: GoOperation[],
  ir: GoIR,
  ctx: TargetContext,
): GoMockMethod[] {
  const planner = new MockPlanner(ir);
  return plans
    .filter((plan) => plan.primary)
    .map((plan) => {
      const op = operations.find((item) => item.id === plan.id)!;
      const returns = plan.responseType ? "nil, " : "";
      let lines: string[];
      try {
        lines = planner.method(plan, op);
      } catch (error) {
        if (!(error instanceof NoSample)) throw error;
        reportDiagnostic(ctx.program, {
          code: "mock-sample",
          format: { id: op.id, reason: error.message },
          target: NoTarget,
        });
        lines = [`return ${returns}&HTTPError{StatusCode: http.StatusNotImplemented}`];
      }
      // Value results (string, time.Time, …) have no nil: return the variable's zero value with the error.
      const value = plan.responseType && plan.simple && !/^(\*|\[\]|map\[|func\(|io\.|any$)/.test(plan.responseType);
      if (value) {
        lines = lines.map((line) => (line === "return nil, err" ? "return result, err" : line));
        if (lines.length === 1)
          lines = [`var result ${plan.responseType}`, lines[0].replace("return nil,", "return result,")];
      }
      return {
        name: plan.name,
        parameters: plan.parameters.map((param) => `${param.name} ${param.type}`).join(", "),
        results: plan.responseType ? `(${plan.responseType}, error)` : "error",
        lines,
      };
    });
}
