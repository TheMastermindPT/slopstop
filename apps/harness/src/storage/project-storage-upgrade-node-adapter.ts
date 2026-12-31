import path from "node:path";
import {
  decodeStrict,
  decodeStrictResult,
  type ProjectId,
  type StorageGenerationId,
} from "@slopstop/protocol";
import { Result, Schema } from "effect";
import {
  chainRetainedGenerationIds,
  orderUpgradeChain,
  readUpgradeChainRegistry,
} from "./application-database-migration.js";
import { type GeneratedMigration, planUpgradeMigrations } from "./generated-migrations.js";
import {
  type LocalLibsqlClient,
  type LocalLibsqlTransaction,
  withDatabase,
} from "./local-libsql-worker-client.js";
import { type DatabaseSpec, databaseSpecs } from "./project-storage-database-specs.js";
import { ProjectStorageBrokenError } from "./project-storage-errors.js";
import { upgradeOutputIsProven } from "./project-storage-filesystem-authority.js";
import {
  backupManifestVersionFor,
  canonicalDatabaseFilename,
  type ProjectStorageManifest,
  parseProjectStorageManifest,
  projectStorageManifestFilename,
  runtimeFilenamesFor,
  serializeProjectStorageBackupManifest,
} from "./project-storage-manifest.js";
import {
  isKnownStorageFailure,
  isRetryableStorageError,
  normalizeStorageError,
} from "./project-storage-node-errors.js";
import {
  type GenerationRow,
  generationRowColumns,
  generationRowSchema,
  integerScalar,
  type MetadataRow,
  resultObjects,
} from "./project-storage-node-schemas.js";
import type { ProjectStorageStoreDependencies } from "./project-storage-store.js";
import { withWriteTransaction } from "./project-storage-transaction.js";
import {
  type DatabaseHead,
  type MigratedUpgrade,
  ProjectStorageUpgradeBusyError,
  type ProjectStorageUpgradeDiagnostics,
  type ProjectStorageUpgradeSteps,
  type StagedUpgrade,
  type UnfinishedProof,
  type UnfinishedUpgrade,
} from "./project-storage-upgrade.js";
import { classifyUpgradeStatements } from "./project-storage-upgrade-eligibility.js";
import { verifyBackupCopies, verifyStagedCopies } from "./project-storage-upgrade-verification.js";

type OwnedDatabaseSpec = typeof databaseSpecs.canonical | typeof databaseSpecs.runtime;

export type UpgradeAdapterContext = Readonly<{
  /** The existing application database client, checked current before it is answered. */
  applicationClient(): Promise<LocalLibsqlClient>;
  /** The application database client when the file exists, without any authority check. */
  existingApplicationClient(): Promise<LocalLibsqlClient | undefined>;
  loadMigrations(spec: DatabaseSpec): Promise<readonly GeneratedMigration[]>;
  readMetadata(client: LocalLibsqlClient, spec: DatabaseSpec): Promise<MetadataRow>;
  paths: ProjectStorageStoreDependencies["paths"];
  files: ProjectStorageStoreDependencies["files"];
  sha256File(filePath: string): Promise<string>;
  failures: ProjectStorageStoreDependencies["failures"];
  diagnostics?: ProjectStorageUpgradeDiagnostics | undefined;
}>;

const noDiagnostics: ProjectStorageUpgradeDiagnostics = {
  completed: () => undefined,
  abandoned: () => undefined,
  discardFailed: () => undefined,
};

type GenerationFiles = Readonly<{
  root: string;
  canonicalDatabase: string;
  runtimeDatabase: string;
  manifest: string;
}>;

/** What an upgrade reads from: its source generation, that one's manifest, and the backup. */
type UpgradeSource = Readonly<{
  manifest: ProjectStorageManifest;
  files: GenerationFiles;
  backup: GenerationFiles;
}>;

/**
 * The upgrade's source and its backup, each with the runtime file name of the source's own
 * manifest version: a backup is a copy, so it keeps the name.
 */
