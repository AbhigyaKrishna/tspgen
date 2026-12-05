import { NoTarget, type Program } from "@typespec/compiler";
import type { FileSpec, OperationIR, PartIR, ResponseIR, TypeRef } from "@abhigyakrishna/tspgen-core";
import { reportDiagnostic } from "./lib.js";
import { pyString } from "./naming.js";
import { NoSample, Samples } from "./samples.js";
import { targetImports } from "./server.js";
import type { PyIR, PyOperation, PyResponse } from "./transform/index.js";

function value(annotation: string, json: string): string {
  return `_value(${annotation}, ${pyString(json)})`;
}

function file(contentType: string | undefined): string {
  const declared = contentType && !contentType.includes("*") ? `, ${pyString(contentType)}` : "";
  return `_api.File(b"sample", "sample.bin"${declared})`;
}

function partValue(part: PartIR, annotation: string, samples: Samples): string {
  const one = part.kind === "file" ? file(part.contentTypes[0]) : value(annotation, samples.json(part.type));
  return part.multi ? `[${one}]` : one;
}

function bodyValue(response: ResponseIR, py: PyResponse, samples: Samples): string {
  const body = py.body;
  const declared = response.body;
  if (!body || !declared) return "None";
  switch (body.kind) {
    case "bytes":
      return 'b"sample"';
    case "file":
      return file(body.contentType);
    case "raw-bytes":
      return 'iter([b"sample"])';
    case "raw-text":
      return 'iter(["sample"])';
    case "jsonl":
      return `iter([${value(body.annotation, samples.json(declared.jsonLines!))}])`;
    case "sse": {
      const index = Math.max(
        0,
        (body.events ?? []).findIndex((e) => !e.terminal),
      );
      const event = body.events?.[index];
      if (!event) return 'iter([_api.SseEvent("sample")])';
      const payload = declared.stream?.events?.[index]?.payload as TypeRef;
      return `iter([_api.SseEvent(${value(event.annotation, samples.json(payload))}, ${pyString(event.name)})])`;
    }
    case "multipart": {
      const parts = declared.multipart!.parts;
      const fields = body.form!.parts.map((p, i) => `${p.field}=${partValue(parts[i], p.qualified, samples)}`);
      return `${body.annotation}(${fields.join(", ")})`;
    }
    case "json":
    case "text":
    case "xml":
      return value(body.annotation, samples.json(declared.type));
  }
}

function result(op: PyOperation, ir: OperationIR, samples: Samples): string {
  const index = Math.max(
    0,
    op.responses.findIndex((r) => !r.isError && r.statusCodes === op.defaultStatus),
  );
  const py = op.responses[index];
  const response = ir.responses[index];
  if (!py || !response || py.isError) return "None";
  const body = bodyValue(response, py, samples);
  const headers = py.headers
    .filter((h) => !h.optional)
    .map((h) => {
      const declared = response.headers.find((x) => x.wireName === h.wireName)!;
      const sample: unknown = JSON.parse(samples.json(declared.type));
      return `${pyString(h.wireName)}: ${pyString(typeof sample === "string" ? sample : JSON.stringify(sample))}`;
    });
  return headers.length ? `_api.Reply(${body}, ${op.defaultStatus}, {${headers.join(", ")}})` : body;
}

/**
 * `mocks.py` (a mock of every service) and `__main__.py` (`entry` template) of a server package. Operations without a
 * schema-valid sample are reported (`unsupported-mock`) and answer 501.
 */
export function mockFiles(
  ir: PyIR,
  pkg: { name: string; path: string },
  program: Program,
  asyncMethods: boolean,
  entry: string,
): FileSpec[] {
  const samples = new Samples(ir.api);
  const operations = new Map(
    ir.api.services.flatMap((s) => s.groups.flatMap((g) => g.operations.map((op) => [op.id, op] as const))),
  );
  const groups = ir.services
    .flatMap((s) => s.groups)
    .map((g) => ({
      ...g,
      operations: g.operations.map((op) => {
        if (op.webSocket) return { op, value: undefined, webSocket: true };
        try {
          return { op, value: result(op, operations.get(op.id)!, samples), webSocket: false };
        } catch (error) {
          if (!(error instanceof NoSample)) throw error;
          reportDiagnostic(program, {
            code: "unsupported-mock",
            format: { id: op.id, reason: error.message },
            target: NoTarget,
          });
          return { op, value: undefined, webSocket: false };
        }
      }),
    }));
  return [
    {
      path: `${pkg.path}/mocks.py`,
      template: "python/file",
      data: { body: "python/server/mocks", groups, imports: targetImports(ir), async: asyncMethods },
    },
    { path: `${pkg.path}/__main__.py`, template: "python/file", data: { body: entry, packageName: pkg.name } },
  ];
}
