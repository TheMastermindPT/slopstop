import { rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { seedGenerationOneCanonical } from "./project-storage-historical-fixture.js";
import {
  brokenHealth,
  corruptHealth,
  healthyHealth,
  identityConflictHealth,
  migrationRequiredHealth,
  missingHealth,
  openRequest,
  recoveryRequiredHealth,
  unsupportedNewerHealth,
} from "./project-storage-open-fixture.js";
import {
  createTemporaryApplicationRoot,
  createUpgradeStorageOwner,
  projectStorageIntegrationTimeout,
} from "./project-storage-runtime-fixture.js";
import {
  createGenerationTwoProject,
  createUpgradedProject,
  rewindToGenerationFour,
  rewindToGenerationThree,
} from "./project-storage-upgrade-fixture.js";
import { createCurrentProject } from "./project-storage-upgrade-recovery-fixture.js";
import { activeDirectory, manifestOf, nextUpgrade } from "./runtime-name-fixture.js";

type Seed = (root: string) => Promise<void>;
type Json = Record<string, unknown>;

const otherId = "00000000-0000-4000-8000-0000000000e1";

const health = {
  healthy: healthyHealth,
  "migration-required": migrationRequiredHealth,
  "recovery-required": recoveryRequiredHealth,
  missing: missingHealth,
  corrupt: corruptHealth,
  broken: brokenHealth,
  "identity-conflict": identityConflictHealth,
  "unsupported-newer": unsupportedNewerHealth,
} as const;
type Health = keyof typeof health;

/** What an upgrade request answers for the row. */
const upgradeAnswers = {
  yes: { status: "upgraded" },
  no: { status: "refused", diagnostic: { code: "PROJECT_UPGRADE_NOT_ELIGIBLE" } },
  unsupported: { status: "refused", diagnostic: { code: "PROJECT_UPGRADE_UNSUPPORTED" } },
  "not required": { status: "not-required" },
} as const;

// The active generations the rows start from, each proven by its own seed.

const version3: Seed = async (root) => {
  await createCurrentProject({ root });
  expect(await manifestOf(activeDirectory(root))).toMatchObject({
    manifestVersion: 3,
    provenance: { kind: "initial-create" },
  });
};
const version3Upgraded: Seed = async (root) => {
  await createUpgradedProject({ root });
  expect(await manifestOf(activeDirectory(root))).toMatchObject({
    manifestVersion: 3,
    provenance: { kind: "staged-upgrade" },
  });
};
const version1: Seed = async (root) => {
  await createCurrentProject({ root });
  await rewindToGenerationFour({ generationDirectory: activeDirectory(root) });
};
const version2: Seed = async (root) => {
  await createUpgradedProject({ root });
  await rewindToGenerationFour({ generationDirectory: activeDirectory(root) });
};

/** Runs seeds one after the other. */
const after =
  (...seeds: readonly Seed[]): Seed =>
  async (root) => {
    for (const seed of seeds) await seed(root);
  };

/** Rewrites the active manifest's text, without any check. */
const manifest =
  (change: (manifest: Json) => Json): Seed =>
  async (root) => {
    const directory = activeDirectory(root);
    await writeFile(
      path.join(directory, "manifest.json"),
      JSON.stringify(change(await manifestOf(directory))),
    );
  };

const member = (source: Json, key: string) => source[key] as Json;

const runtimeText = (changes: Json) =>
  manifest((source) => ({ ...source, runtime: { ...member(source, "runtime"), ...changes } }));
const canonicalText = (changes: Json) =>
  manifest((source) => ({ ...source, canonical: { ...member(source, "canonical"), ...changes } }));

const asInitialCreate = (manifestVersion: number) =>
  manifest((source) => ({
    ...source,
    manifestVersion,
    provenance: {
      ...member(source, "provenance"),
      kind: "initial-create",
      sourceGenerationId: null,
      storageOperationId: null,
    },
    projectSequence: 0,
    runtimeWaterline: 0,
  }));

const asStagedUpgrade = (manifestVersion: number) =>
  manifest((source) => ({
    ...source,
    manifestVersion,
    provenance: {
      ...member(source, "provenance"),
      kind: "staged-upgrade",
      sourceGenerationId: otherId,
      storageOperationId: member(source, "provenance")["createRequestId"],
    },
  }));

const file =
  (name: string, contents = ""): Seed =>
  (root) =>
    writeFile(path.join(activeDirectory(root), name), contents);
const without =
  (name: string): Seed =>
  (root) =>
    rm(path.join(activeDirectory(root), name));
const renamed =
  (from: string, to: string): Seed =>
  (root) =>
    rename(path.join(activeDirectory(root), from), path.join(activeDirectory(root), to));

const sql =
  (name: string, statement: string): Seed =>
  async (root) => {
    const database = new DatabaseSync(path.join(activeDirectory(root), name));
    try {
      database.exec(statement);
    } finally {
      database.close();
    }
  };

const notADatabase = "not a sqlite database";

type HealthRow = Readonly<{
  row: number;
  name: string;
  seed: Seed;
  canonical: Health;
  runtime: Health;
  upgrade: keyof typeof upgradeAnswers;
}>;

/** One case of a row whose two databases answer the same and that cannot be upgraded. */
const both = (row: number, name: string, answer: Health, seed: Seed): HealthRow => ({
  row,
  name,
  seed,
  canonical: answer,
  runtime: answer,
  upgrade: "no",
});

const sidecars = ["", "-wal", "-shm", "-journal"] as const;

/** Row 6: each file of the other runtime name beside the right database. */
function besideRows(version: 1 | 2 | 3): HealthRow[] {
  const seeds = { 1: version1, 2: version2, 3: version3 } as const;
  const other = version === 3 ? "mastra.db" : "runtime.db";
  return sidecars.map((sidecar) => ({
    row: 6,
    name: `version ${version} beside ${other}${sidecar}`,
    seed: after(seeds[version], file(`${other}${sidecar}`)),
    canonical: version === 3 ? "healthy" : "migration-required",
    runtime: "recovery-required",
    upgrade: "no",
  }));
}

const rows: readonly HealthRow[] = [
  both(
    1,
    "manifest version 4",
    "unsupported-newer",
    after(
      version3,
      manifest((source) => ({ ...source, manifestVersion: 4 })),
    ),
  ),
  both(
    1,
    "manifest version 4 that also names mastra.db",
    "unsupported-newer",
    after(
      version3,
      runtimeText({ filename: "mastra.db" }),
      manifest((source) => ({ ...source, manifestVersion: 4 })),
    ),
  ),
  both(
    2,
    "version 3 with mastraMigrationHead",
    "corrupt",
    after(version3, runtimeText({ mastraMigrationHead: null })),
  ),
  both(
    2,
    "version 3 that names mastra.db",
    "corrupt",
    after(version3, runtimeText({ filename: "mastra.db" })),
  ),
  both(
    2,
    "version 3 with mastraMigrationHead and the wrong provenance",
    "corrupt",
    after(version3Upgraded, asInitialCreate(3), runtimeText({ mastraMigrationHead: null })),
  ),
  both(
    3,
    "version 1 whose text says schema 5",
    "corrupt",
    after(version1, canonicalText({ schemaVersion: 5 })),
  ),
  both(
    3,
    "version 2 whose text says schema 5",
    "corrupt",
    after(version2, canonicalText({ schemaVersion: 5 })),
  ),
  both(
    4,
    "version 3 initial-create on an upgraded generation",
    "identity-conflict",
    after(version3Upgraded, asInitialCreate(3)),
  ),
  both(
    4,
    "version 1 initial-create on an upgraded generation",
    "identity-conflict",
    after(version2, asInitialCreate(1)),
  ),
  both(
    5,
    "version 3 staged-upgrade on a Project never upgraded",
    "identity-conflict",
    after(version3, asStagedUpgrade(3)),
  ),
  both(
    5,
    "version 2 staged-upgrade on a Project never upgraded",
    "identity-conflict",
    after(version1, asStagedUpgrade(2)),
  ),
  both(
    5,
    "version 3 staged-upgrade from another source",
    "identity-conflict",
    after(version3Upgraded, asStagedUpgrade(3)),
  ),
  both(
    5,
    "version 3 staged-upgrade from the right source by another upgrade",
    "identity-conflict",
    after(version3Upgraded, async (root) => {
      const database = new DatabaseSync(path.join(root, "application.db"));
      try {
        database.exec(`UPDATE storage_upgrades SET upgrade_id = '${otherId}'`);
      } finally {
        database.close();
      }
    }),
  ),
  ...besideRows(1),
  ...besideRows(2),
  ...besideRows(3),
  {
    row: 6,
    name: "version 3 with only mastra.db",
    seed: after(version3, renamed("runtime.db", "mastra.db")),
    canonical: "healthy",
    runtime: "recovery-required",
    upgrade: "no",
  },
  {
    row: 6,
    name: "version 1 with only runtime.db",
    seed: after(version1, renamed("mastra.db", "runtime.db")),
    canonical: "migration-required",
    runtime: "recovery-required",
    upgrade: "no",
  },
  {
    row: 6,
    name: "version 3 with a corrupt runtime.db beside mastra.db-wal",
    seed: after(version3, file("runtime.db", notADatabase), file("mastra.db-wal")),
    canonical: "healthy",
    runtime: "recovery-required",
    upgrade: "no",
  },
  {
    row: 7,
    name: "version 3 without runtime.db",
    seed: after(version3, without("runtime.db")),
    canonical: "healthy",
    runtime: "missing",
    upgrade: "no",
  },
  {
    row: 7,
    name: "version 1 without mastra.db",
    seed: after(version1, without("mastra.db")),
    canonical: "migration-required",
    runtime: "missing",
    upgrade: "no",
  },
  {
    row: 8,
    name: "version 3 with a corrupt runtime database",
    seed: after(version3, file("runtime.db", notADatabase)),
    canonical: "healthy",
    runtime: "corrupt",
    upgrade: "no",
  },
  {
    row: 8,
    name: "version 3 with a corrupt canonical database",
    seed: after(version3, file("slopstop.db", notADatabase)),
    canonical: "corrupt",
    runtime: "healthy",
    upgrade: "no",
  },
  {
    row: 8,
    name: "version 3 without a canonical database",
    seed: after(version3, without("slopstop.db")),
    canonical: "missing",
    runtime: "healthy",
    upgrade: "no",
  },
  {
    row: 8,
    name: "version 3 with a runtime database of another lineage",
    seed: after(
      version3,
      sql(
        "runtime.db",
        `UPDATE slopstop_runtime_storage_identity SET runtime_database_lineage_id = '${otherId}'`,
      ),
    ),
    canonical: "healthy",
    runtime: "identity-conflict",
    upgrade: "no",
  },
  {
    row: 8,
    name: "version 3 whose canonical head disagrees with its manifest",
    seed: after(version3, canonicalText({ lastMigrationId: "0003_conversation_messages" })),
    canonical: "broken",
    runtime: "healthy",
    upgrade: "no",
  },
  {
    row: 8,
    name: "version 3 at canonical schema 6",
    seed: after(
      version3,
      canonicalText({ schemaVersion: 6 }),
      sql("slopstop.db", "UPDATE schema_metadata SET schema_version = 6"),
    ),
    canonical: "unsupported-newer",
    runtime: "healthy",
    upgrade: "no",
  },
  {
    row: 9,
    name: "version 1 at canonical schema 1",
    seed: async (root) => {
      await createCurrentProject({ root });
      await seedGenerationOneCanonical(root);
    },
    canonical: "migration-required",
    runtime: "healthy",
    upgrade: "unsupported",
  },
  {
    row: 10,
    name: "version 1 at canonical schema 2",
    seed: createGenerationTwoProject,
    canonical: "migration-required",
    runtime: "healthy",
    upgrade: "yes",
  },
  {
    row: 10,
    name: "version 1 at canonical schema 3",
    seed: after(
      (root) => createCurrentProject({ root }),
      (root) => rewindToGenerationThree({ generationDirectory: activeDirectory(root) }),
    ),
    canonical: "migration-required",
    runtime: "healthy",
    upgrade: "yes",
  },
  {
    row: 10,
    name: "version 1 at canonical schema 4",
    seed: version1,
    canonical: "migration-required",
    runtime: "healthy",
    upgrade: "yes",
  },
  {
    row: 10,
    name: "version 2 at canonical schema 3",
    seed: after(
      (root) => createUpgradedProject({ root }),
      (root) => rewindToGenerationThree({ generationDirectory: activeDirectory(root) }),
    ),
    canonical: "migration-required",
    runtime: "healthy",
    upgrade: "yes",
  },
  {
    row: 10,
    name: "version 2 at canonical schema 4",
    seed: version2,
    canonical: "migration-required",
    runtime: "healthy",
    upgrade: "yes",
  },
  {
    row: 11,
    name: "version 3 at canonical schema 4",
    seed: after(version3, (root) =>
      rewindToGenerationFour({
        generationDirectory: activeDirectory(root),
        keepManifestVersion: true,
      }),
    ),
    canonical: "migration-required",
    runtime: "healthy",
    upgrade: "yes",
  },
  {
    row: 12,
    name: "version 3 created at canonical schema 5",
    seed: version3,
    canonical: "healthy",
    runtime: "healthy",
    upgrade: "not required",
  },
  {
    row: 12,
    name: "version 3 upgraded to canonical schema 5",
    seed: version3Upgraded,
    canonical: "healthy",
    runtime: "healthy",
    upgrade: "not required",
  },
];

it.for(rows)(
  "B6: row $row answers exactly its health and upgrade: $name",
  { timeout: projectStorageIntegrationTimeout * 2 },
  async ({ seed, canonical, runtime, upgrade }) => {
    const root = await createTemporaryApplicationRoot();
    await seed(root);
    // Ids no earlier upgrade of a seed used.
    const fixture = createUpgradeStorageOwner(root, nextUpgrade(2).options);
    try {
      const healthy = canonical === "healthy" && runtime === "healthy";
      const activation = await fixture.owner.acquireActivation(openRequest);
      expect(activation).toMatchObject({
        status: "ready",
        session: {
          mode: healthy ? "read-write" : "safe-mode",
          result: { canonicalHealth: health[canonical], runtimeHealth: health[runtime] },
        },
      });
      if (activation.status === "ready") await activation.session.close();
      expect(await fixture.upgrade(openRequest)).toMatchObject({
        status: "ready",
        result: upgradeAnswers[upgrade],
      });
    } finally {
      await fixture.owner.stop();
    }
  },
);