async function readUpgradeSource(
  context: UpgradeAdapterContext,
  upgrade: StagedUpgrade,
): Promise<UpgradeSource> {
  const { projectRoot, active } = context.paths.forCreation(
    upgrade.projectId,
    upgrade.source.generationId,
  );
  const manifest = parseProjectStorageManifest(await context.files.readFile(active.manifest));
  const runtimeFilename = runtimeFilenamesFor(manifest).own;
  const filesIn = (root: string): GenerationFiles => ({
    root,
    canonicalDatabase: path.join(root, canonicalDatabaseFilename),
    runtimeDatabase: path.join(root, runtimeFilename),
    manifest: path.join(root, projectStorageManifestFilename),
  });
  return {
    manifest,
    files: filesIn(active.root),
    backup: filesIn(path.join(projectRoot, "snapshots", upgrade.upgradeId)),
  };
}

async function baselineOf(context: UpgradeAdapterContext, filePath: string) {
  return {
    algorithm: "sha256",
    sizeBytes: await context.files.size(filePath),
    sha256: await context.sha256File(filePath),
  } as const;
}

async function lastProjectSequence(databasePath: string): Promise<number> {
  return withDatabase(databasePath, { readOnly: true }, async (client) => {
    const sequence = integerScalar(
      await client.execute("SELECT last_project_sequence FROM project_state"),
    );
    if (sequence === undefined) {
      throw new ProjectStorageBrokenError("Project Storage upgrade source sequence is invalid.");
    }
    return sequence;
  });
}

/** Writes the backup manifest exclusively from the backup files and the source manifest. */
async function sealBackupManifest(
  context: UpgradeAdapterContext,
  upgrade: StagedUpgrade,
  applicationVersion: string,
): Promise<void> {
  const { manifest: source, backup } = await readUpgradeSource(context, upgrade);
  const manifest = serializeProjectStorageBackupManifest({
    manifestVersion: backupManifestVersionFor(source),
    kind: "pre-upgrade-backup",
    backupId: upgrade.upgradeId,
    projectId: upgrade.projectId,
    storageId: upgrade.source.storageId,
    sourceGenerationId: upgrade.source.generationId,
    canonical: {
      ...source.canonical,
      activationBaseline: await baselineOf(context, backup.canonicalDatabase),
    },
    runtime: {
      ...source.runtime,
      activationBaseline: await baselineOf(context, backup.runtimeDatabase),
    },
    projectSequence: await lastProjectSequence(backup.canonicalDatabase),
    runtimeWaterline: source.runtimeWaterline,
    producingApplicationVersion: applicationVersion,
    createdAt: upgrade.startedAt,
  });
  await context.files.writeFileExclusive(backup.manifest, manifest);
}

function requireOneRow(rowsAffected: number, message: string): void {
  if (rowsAffected !== 1) throw new ProjectStorageBrokenError(message);
}

async function readSourceGeneration(
  client: LocalLibsqlClient,
  projectId: ProjectId,
  generationId: StorageGenerationId,
): Promise<GenerationRow> {
  const result = await client.execute({
    sql: `SELECT ${generationRowColumns} FROM storage_generations
      WHERE project_id = ? AND generation_id = ?`,
    args: [projectId, generationId],
  });
  const [source, ...others] = decodeStrict(
    Schema.Array(generationRowSchema),
    resultObjects(result),
  );
  if (source?.creationState !== "active" || others.length > 0) {
    throw new ProjectStorageBrokenError(
      "Project Storage upgrade source is not the active generation.",
    );
  }
  return source;
}

async function insertUpgradeDeclaration(
  transaction: LocalLibsqlTransaction,
  upgrade: StagedUpgrade,
): Promise<void> {
  const { source } = upgrade;
  const declared = await transaction.execute({
    sql: `INSERT INTO storage_upgrades
      (upgrade_id, storage_id, project_id, location_id, source_generation_id,
        target_generation_id, source_canonical_lineage_id, source_runtime_lineage_id,
        source_create_request_id, source_create_request_fingerprint, source_created_at,
        source_activated_at, state, started_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in-progress', ?, NULL)`,
    args: [
      upgrade.upgradeId,
      source.storageId,
      source.projectId,
      source.locationId,
      source.generationId,
      upgrade.targetGenerationId,
      source.canonicalDatabaseLineageId,
      source.runtimeDatabaseLineageId,
      source.createRequestId,
      source.createRequestFingerprint,
      source.createdAt,
      source.activatedAt,
      upgrade.startedAt,
    ],
  });
  requireOneRow(declared.rowsAffected, "Project Storage upgrade was not declared exactly once.");
}

