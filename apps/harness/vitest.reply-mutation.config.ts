import { defineConfig } from "vitest/config";
import { sealClaudeSearch } from "./tests/integration/sealed-claude-search.js";
import { errorEqualitySetup, noProcessesSetup } from "./vitest.setup-files.js";

// A changed search for Claude's program must not find the person's own.
sealClaudeSearch();

// The reply owner and the session it follows. The files that start and end real processes
// (`claude-cli-process.ts`, `windows-process-tree.ts`) are left out of the mutated ones: a changed
// one could end a process that is not ours, or leave one behind.
export default defineConfig({
  test: {
    name: "reply-mutation",
    environment: "node",
    setupFiles: [errorEqualitySetup, noProcessesSetup],
    testTimeout: 15_000,
    include: [
      "apps/harness/src/execution/*.test.ts",
      "apps/harness/tests/integration/claude-seal.integration.test.ts",
      "apps/harness/tests/integration/reply-reads.integration.test.ts",
      "apps/harness/tests/integration/reply-runtime*.integration.test.ts",
    ],
  },
});
