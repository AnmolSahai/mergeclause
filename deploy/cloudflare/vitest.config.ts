import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const moduleShim = fileURLToPath(new URL("./shims/node-module.ts", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "node:module": moduleShim,
    },
  },
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          MERGECLAUSE_TOKEN: "test-token",
          WORKERS_PAID_CPU: "true",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/hosted.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