async function insertTargetStaging(
  transaction: LocalLibsqlTransaction,
  upgrade: StagedUpgrade,
): Promise<void> {
  const { source } = upgrade;
  const staged = await transaction.execute({
    sql: `INSERT INTO storage_generations
      (storage_id, generation_id, project_id, location_id, canonical_lineage_id,
        runtime_lineage_id, create_request_id, create_request_fingerprint,
        generation_directory_name, creation_state, created_at, activated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'staging', ?, NULL)`,
    args: [
      source.storageId,
      upgrade.targetGenerationId,
      source.projectId,
      source.locationId,
      source.canonicalDatabaseLineageId,
      source.runtimeDatabaseLineageId,
      upgrade.upgradeId,
      upgrade.createRequestFingerprint,
      upgrade.targetGenerationId,
      upgrade.startedAt,
    ],
  });
  requireOneRow(staged.rowsAffected, "Project Storage upgrade target was not staged exactly once.");
}

async function vacuumInto(sourcePath: string, targetPath: string): Promise<void> {
  await withDatabase(sourcePath, { readOnly: true }, async (client) => {
    await client.execute({ sql: "VACUUM INTO ?", args: [targetPath] });
  });
}

async function updateIdentity(
  transaction: LocalLibsqlTransaction,
  spec: OwnedDatabaseSpec,
  upgrade: StagedUpgrade,
): Promise<void> {
  const table =
    spec.databaseKind === "canonical" ? "storage_identity" : "slopstop_runtime_storage_identity";
  const updated = await transaction.execute({
    sql: `UPDATE ${table} SET generation_id = ?, created_at = ? WHERE identity_key = 'storage'`,
    args: [upgrade.targetGenerationId, upgrade.startedAt],
  });
  requireOneRow(updated.rowsAffected, "Staged database identity was not updated exactly once.");
}

async function migrateCanonical(
  transaction: LocalLibsqlTransaction,
  migrations: readonly GeneratedMigration[],
): Promise<void> {
  const spec = databaseSpecs.canonical;
  const last = migrations.at(-1);
  if (last === undefined)
    throw new ProjectStorageBrokenError("Project Storage upgrade plan is empty.");
  for (const migration of migrations) {
    for (const statement of migration.statements) await transaction.execute(statement);
  }
  const head = await transaction.execute({
    sql: `UPDATE ${spec.metadataTable} SET format_version = ?, schema_version = ?,
      last_migration_id = ? WHERE metadata_key = ?`,
    args: [spec.formatVersion, spec.schemaVersion, last.migrationId, spec.metadataKey],
  });
  requireOneRow(head.rowsAffected, "Staged database head was not updated exactly once.");
}

async function migrateStagedDatabase(
  context: UpgradeAdapterContext,
  input: Readonly<{
    databasePath: string;
    spec: OwnedDatabaseSpec;
    upgrade: StagedUpgrade;
    migrations: readonly GeneratedMigration[];
  }>,
): Promise<DatabaseHead> {
  return withDatabase(input.databasePath, { readOnly: false }, async (client) => {
    await withWriteTransaction(client, async (transaction) => {
      if (input.migrations.length > 0) await migrateCanonical(transaction, input.migrations);
      await updateIdentity(transaction, input.spec, input.upgrade);
    });
    const metadata = await context.readMetadata(client, input.spec);
    return {
      formatVersion: metadata.formatVersion,
      schemaVersion: metadata.schemaVersion,
      lastMigrationId: metadata.lastMigrationId,
    };
  });
}

/** The source generation row still equals the copy the in-progress upgrade declared. */
async function sourceMatchesMarker(
  client: Pick<LocalLibsqlClient, "execute">,
  upgradeId: StagedUpgrade["upgradeId"],
): Promise<boolean> {
  const unchanged = await client.execute({
    sql: `SELECT 1 FROM storage_generations AS g JOIN storage_upgrades AS u
      ON u.source_generation_id = g.generation_id AND u.storage_id = g.storage_id
      WHERE u.upgrade_id = ? AND u.state = 'in-progress' AND g.creation_state = 'active'
        AND g.project_id = u.project_id AND g.location_id = u.location_id
        AND g.canonical_lineage_id = u.source_canonical_lineage_id
        AND g.runtime_lineage_id = u.source_runtime_lineage_id
        AND g.create_request_id = u.source_create_request_id
        AND g.create_request_fingerprint = u.source_create_request_fingerprint
        AND g.created_at = u.source_created_at
        AND g.activated_at IS u.source_activated_at`,
    args: [upgradeId],
  });
  return unchanged.rows.length === 1;
}

