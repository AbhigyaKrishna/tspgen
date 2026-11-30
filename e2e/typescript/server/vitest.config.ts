import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: import.meta.dirname,
  resolve: {
    alias: {
      "server-only": fileURLToPath(
        new URL("../client/test/server-only-stub.ts", import.meta.url),
      ),
    },
  },
  test: { include: ["test/**/*.test.ts"], testTimeout: 20000 },
});
