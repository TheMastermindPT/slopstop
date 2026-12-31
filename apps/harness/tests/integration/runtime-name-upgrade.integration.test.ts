import { readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import {
  parseProjectStorageBackupManifest,
  parseProjectStorageManifest,
} from "../../src/storage/project-storage-manifest.js";
import {
  generationPaths,
  healthyHealth,
  migrationRequiredHealth,
  openRequest,
} from "./project-storage-open-fixture.js";
import {
  createTemporaryApplicationRoot,
  createUpgradeStorageOwner,
  projectStorageIntegrationTimeout,
  retryUpgradeIds,
  sha256File,
  upgradeIds,
} from "./project-storage-runtime-fixture.js";
import { orderedRows, rewindToGenerationFour } from "./project-storage-upgrade-fixture.js";
import {
  createCurrentProject,
  entriesOf,
  expectReadWriteOn,
} from "./project-storage-upgrade-recovery-fixture.js";
import {
  activeDirectory,
  createOldProject,
  manifestOf,
  manifestText,
  messageTexts,
  newMessage,
  nextUpgrade,
  stagingFolders,
  storedMessages,
  upgradeOnce,
  withActiveWriter,
} from "./runtime-name-fixture.js";

const timeout = projectStorageIntegrationTimeout * 3;

/** Opening answers read-only on `directory`'s generation with these healths. */
async function expectSafeMode(
  owner: ReturnType<typeof createUpgradeStorageOwner>["owner"],
  directory: string,
): Promise<void> {
  const activation = await owner.acquireActivation(openRequest);
  expect(activation).toMatchObject({
    status: "ready",
    session: {
      mode: "safe-mode",
      result: {
        identity: { generationId: path.basename(directory) },
        canonicalHealth: migrationRequiredHealth,
        runtimeHealth: healthyHealth,
      },
    },
  });
  if (activation.status === "ready") await activation.session.close();
}

it.for([1, 2] as const)(
  "B1: upgrades a version %i Project once, keeps its messages and accepts a new one",
  { timeout },
  async (version) => {
    const root = await createTemporaryApplicationRoot();
    await createOldProject(root, version);
    const before = storedMessages(activeDirectory(root));
    expect(before).toHaveLength(3);

    const active = await upgradeOnce(root, nextUpgrade(version).options);

    expect(await manifestOf(active)).toMatchObject({
      manifestVersion: 3,
      canonical: { schemaVersion: 5 },
    });
    expect(
      orderedRows({ databasePath: path.join(active, "slopstop.db"), table: "schema_metadata" }),
    ).toMatchObject([{ schema_version: 5 }]);
    expect(storedMessages(active)).toEqual(before);
    await withActiveWriter(root, async (session) => {
      const read = await session.read();
      expect(read).toMatchObject({
        status: "completed",
        result: {
          success: {
            conversation: { revision: 3, messages: messageTexts.map((text) => ({ text })) },
          },
        },
      });
      expect(await session.save(newMessage(3, "four"))).toMatchObject({
        status: "completed",
        result: { success: { status: "saved", revision: 4 } },
      });
    });
  },
);

it(
  "B2: starts a new Project at manifest version 3 with runtime.db, and never upgrades it",
  async () => {
    const root = await createTemporaryApplicationRoot();
    await createCurrentProject({ root });
    const active = activeDirectory(root);
    expect((await readdir(active)).sort()).toEqual(["manifest.json", "runtime.db", "slopstop.db"]);
    expect(await manifestOf(active)).toMatchObject({
      manifestVersion: 3,
      provenance: { kind: "initial-create" },
      runtime: { filename: "runtime.db" },
    });
    const fixture = createUpgradeStorageOwner(root);
    try {
      await expectReadWriteOn(fixture.owner, path.basename(active));
      expect(await fixture.upgrade(openRequest)).toEqual({
        status: "ready",
        result: { status: "not-required", request: openRequest },
      });
    } finally {
      await fixture.owner.stop();
    }
  },
  timeout,
);

it.for([1, 2] as const)(
  "B3: offers the upgrade to a version %i Project and never calls it broken",
  { timeout },
  async (version) => {
    const root = await createTemporaryApplicationRoot();
    await createOldProject(root, version);
    const fixture = createUpgradeStorageOwner(root);
    try {
      await expectSafeMode(fixture.owner, activeDirectory(root));
    } finally {
      await fixture.owner.stop();
    }
  },
);

type Leftover = Readonly<{ staging: string; target: string }>;

const interruptions = [
  { name: "after the runtime copy", checkpoint: "after-staged-copy" },
  { name: "after the copy is migrated", checkpoint: "after-staged-migration" },
  { name: "after the new folder gets its final name", checkpoint: "after-generation-rename" },
  {
    name: "with a leftover runtime.db-journal",
    checkpoint: "after-staged-copy",
    leave: ({ staging }: Leftover) => writeFile(path.join(staging, "runtime.db-journal"), ""),
  },
  {
    name: "as the previous version left a staging folder",
    checkpoint: "after-staged-copy",
    leave: async ({ staging }: Leftover) => {
      await rename(path.join(staging, "runtime.db"), path.join(staging, "mastra.db"));
      await writeFile(path.join(staging, "mastra.db-journal"), "");
    },
  },
  {
    name: "as the previous version left a folder with its final name",
    checkpoint: "after-generation-rename",
    leave: async ({ target }: Leftover) => {
      await rewindToGenerationFour({ generationDirectory: target });
      expect(await manifestOf(target)).toMatchObject({ manifestVersion: 2 });
    },
  },
] as const;

/** Stops the owner inside the upgrade at `checkpoint`: the marker and the output stay. */
async function interruptUpgrade(root: string, checkpoint: string): Promise<void> {
  let stopping: Promise<void> | undefined;
  const fixture: ReturnType<typeof createUpgradeStorageOwner> = createUpgradeStorageOwner(root, {
    onCheckpoint: (point) => {
      if (point === checkpoint) stopping = fixture.owner.stop();
    },
  });
  try {
    expect(await fixture.upgrade(openRequest)).toMatchObject({ status: "unavailable" });
  } finally {
    await (stopping ?? fixture.owner.stop());
  }
}

it.for(interruptions)(
  "B4: an upgrade stopped before the switch leaves the old Project, and the next one completes: $name",
  { timeout },
  async (interruption) => {
    const root = await createTemporaryApplicationRoot();
    await createOldProject(root, 1);
    const old = activeDirectory(root);
    const project = path.dirname(old);
    const oldFiles = await entriesOf({ directory: old });
    const messages = storedMessages(old);

    await interruptUpgrade(root, interruption.checkpoint);
    if ("leave" in interruption)
      await interruption.leave({
        staging: path.join(project, `.staging-${upgradeIds.targetGenerationId}`),
        target: path.join(project, upgradeIds.targetGenerationId),
      });

    const next = createUpgradeStorageOwner(root, { attempt: 2 });
    try {
      await expectSafeMode(next.owner, old);
      expect(await entriesOf({ directory: old })).toEqual(oldFiles);
      expect(await next.upgrade(openRequest)).toMatchObject({
        status: "ready",
        result: { status: "upgraded", generationId: retryUpgradeIds.targetGenerationId },
      });
      await expectReadWriteOn(next.owner, retryUpgradeIds.targetGenerationId);
    } finally {
      await next.owner.stop();
    }
    expect(storedMessages(activeDirectory(root))).toEqual(messages);
    expect(await stagingFolders(root)).toEqual([]);
  },
);

it(
  "B5: names Mastra nowhere in the active folder and keeps everything from before unchanged",
  async () => {
    const root = await createTemporaryApplicationRoot();
    await createOldProject(root, 2);
    const old = activeDirectory(root);
    const oldFiles = await entriesOf({ directory: old });
    const { options, ids } = nextUpgrade(2);

    const active = await upgradeOnce(root, options);

    expect((await readdir(active)).filter((name) => /mastra/iu.test(name))).toEqual([]);
    expect(await manifestText(active)).not.toMatch(/mastra/iu);
    expect(await entriesOf({ directory: old })).toEqual(oldFiles);
    const backup = path.join(path.dirname(old), "snapshots", ids.upgradeId);
    expect((await readdir(backup)).sort()).toEqual(["manifest.json", "mastra.db", "slopstop.db"]);
    expect(parseProjectStorageBackupManifest(await manifestText(backup))).toMatchObject({
      manifestVersion: 1,
      sourceGenerationId: path.basename(old),
      runtime: { filename: "mastra.db", mastraMigrationHead: null },
    });
    const reopened = createUpgradeStorageOwner(root);
    try {
      await expectReadWriteOn(reopened.owner, path.basename(active));
    } finally {
      await reopened.owner.stop();
    }
  },
  timeout,
);

it(
  "B7: upgrades a Project that already has the neutral name, with a readable backup",
  async () => {
    const root = await createTemporaryApplicationRoot();
    await createCurrentProject({ root });
    const old = generationPaths(root).generation;
    await rewindToGenerationFour({ generationDirectory: old, keepManifestVersion: true });
    const source = parseProjectStorageManifest(await manifestText(old));
    expect(source).toMatchObject({ manifestVersion: 3, canonical: { schemaVersion: 4 } });

    const active = await upgradeOnce(root);

    expect(await manifestOf(active)).toMatchObject({
      manifestVersion: 3,
      provenance: { kind: "staged-upgrade", sourceGenerationId: path.basename(old) },
    });
    const backup = path.join(path.dirname(old), "snapshots", upgradeIds.upgradeId);
    expect((await readdir(backup)).sort()).toEqual(["manifest.json", "runtime.db", "slopstop.db"]);
    expect(await manifestText(backup)).not.toMatch(/mastra/iu);
    const checksum = async (file: string) => ({
      activationBaseline: { sha256: await sha256File(path.join(backup, file)) },
    });
    expect(parseProjectStorageBackupManifest(await manifestText(backup))).toMatchObject({
      manifestVersion: 2,
      projectId: source.projectId,
      storageId: source.storageId,
      sourceGenerationId: source.generationId,
      canonical: {
        databaseLineageId: source.canonical.databaseLineageId,
        schemaVersion: 4,
        ...(await checksum("slopstop.db")),
      },
      runtime: {
        databaseLineageId: source.runtime.databaseLineageId,
        filename: "runtime.db",
        ...(await checksum("runtime.db")),
      },
    });
  },
  timeout,
);
