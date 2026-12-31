import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { withDatabase } from "../../src/storage/local-libsql-worker-client.js";
import { tableFingerprints } from "../../src/storage/project-storage-upgrade-verification.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A table of these values in this order; a text key keeps the row ids apart from the rows. */
async function databaseWithValues(values: readonly (string | Uint8Array)[]): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "slopstop-upgrade-fingerprint-"));
  roots.push(root);
  const databasePath = path.join(root, "values.db");
  const database = new DatabaseSync(databasePath);
  try {
    database.exec("CREATE TABLE stored_values (value PRIMARY KEY)");
    const insert = database.prepare("INSERT INTO stored_values (value) VALUES (?)");
    for (const value of values) insert.run(value);
  } finally {
    database.close();
  }
  return databasePath;
}

async function fingerprintsOf(databasePath: string) {
  return withDatabase(databasePath, { readOnly: true }, (client) =>
    tableFingerprints(client, new Set()),
  );
}

it("fingerprints rows that differ only in a BLOB value", async () => {
  const first = await fingerprintsOf(await databaseWithValues([Uint8Array.of(1, 2, 3)]));
  const second = await fingerprintsOf(await databaseWithValues([Uint8Array.of(1, 2, 4)]));
  const same = await fingerprintsOf(await databaseWithValues([Uint8Array.of(1, 2, 3)]));
  expect(first["stored_values"]).not.toBe(second["stored_values"]);
  expect(first).toEqual(same);
});

it("fingerprints every row of a table, whatever order the rows were stored in", async () => {
  const fingerprint = async (values: readonly string[]) =>
    (await fingerprintsOf(await databaseWithValues(values)))["stored_values"];
  const original = await fingerprint(["b", "d", "f"]);
  expect(await fingerprint(["f", "b", "d"])).toBe(original);
  for (const changed of [
    ["a", "d", "f"],
    ["b", "c", "f"],
    ["b", "d", "e"],
    ["b", "d"],
    ["b", "d", "f", "g"],
  ])
    expect.soft(await fingerprint(changed), changed.join()).not.toBe(original);
});