async function requireUnchangedSource(
  transaction: LocalLibsqlTransaction,
  upgrade: StagedUpgrade,
): Promise<void> {
  if (!(await sourceMatchesMarker(transaction, upgrade.upgradeId))) {
    throw new ProjectStorageBrokenError(
      "Project Storage upgrade source changed before the switch.",
    );
  }
}

async function switchRows(
  transaction: LocalLibsqlTransaction,
  upgrade: StagedUpgrade,
  activatedAt: string,
  failures: UpgradeAdapterContext["failures"],
): Promise<void> {
  const { source } = upgrade;
  const registration = await transaction.execute({
    sql: `UPDATE storage_registrations SET active_generation_id = ?, activated_at = ?
      WHERE storage_id = ? AND project_id = ? AND active_generation_id = ?`,
    args: [
      upgrade.targetGenerationId,
      activatedAt,
      source.storageId,
      source.projectId,
      source.generationId,
    ],
  });
  requireOneRow(registration.rowsAffected, "Project Storage registration was not switched.");
  await failures.checkpoint("during-upgrade-switch");
  const removed = await transaction.execute({
    sql: `DELETE FROM storage_generations
      WHERE storage_id = ? AND generation_id = ? AND creation_state = 'active'`,
    args: [source.storageId, source.generationId],
  });
  requireOneRow(removed.rowsAffected, "Project Storage source generation was not superseded.");
  const activated = await transaction.execute({
    sql: `UPDATE storage_generations SET creation_state = 'active', activated_at = ?
      WHERE storage_id = ? AND generation_id = ? AND creation_state = 'staging'`,
    args: [activatedAt, source.storageId, upgrade.targetGenerationId],
  });
  requireOneRow(activated.rowsAffected, "Project Storage upgrade target was not activated.");
  const completed = await transaction.execute({
    sql: `UPDATE storage_upgrades SET state = 'completed', completed_at = ?
      WHERE upgrade_id = ? AND state = 'in-progress'`,
    args: [activatedAt, upgrade.upgradeId],
  });
  requireOneRow(completed.rowsAffected, "Project Storage upgrade was not completed.");
}

/**
 * Normalizes unknown errors of a registry step to `ProjectStorageBrokenError`, as the staging
 * declaration does; the other steps keep their errors for the owner's mapping.
 */
async function guarded<Value>(message: string, run: () => Promise<Value>): Promise<Value> {
  try {
    return await run();
  } catch (error) {
    normalizeStorageError({ error, message });
  }
}

/** The canonical head a plan's last pending migration moves the database to. */
function packagedHead(migrations: readonly GeneratedMigration[]): DatabaseHead {
  const last = migrations.at(-1);
  if (last === undefined)
    throw new ProjectStorageBrokenError("Project Storage upgrade plan is empty.");
  const spec = databaseSpecs.canonical;
  return {
    formatVersion: spec.formatVersion,
    schemaVersion: spec.schemaVersion,
    lastMigrationId: last.migrationId,
  };
}

