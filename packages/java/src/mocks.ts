import type { FileSpec, OperationIR } from "@abhigyakrishna/tspgen-core";
import { NoTarget, type Program } from "@typespec/compiler";
import { reportDiagnostic } from "./lib.js";
import { javaString } from "./naming.js";
import { NoSample, Samples } from "./samples.js";
import type { JavaGroup, JavaIR, JavaOperation } from "./transform/index.js";

export interface MockOpPlan {
  op: JavaOperation;
  /** Java statement body for the mock method. */
  bodyCode: string;
}

/** Builds mock service classes (`Mock<Group>Service.java`) and `MockAuthenticator.java` for a server target. */
export function mockFiles(
  ir: JavaIR,
  pkg: { name: string; path: string },
  program: Program,
  wsSessionType = "java.lang.Object",
): FileSpec[] {
  const samples = new Samples(ir.api);
  const rawOps = new Map<string, OperationIR>();
  for (const s of ir.api.services) {
    for (const g of s.groups) {
      for (const op of g.operations) rawOps.set(op.id, op);
    }
  }

  const rt = ir.runtimePackage;
  const groups = ir.services.flatMap((s) => s.groups);
  const mockServerName = ir.services.length === 1 ? `${ir.services[0]!.name}MockServer` : "ApiMockServer";
  const files: FileSpec[] = [
    {
      path: `${pkg.path}/MockAuthenticator.java`,
      template: "java/file",
      data: { body: "java/server/mock-authenticator", packageName: pkg.name, ir },
    },
    {
      path: `${pkg.path}/${mockServerName}.java`,
      template: "java/file",
      data: { body: "java/server/mock-server", packageName: pkg.name, ir, groups, mockServerName },
    },
  ];

  for (const service of ir.services) {
    for (const group of service.groups) {
      const plans: MockOpPlan[] = group.operations.map((op) => ({
        op,
        bodyCode: mockBody(op, rawOps.get(op.id), samples, ir, rt, program),
      }));
      files.push({
        path: `${pkg.path}/Mock${group.name}Service.java`,
        template: "java/file",
        data: {
          body: "java/server/mock-service",
          packageName: pkg.name,
          ir,
          group,
          plans,
          wsSessionType,
        },
      });
    }
  }
  return files;
}

function mockBody(
  op: JavaOperation,
  rawOp: OperationIR | undefined,
  samples: Samples,
  ir: JavaIR,
  rt: string,
  program: Program,
): string {
  if (op.webSocket) return "// No-op mock WebSocket handler";
  const successes = op.responses.filter((r) => !r.isError);
  const first = successes[0];
  const rawSuccess = rawOp?.responses.find((r) => !r.isError);

  const notImplemented = (reason: string) => {
    reportDiagnostic(program, { code: "unsupported-mock", format: { id: op.id, reason }, target: NoTarget });
    return `throw new ${rt}.ApiException(501, "Mock not implemented: " + ${javaString(reason)});`;
  };

  if (!first || !first.body) {
    if (op.reply) {
      return `return new ${rt}.Reply<${op.successType}>(null, ${op.defaultStatus}, java.util.Collections.emptyMap());`;
    }
    if (op.successType === "java.lang.Void") return "return;";
    return "return null;";
  }

  const b = first.body;
  try {
    let expr: string;
    if (b.kind === "sse") {
      if (b.events?.length) {
        const ev = b.events[0]!;
        const rawEv = rawSuccess?.body?.stream?.events?.[0];
        const sample = ev.kind === "text"
          ? javaString("sample")
          : `${rt}.ModelJson.fromJson(${javaString(rawEv ? samples.json(rawEv.payload) : "{}")}, ${ev.codecExpr})`;
        expr = `java.util.Collections.singletonList(new ${rt}.SseEvent<>(${sample}, ${javaString(ev.name)}, "1", null))`;
      } else {
        expr = `java.util.Collections.singletonList(new ${rt}.SseEvent<java.lang.String>("sample", "message", "1", null))`;
      }
      return op.reply
        ? `return new ${rt}.Reply<${op.successType}>(${expr}, ${op.defaultStatus}, java.util.Collections.emptyMap());`
        : `return ${expr};`;
    }
    if (b.kind === "jsonl") {
      const json = rawSuccess?.body?.jsonLines ? samples.json(rawSuccess.body.jsonLines) : "{}";
      const elem = `${rt}.ModelJson.fromJson(${javaString(json)}, ${b.codecExpr})`;
      return op.reply
        ? `return new ${rt}.Reply<${op.successType}>(java.util.Collections.singletonList(${elem}), ${op.defaultStatus}, java.util.Collections.emptyMap());`
        : `return java.util.Collections.singletonList(${elem});`;
    }
    if (b.kind === "raw-bytes") {
      expr = `java.util.Collections.singletonList("sample".getBytes(java.nio.charset.StandardCharsets.UTF_8))`;
      return `return ${expr};`;
    }
    if (b.kind === "raw-text") {
      expr = `java.util.Collections.singletonList("sample")`;
      return `return ${expr};`;
    }
    if (b.kind === "file") {
      expr = `new ${rt}.ApiFile("sample".getBytes(java.nio.charset.StandardCharsets.UTF_8), "sample.bin", ${javaString(b.contentType)})`;
    } else if (b.kind === "bytes") {
      expr = `"sample".getBytes(java.nio.charset.StandardCharsets.UTF_8)`;
    } else if (b.kind === "multipart" && b.form) {
      const setters = b.form.parts
        .map((p) => {
          const val = p.kind === "file"
            ? `new ${rt}.ApiFile("sample".getBytes(java.nio.charset.StandardCharsets.UTF_8), "sample.bin", "application/octet-stream")`
            : p.kind === "text"
              ? `${rt}.ModelJson.fromJson("\\"sample\\"", ${p.codecExpr})`
              : `${rt}.ModelJson.fromJson("{}", ${p.codecExpr})`;
          return `.${p.field}(${p.multi ? `java.util.Collections.singletonList(${val})` : val})`;
        })
        .join("");
      expr = `${b.form.fqn}.builder()${setters}.build()`;
    } else if (b.kind === "text") {
      const json = rawSuccess?.body ? samples.json(rawSuccess.body.type) : '"sample"';
      expr = `${rt}.ModelJson.fromJson(${javaString(json)}, ${b.codecExpr})`;
    } else {
      const json = rawSuccess?.body ? samples.json(rawSuccess.body.type) : "{}";
      expr = `${rt}.ModelJson.fromJson(${javaString(json)}, ${b.codecExpr})`;
    }

    if (op.reply) {
      return `return new ${rt}.Reply<${op.successType}>(${expr}, ${op.defaultStatus}, java.util.Collections.emptyMap());`;
    }
    return `return ${expr};`;
  } catch (error) {
    if (error instanceof NoSample) return notImplemented(error.message);
    throw error;
  }
}
