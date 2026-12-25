import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { decodeStrict, ProjectIdSchema, RegisteredProjectSchema } from "@slopstop/protocol";
import { Schema } from "effect";

/**
 * Runs one env-gated harness seed file in a vitest subprocess, so the E2E reaches harness
 * fixtures only through their own test runner. The seed writes under `userData`.
 */
export function runHarnessSeed(
  testFile: string,
  envName: string,
  userData: string,
  extraEnv: Readonly<Record<string, string>> = {},
): void {
  const require = createRequire(import.meta.url);
  const repo = path.resolve(import.meta.dirname, "../../../..");
  const vitest = path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");
  execFileSync(
    process.execPath,
    [vitest, "run", "--config", "apps/harness/vitest.integration.config.ts", testFile],
    {
      cwd: repo,
      env: { ...process.env, ...extraEnv, [envName]: userData },
      timeout: 120000,
      stdio: "pipe",
    },
  );
}

/** The steps a seed wrote as it went, each with the time it started, or why they can't be read. */
const seedSteps = (userData: string) =>
  readFile(path.join(userData, "seed-steps.log"), "utf8").catch(
    (error: unknown) => `No steps to read: ${String(error)}`,
  );

/**
 * Registers one seed repository per folder name in `names` through the harness. A seed that fails
 * or is cut says which steps it had started: the last one is where it stopped.
 */
export async function seedProjectsNamed(userData: string, names: readonly string[]) {
  try {
    runHarnessSeed("project-entry-ui-seed.integration.test.ts", "PC_UI_USER_DATA", userData, {
      PC_UI_REPOSITORY_NAMES: names.join(","),
    });
  } catch (cause) {
    throw new Error(`The seed failed. ${String(cause)}\nIts steps:\n${await seedSteps(userData)}`, {
      cause,
    });
  }
  return decodeStrict(
    Schema.Array(RegisteredProjectSchema),
    JSON.parse(await readFile(path.join(userData, "fixture-projects.json"), "utf8")),
  );
}

/** Registers the two seed repositories (repository-a, repository-b) through the harness. */
export async function seedTwoProjects(userData: string) {
  const projects = await seedProjectsNamed(userData, ["repository-a", "repository-b"]);
  const first = projects[0];
  const second = projects[1];
  if (first === undefined || second === undefined) throw new Error("Seeded Projects missing");
  return [first, second] as const;
}

/**
 * Seeds the conversation journey: repository-a, repository-b rewound to generation three, and a
 * generation-three Project without a repository. Returns the latter's short identity, and the
 * identities of the two generation-three Projects (repository-b, then the Project without a
 * repository), which upgrade when opened.
 */
export async function seedConversationJourney(userData: string) {
  const [, repositoryB] = await seedTwoProjects(userData);
  runHarnessSeed(
    "conversation-journey-ui-seed.integration.test.ts",
    "SLOPSTOP_CONVERSATION_JOURNEY_SEED",
    userData,
  );
  const { storageOnlyProjectId } = decodeStrict(
    Schema.Struct({ storageOnlyProjectId: ProjectIdSchema }),
    JSON.parse(await readFile(path.join(userData, "fixture-journey-projects.json"), "utf8")),
  );
  return {
    storageOnlyShort: storageOnlyProjectId.slice(0, 8),
    upgradedProjectIds: [repositoryB.projectId, storageOnlyProjectId] as const,
  };
}