/** Node adapters for the staged-upgrade steps over the application and Project databases. */
export function createProjectStorageUpgradeSteps(
  context: UpgradeAdapterContext,
): ProjectStorageUpgradeSteps {
  const generationPaths = (projectId: ProjectId, generationId: StorageGenerationId) =>
    context.paths.forCreation(projectId, generationId);
  const diagnostics = context.diagnostics ?? noDiagnostics;
  return {
    completed: (event) => diagnostics.completed(event),
    abandoned: (event) => diagnostics.abandoned(event),
    discardFailed: (event) => diagnostics.discardFailed(event),
    findUnfinished: (projectId) => findUnfinishedUpgrade(context, projectId),
    proveUnfinished: (upgrade) => proveUnfinishedUpgrade(context, upgrade),
    releaseUnfinished: (upgrade) => releaseUnfinishedUpgrade(context, upgrade),
    plan: (projectId, sourceGenerationId) =>
      (async () => {
        const source = await readSourceGeneration(
          await context.applicationClient(),
          projectId,
          sourceGenerationId,
        );
        const spec = databaseSpecs.canonical;
        const metadata = await withDatabase(
          generationPaths(projectId, sourceGenerationId).active.canonicalDatabase,
          { readOnly: true },
          (client) => context.readMetadata(client, spec),
        );
        const canonicalMigrations = planUpgradeMigrations({
          expectedKind: spec.databaseKind,
          expectedFormatVersion: spec.formatVersion,
          expectedSchemaVersion: spec.schemaVersion,
          migrations: await context.loadMigrations(spec),
          authority: { status: "existing", ...metadata },
        });
        const eligibility = classifyUpgradeStatements(
          canonicalMigrations.flatMap((migration) => migration.statements),
        );
        if (eligibility.status === "empty") {
          throw new ProjectStorageBrokenError("Project Storage upgrade plan is empty.");
        }
        if (eligibility.status === "unsupported") return { status: "unsupported" };
        return { status: "eligible", source, canonicalMigrations };
      })(),
    declare: (upgrade) =>
      guarded("Project Storage upgrade declaration failed.", async () => {
        const client = await context.applicationClient();
        await withWriteTransaction(client, async (transaction) => {
          await insertUpgradeDeclaration(transaction, upgrade);
          await context.failures.checkpoint("during-upgrade-declare");
          await insertTargetStaging(transaction, upgrade);
        });
      }),
    copyBackup: (upgrade) =>
      (async () => {
        const { files: source, backup } = await readUpgradeSource(context, upgrade);
        await context.files.createDirectoryInProject(backup.root);
        await vacuumInto(source.canonicalDatabase, backup.canonicalDatabase);
        await vacuumInto(source.runtimeDatabase, backup.runtimeDatabase);
      })(),
    verifyBackup: async (upgrade) => {
      const { files: source, backup } = await readUpgradeSource(context, upgrade);
      return verifyBackupCopies({ source, backup });
    },
    sealBackup: (upgrade, applicationVersion) =>
      sealBackupManifest(context, upgrade, applicationVersion),
    stage: (upgrade) =>
      (async () => {
        const { files: source } = await readUpgradeSource(context, upgrade);
        const target = generationPaths(upgrade.projectId, upgrade.targetGenerationId).staging;
        await context.files.createDirectoryInProject(target.root);
        await vacuumInto(source.canonicalDatabase, target.canonicalDatabase);
        await vacuumInto(source.runtimeDatabase, target.runtimeDatabase);
      })(),
    migrate: (upgrade, migrations): Promise<MigratedUpgrade> =>
      (async () => {
        const target = generationPaths(upgrade.projectId, upgrade.targetGenerationId).staging;
        const canonical = await migrateStagedDatabase(context, {
          databasePath: target.canonicalDatabase,
          spec: databaseSpecs.canonical,
          upgrade,
          migrations,
        });
        const runtime = await migrateStagedDatabase(context, {
          databasePath: target.runtimeDatabase,
          spec: databaseSpecs.runtime,
          upgrade,
          migrations: [],
        });
        const { manifest } = await readUpgradeSource(context, upgrade);
        return {
          canonical,
          runtime,
          projectSequence: await lastProjectSequence(target.canonicalDatabase),
          runtimeWaterline: manifest.runtimeWaterline,
        };
      })(),
    verifyStaged: async (upgrade, canonicalMigrations) => {
      const { files: source } = await readUpgradeSource(context, upgrade);
      return verifyStagedCopies({
        upgrade,
        canonicalHead: packagedHead(canonicalMigrations),
        source,
        staged: generationPaths(upgrade.projectId, upgrade.targetGenerationId).staging,
      });
    },
    switchActive: (upgrade, activatedAt) =>
      guarded("Project Storage upgrade switch failed.", async () => {
        const client = await context.applicationClient();
        await withWriteTransaction(client, async (transaction) => {
          await requireUnchangedSource(transaction, upgrade);
          await switchRows(transaction, upgrade, activatedAt, context.failures);
        });
      }),
  };
}

