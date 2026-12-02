import { describe, expect, it } from "vitest";
import { nextjs } from "./tester.js";
import { typecheck } from "./typecheck.js";

const spec = `
  @service namespace Directory;
  model Member { id: string; email: string }
  @error model Problem { @statusCode _: 404; message: string }
  @route("/members") interface Members {
    @get read(@path id: string): Member | Problem;
    @get list(@query ids?: string[]): Member[];
    @post create(@body member: Member): Member;
    @delete remove(@path id: string): void;
  }
`;

const ZOD = { features: { zod: true } };

describe("features.opentelemetry", () => {
  it("is off by default: no @opentelemetry/api import or tracedFetch", async () => {
    for (const style of [{}, { "client-style": "flat" }]) {
      const { outputs } = await nextjs(style, ZOD).compile(spec);
      const all = Object.values(outputs).join("\n");
      expect(all).not.toContain("@opentelemetry/api");
      expect(all).not.toContain("tracedFetch");
      expect(all).not.toContain("route");
    }
  });

  it("grouped: request() sends through tracedFetch, each RequestSpec carries the route template", async () => {
    const { outputs } = await nextjs({ features: { opentelemetry: true } }, ZOD).compile(spec);
    const core = outputs["client/core.ts"];
    expect(core).toContain('import { SpanKind, SpanStatusCode, context, propagation, trace } from "@opentelemetry/api";');
    expect(core).toContain("  route?: string;");
    expect(core).toContain("return tracedFetch(config.fetch ?? fetch, url, init, headers, spec.route);");
    expect(core).toContain("kind: SpanKind.CLIENT");
    expect(core).toContain("propagation.inject(active, headers,");
    const group = outputs["client/members.ts"];
    expect(group).toContain('route: "/members/{id}",');
    expect(group).toContain('route: "/members",');
    expect(typecheck(outputs, { exactOptionalPropertyTypes: true, types: ["node"] })).toBe("");
  });

  it("flat: request() takes the route after the path and sends through tracedFetch", async () => {
    const { outputs } = await nextjs({ "client-style": "flat", features: { opentelemetry: true } }, ZOD).compile(spec);
    const client = outputs["client.ts"];
    expect(client).toContain('import { SpanKind, SpanStatusCode, context, propagation, trace } from "@opentelemetry/api";');
    expect(client).toContain('return this.send("GET", `/members/${encodeURIComponent(String(id))}`, "/members/{id}", undefined, init);');
    expect(client).toContain('await this.request("DELETE", `/members/${encodeURIComponent(String(id))}`, "/members/{id}", undefined, init);');
    expect(client).toContain('await this.request("DELETE", \`/members/\${encodeURIComponent(String(id))}\`, "/members/{id}", undefined, init);');
    expect(client).toContain("private async request(method: string, path: string, route: string | undefined, body?: unknown,");
    expect(client).toContain("await tracedFetch(this.doFetch, ");
    expect(client).toContain("}, headers, route);");
    expect(typecheck(outputs, { exactOptionalPropertyTypes: true, types: ["node"] })).toBe("");
  });

  it("type-checks with paging next links, auth retries and Server Actions", async () => {
    const paged = `
      @service namespace Shop;
      @useAuth(BearerAuth)
      @route("/items") interface Items {
        @list @get list(@query @continuationToken token?: string): { @pageItems items: string[]; @nextLink next?: url };
      }
    `;
    for (const style of [{}, { "client-style": "flat" }]) {
      const { outputs } = await nextjs({ ...style, features: { opentelemetry: true } }, ZOD).compile(paged);
      expect(Object.values(outputs).join("\n")).toContain('"/items"');
      expect(typecheck(outputs, { exactOptionalPropertyTypes: true, types: ["node"] })).toBe("");
    }
  });
});
