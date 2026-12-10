import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const moduleShim = fileURLToPath(new URL("./shims/node-module.ts", import.meta.url));
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  resolve: {
    alias: {
      "node:module": moduleShim,
    },
  },
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      wrangler: { configPath: "./wrangler.hosted.jsonc" },
      miniflare: {
        bindings: {
          HOSTED_BILLING_SECRET: "test-billing-secret",
          WORKERS_PAID_CPU: "true",
          TEST_MIGRATIONS: JSON.stringify(migrations),
        },
      },
    }),
  ],
  test: {
    include: ["test/hosted.test.ts"],
    setupFiles: ["test/hosted-setup.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