const unfinishedUpgradeSchema = Schema.Struct({
  projectId: generationRowSchema.fields.projectId,
  storageId: generationRowSchema.fields.storageId,
  upgradeId: generationRowSchema.fields.createRequestId,
  sourceGenerationId: generationRowSchema.fields.generationId,
  targetGenerationId: generationRowSchema.fields.generationId,
});

async function hasUpgradeTable(client: Pick<LocalLibsqlClient, "execute">): Promise<boolean> {
  const table = await client.execute(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'storage_upgrades'",
  );
  return table.rows.length > 0;
}

/**
 * The Project's in-progress marker rows; none when the registry or its marker table does not
 * exist yet. A busy registry answers busy; any other failed query is broken, never none.
 */
async function unfinishedUpgradeRows(
  context: UpgradeAdapterContext,
  projectId: ProjectId,
): Promise<readonly unknown[] | undefined> {
  try {
    const client = await context.existingApplicationClient();
    if (client === undefined || !(await hasUpgradeTable(client))) return undefined;
    const result = await client.execute({
      sql: `SELECT project_id AS projectId, storage_id AS storageId, upgrade_id AS upgradeId,
        source_generation_id AS sourceGenerationId, target_generation_id AS targetGenerationId
        FROM storage_upgrades WHERE project_id = ? AND state = 'in-progress'`,
      args: [projectId],
    });
    return resultObjects(result);
  } catch (error) {
    throw markerQueryFailure(error);
  }
}

/**
 * A failed marker query: a typed Storage failure as is, a raw busy error as busy, anything else
 * broken; never "none".
 */
function markerQueryFailure(error: unknown): Error {
  if (isKnownStorageFailure(error)) return error;
  if (isRetryableStorageError({ error }))
    return new ProjectStorageUpgradeBusyError({ cause: error });
  return new ProjectStorageBrokenError("Project Storage upgrade marker could not be read.", {
    cause: error,
  });
}

/** The Project's in-progress marker; marker rows that were read but do not decode are broken. */
async function findUnfinishedUpgrade(
  context: UpgradeAdapterContext,
  projectId: ProjectId,
): Promise<UnfinishedUpgrade | undefined> {
  const rows = await unfinishedUpgradeRows(context, projectId);
  if (rows === undefined) return undefined;
  const decoded = decodeStrictResult(Schema.Array(unfinishedUpgradeSchema), rows);
  if (Result.isFailure(decoded) || decoded.success.length > 1) {
    throw new ProjectStorageBrokenError("Project Storage upgrade marker is invalid.");
  }
  return decoded.success[0];
}

/** The registry agrees: registration on S, S equal to the marker copy, T staging at S's place. */
async function registryProvesUnfinished(
  client: LocalLibsqlClient,
  upgrade: UnfinishedUpgrade,
): Promise<boolean> {
  const agreeing = await client.execute({
    sql: `SELECT 1 FROM storage_upgrades AS u
      JOIN storage_registrations AS r
        ON r.storage_id = u.storage_id AND r.active_generation_id = u.source_generation_id
      JOIN storage_generations AS t
        ON t.storage_id = u.storage_id AND t.generation_id = u.target_generation_id
      WHERE u.upgrade_id = ? AND u.state = 'in-progress' AND t.creation_state = 'staging'
        AND t.location_id = u.location_id AND t.create_request_id = u.upgrade_id
        AND u.target_generation_id = ? AND u.source_generation_id = ?`,
    args: [upgrade.upgradeId, upgrade.targetGenerationId, upgrade.sourceGenerationId],
  });
  if (agreeing.rows.length !== 1) return false;
  return sourceMatchesMarker(client, upgrade.upgradeId);
}

async function proveUnfinishedUpgrade(
  context: UpgradeAdapterContext,
  upgrade: UnfinishedUpgrade,
): Promise<UnfinishedProof> {
  const client = await context.applicationClient();
  if (!(await registryProvesUnfinished(client, upgrade))) return { status: "unproven" };
  const chain = await upgradeChainFor(client, upgrade.storageId);
  const retainedGenerationIds = [upgrade.sourceGenerationId, ...chainRetainedGenerationIds(chain)];
  const proven = await upgradeOutputIsProven({
    projectRoot: context.paths.forCreation(upgrade.projectId, upgrade.targetGenerationId)
      .projectRoot,
    targetGenerationId: upgrade.targetGenerationId,
    retainedGenerationIds,
  });
  return proven ? { status: "proven", retainedGenerationIds } : { status: "unproven" };
}

