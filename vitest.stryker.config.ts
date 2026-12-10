import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "packages/core/test/stress-regressions.test.ts",
      "packages/core/test/tracked-change.test.ts",
      "packages/core/test/numbering.test.ts",
      "packages/core/test/pdf-columns.test.ts",
      "packages/core/test/fuzz-merge.test.ts",
      "packages/core/test/sentence-merge.test.ts",
      "packages/core/test/revision-plan.test.ts",
    ],
    testTimeout: 60_000,
  },
  resolve: {
    alias: {
      "mergeclause-core": fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url)),
      "mergeclause-mcp": fileURLToPath(new URL("./packages/mcp/src/index.ts", import.meta.url)),
    },
  },
});
