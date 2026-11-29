import { afterAll, describe, expect, it } from "vitest";
import { emitter } from "./tester.js";
import { cleanup, tsc } from "./tsc.js";

afterAll(cleanup);

const source = `
  @service namespace S;
  model User {
    @visibility(Lifecycle.Read) id: string;
    @visibility(Lifecycle.Create) password: string;
    name: string;
    nested?: User;
  }
  @route("/users") interface Users {
    @get read(): User;
    @post create(@body body: User): User;
    @patch update(@body body: User): User;
  }
`;

describe("TypeScript lifecycle payloads (features.lifecycle-models)", () => {
  it("keeps one shape by default", async () => {
    const { outputs } = await emitter().compile(source);
    expect(outputs["models/User.ts"]).toContain("password: string;");
    expect(outputs["models/UserCreate.ts"]).toBeUndefined();
  });

  it("separates read/create/update shapes with recursive references", async () => {
    const { outputs } = await emitter({ features: { "lifecycle-models": true, zod: true } }).compile(source);
    const read = outputs["models/User.ts"];
    expect(read).toContain("id: string;");
    expect(read).not.toContain("password");
    const created = outputs["models/UserCreate.ts"];
    expect(created).toContain("password: string;");
    expect(created).not.toContain("id: string");
    expect(created).toContain("nested?: UserCreate;");
    const updated = outputs["models/UserUpdate.ts"];
    expect(updated).toContain("name: string;");
    expect(updated).not.toContain("password");
    expect(tsc(outputs, { exactOptionalPropertyTypes: true })).toBe("");
  });
});
