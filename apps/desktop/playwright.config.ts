import { defineConfig } from "@playwright/test";
import { sealedClaudeSearch } from "./tests/e2e/sealed-environment.js";

// No journey may reach the person's own Claude. This runs before any journey, in every worker,
// so an app started by a path gets it too.
Object.assign(process.env, sealedClaudeSearch(process.env));

export default defineConfig({
  testDir: "tests/e2e",
  // A Vitest unit test of the packaged-smoke load-order guard (vitest.main.config.ts).
  testIgnore: ["package-smoke-load-order.test.mjs"],
  fullyParallel: false,
  workers: 1,
  timeout: 20_000,
  expect: {
    timeout: 8_000,
  },
  reporter: process.env["CI"] ? "github" : "list",
  use: {
    trace: "retain-on-failure",
  },
});
