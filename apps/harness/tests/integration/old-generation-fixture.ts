import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "vitest";
import { renameWhenReleased } from "./rename-when-released.js";

/** The canonical head an older app version left. */
export type OldCanonicalHead = Readonly<{
  schemaVersion: 1 | 2 | 3 | 4;
  lastMigrationId: string;
}>;

type JsonObject = Readonly<Record<string, unknown>>;

const oldRuntimeName = "mastra.db";
const newRuntimeName = "runtime.db";

/** The runtime database file a generation directory holds: an old one when it is there. */
export function runtimeDatabaseIn(directory: string): string {
  const old = path.join(directory, oldRuntimeName);
  return existsSync(old) ? old : path.join(directory, newRuntimeName);
}

async function readManifest(directory: string): Promise<JsonObject> {
  return JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8")) as JsonObject;
}

/** The runtime entry as versions 1 and 2 wrote it, member order included. */
function oldRuntimeEntry(runtime: JsonObject): JsonObject {
  const { activationBaseline, mastraMigrationHead: _head, ...rest } = runtime;
  return { ...rest, filename: oldRuntimeName, mastraMigrationHead: null, activationBaseline };
}

/**
 * Proves that a generation directory is one a released older app version could have left:
 * manifest version 1 or 2 by its provenance, `mastra.db` and `mastraMigrationHead`.
 */
async function expectOldGeneration(directory: string, head: OldCanonicalHead) {
  const manifest = await readManifest(directory);
  const { kind } = manifest["provenance"] as JsonObject;
  expect(manifest).toMatchObject({
    manifestVersion: kind === "initial-create" ? 1 : 2,
    canonical: head,
    runtime: { filename: oldRuntimeName, mastraMigrationHead: null },
  });
  expect((await readdir(directory)).sort()).toEqual([
    "manifest.json",
    oldRuntimeName,
    "slopstop.db",
  ]);
}

/** Re-seals a generation's manifest for the canonical bytes and head it now has. */
async function writeSealedManifest(
  directory: string,
  head: OldCanonicalHead,
  change: (manifest: JsonObject) => JsonObject,
): Promise<void> {
  const manifest = await readManifest(directory);
  const bytes = await readFile(path.join(directory, "slopstop.db"));
  const sealed = change({
    ...manifest,
    canonical: {
      ...(manifest["canonical"] as JsonObject),
      formatVersion: 1,
      ...head,
      activationBaseline: {
        algorithm: "sha256",
        sizeBytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    },
  });
  await writeFile(
    path.join(directory, "manifest.json"),
    `${JSON.stringify(sealed, null, 2)}\n`,
    "utf8",
  );
}

/** Re-seals a rewound generation and keeps its manifest version and runtime file name. */
export function resealGeneration(directory: string, head: OldCanonicalHead): Promise<void> {
  return writeSealedManifest(directory, head, (manifest) => manifest);
}

/** Re-seals a rewound generation as an older app version left it, and proves that it is one. */
export async function sealAsOldGeneration(
  directory: string,
  head: OldCanonicalHead,
): Promise<void> {
  const current = runtimeDatabaseIn(directory);
  const old = path.join(directory, oldRuntimeName);
  if (current !== old) await renameWhenReleased(current, old);
  await writeSealedManifest(directory, head, (manifest) => {
    const { kind } = manifest["provenance"] as JsonObject;
    return {
      ...manifest,
      manifestVersion: kind === "initial-create" ? 1 : 2,
      runtime: oldRuntimeEntry(manifest["runtime"] as JsonObject),
    };
  });
  await expectOldGeneration(directory, head);
}
