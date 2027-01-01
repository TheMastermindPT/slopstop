import { configDefaults, defineConfig } from "vitest/config";
import { sealClaudeSearch } from "./tests/integration/sealed-claude-search.js";
import { nativeLongIntegrationFiles } from "./vitest.native-long-files.js";
import { registrationIntegrationFiles } from "./vitest.registration-files.js";
import { errorEqualitySetup } from "./vitest.setup-files.js";
import { trace94TestOptions } from "./vitest.trace-94.js";

// No test may reach the person's own Claude.
sealClaudeSearch();

export default defineConfig({
  root: import.meta.dirname,
  test: {
    name: "harness-integration",
    environment: "node",
    include: [
      "tests/integration/**/*.test.ts",
      "tests/integration/effect-gate-real-compiler.integration.test.mjs",
      "tests/integration/gate-entry-alias.integration.test.mjs",
    ],
    exclude: [
      ...configDefaults.exclude,
      ...registrationIntegrationFiles,
      ...nativeLongIntegrationFiles,
    ],
    testTimeout: 15_000,
    maxWorkers: "50%",
    sequence: { groupOrder: 0 },
    ...trace94TestOptions,
    setupFiles: [errorEqualitySetup, ...(trace94TestOptions.setupFiles ?? [])],
  },
});
