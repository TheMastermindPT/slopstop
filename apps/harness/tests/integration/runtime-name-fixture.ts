import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Result } from "effect";
import { expect } from "vitest";
import {
  createConversationProject,
  type SaveInput,
  saveOutcome,
  useCanonicalPath,
  withConversationWriter,
} from "./conversation-writer-fixture.js";
import { openRequest } from "./project-storage-open-fixture.js";
import {
  chainedUpgradeTimes,
  createRequest,
  createUpgradeStorageOwner,
  retryUpgradeIds,
  type UpgradeOwnerOptions,
  upgradeIds,
} from "./project-storage-runtime-fixture.js";
import {
  activeGenerationDirectory,
  createUpgradedProject,
  orderedRows,
  rewindToGenerationFour,
} from "./project-storage-upgrade-fixture.js";

/** The manifest versions a released app version could have left. */
export type OldManifestVersion = 1 | 2;

const projectId = createRequest.projectId;

export function activeDirectory(root: string): string {
  return activeGenerationDirectory(root, projectId);
}

export const messageTexts = ["one", "two", "three"] as const;

/** Saves the three messages through the Project's real writer. */
async function saveThreeMessages(
  storage: ReturnType<typeof createUpgradeStorageOwner>["owner"],
): Promise<void> {
  await withConversationWriter({ storage, projectId }, async (session) => {
    for (const [expectedRevision, text] of messageTexts.entries())
      await saveOutcome(session, { saveId: randomUUID(), expectedRevision, text });
  });
}

/** Creates the Project (version 1) or creates and upgrades one (version 2), then writes to it. */
async function createWithMessages(root: string, version: OldManifestVersion): Promise<void> {
  if (version === 1) {
    const fixture = await createConversationProject(root);
    try {
      await saveThreeMessages(fixture.owner);
    } finally {
      await fixture.owner.stop();
    }
    return;
  }
  await createUpgradedProject({ root });
  useCanonicalPath(path.join(activeDirectory(root), "slopstop.db"));
  const fixture = createUpgradeStorageOwner(root);
  try {
    await saveThreeMessages(fixture.owner);
  } finally {
    await fixture.owner.stop();
  }
}

/**
 * A Project at schema 4 with three messages, as the previous app version left it: created there
 * (manifest version 1) or already upgraded once (version 2).
 */
export async function createOldProject(root: string, version: OldManifestVersion): Promise<void> {
  await createWithMessages(root, version);
  await rewindToGenerationFour({ generationDirectory: activeDirectory(root) });
}

/** The options and ids of the next upgrade of `createOldProject`'s Project. */
export function nextUpgrade(version: OldManifestVersion) {
  return version === 1
    ? { options: {} satisfies UpgradeOwnerOptions, ids: upgradeIds }
    : {
        options: { ...retryUpgradeIds, times: chainedUpgradeTimes } satisfies UpgradeOwnerOptions,
        ids: retryUpgradeIds,
      };
}

/** Upgrades the Project once and answers its new active directory. */
export async function upgradeOnce(root: string, options: UpgradeOwnerOptions = {}) {
  const fixture = createUpgradeStorageOwner(root, options);
  try {
    expect(await fixture.upgrade(openRequest)).toMatchObject({
      status: "ready",
      result: { status: "upgraded" },
    });
  } finally {
    await fixture.owner.stop();
  }
  return activeDirectory(root);
}

/** The stored messages of a generation, every column. */
export function storedMessages(directory: string) {
  return orderedRows({
    databasePath: path.join(directory, "slopstop.db"),
    table: "conversation_messages",
  });
}

export async function manifestText(directory: string): Promise<string> {
  return readFile(path.join(directory, "manifest.json"), "utf8");
}

export async function manifestOf(directory: string): Promise<Record<string, unknown>> {
  return JSON.parse(await manifestText(directory)) as Record<string, unknown>;
}

/** The Project root's folder names that belong to an unfinished generation. */
export async function stagingFolders(root: string): Promise<string[]> {
  const entries = await readdir(path.dirname(activeDirectory(root)));
  return entries.filter((entry) => entry.startsWith(".staging-"));
}

/** Reads and saves through the active generation's real writer. */
export async function withActiveWriter(
  root: string,
  body: (session: Parameters<Parameters<typeof withConversationWriter>[1]>[0]) => Promise<void>,
): Promise<void> {
  useCanonicalPath(path.join(activeDirectory(root), "slopstop.db"));
  const fixture = createUpgradeStorageOwner(root);
  try {
    await withConversationWriter({ storage: fixture.owner, projectId }, body);
  } finally {
    await fixture.owner.stop();
  }
}

export const newMessage = (expectedRevision: number, text: string): SaveInput => ({
  saveId: randomUUID(),
  expectedRevision,
  text,
});

/** The success value of a completed writer outcome; anything else fails the test. */
export function completed<Value>(
  outcome:
    | Readonly<{ status: "completed"; result: Result.Result<Value, unknown> }>
    | Readonly<{ status: string }>,
): Value {
  if (!("result" in outcome) || Result.isFailure(outcome.result))
    throw new Error(`The writer did not complete: ${JSON.stringify(outcome)}`);
  return outcome.result.success;
}