/** Deletes T's staging row and the in-progress marker, guarded, in one transaction. */
async function releaseUnfinishedUpgrade(
  context: UpgradeAdapterContext,
  upgrade: UnfinishedUpgrade,
): Promise<void> {
  const client = await context.applicationClient();
  await withWriteTransaction(client, async (transaction) => {
    const target = await transaction.execute({
      sql: `DELETE FROM storage_generations WHERE generation_id = ? AND creation_state = 'staging'
        AND create_request_id = ? AND EXISTS (SELECT 1 FROM storage_registrations AS r
          JOIN storage_upgrades AS u ON u.storage_id = r.storage_id
          WHERE u.upgrade_id = ? AND u.state = 'in-progress'
            AND r.active_generation_id = u.source_generation_id)`,
      args: [upgrade.targetGenerationId, upgrade.upgradeId, upgrade.upgradeId],
    });
    const marker = await transaction.execute({
      sql: "DELETE FROM storage_upgrades WHERE upgrade_id = ? AND state = 'in-progress'",
      args: [upgrade.upgradeId],
    });
    if (target.rowsAffected !== 1 || marker.rowsAffected !== 1) {
      throw new ProjectStorageBrokenError("Project Storage upgrade release does not agree.");
    }
  });
}

const completedUpgradeSchema = Schema.Struct({
  upgradeId: generationRowSchema.fields.createRequestId,
  sourceGenerationId: generationRowSchema.fields.generationId,
  targetGenerationId: generationRowSchema.fields.generationId,
  sourceCreateRequestId: generationRowSchema.fields.createRequestId,
  sourceCreatedAt: generationRowSchema.fields.createdAt,
});
export type CompletedUpgrade = typeof completedUpgradeSchema.Type;

/**
 * The completed upgrades of a Storage as one chain, root first, checked by the registry's chain
 * rule. A registry head older than the upgrade table has none.
 */
export async function upgradeChainFor(
  client: Pick<LocalLibsqlClient, "execute">,
  storageId: GenerationRow["storageId"],
): Promise<readonly CompletedUpgrade[]> {
  const table = await client.execute(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'storage_upgrades'",
  );
  if (table.rows.length === 0) return [];
  const [upgrades, registry] = await Promise.all([
    client.execute({
      sql: `SELECT upgrade_id AS upgradeId, source_generation_id AS sourceGenerationId,
        target_generation_id AS targetGenerationId,
        source_create_request_id AS sourceCreateRequestId, source_created_at AS sourceCreatedAt
        FROM storage_upgrades WHERE storage_id = ? AND state = 'completed'`,
      args: [storageId],
    }),
    readUpgradeChainRegistry(client, storageId),
  ]);
  const chain = orderUpgradeChain({
    links: decodeStrict(Schema.Array(completedUpgradeSchema), resultObjects(upgrades)),
    ...registry,
  });
  if (chain === undefined) {
    throw new ProjectStorageBrokenError("Project Storage upgrade chain is inconsistent.");
  }
  return chain;
}

const upgradedCreateSchema = Schema.Struct({
  projectId: generationRowSchema.fields.projectId,
  createRequestFingerprint: generationRowSchema.fields.createRequestFingerprint,
});
export type UpgradedCreateRequest = typeof upgradedCreateSchema.Type;

/** The original create request of a generation a completed upgrade superseded, if any. */
export async function upgradedCreateRequest(
  client: Pick<LocalLibsqlClient, "execute">,
  createRequestId: GenerationRow["createRequestId"],
): Promise<UpgradedCreateRequest | undefined> {
  const table = await client.execute(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'storage_upgrades'",
  );
  if (table.rows.length === 0) return undefined;
  const result = await client.execute({
    sql: `SELECT project_id AS projectId,
      source_create_request_fingerprint AS createRequestFingerprint
      FROM storage_upgrades WHERE source_create_request_id = ? AND state = 'completed'`,
    args: [createRequestId],
  });
  const [row, ...others] = decodeStrict(Schema.Array(upgradedCreateSchema), resultObjects(result));
  if (others.length > 0) {
    throw new ProjectStorageBrokenError("Create request authority is not unique.");
  }
  return row;
}
