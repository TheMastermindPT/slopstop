import {
  CanonicalDatabaseLineageIdSchema,
  decodeStrict,
  ProjectIdSchema,
  ProjectStorageCreateRequestIdSchema,
  RuntimeDatabaseLineageIdSchema,
  Sha256HexSchema,
  StorageGenerationIdSchema,
  StorageIdSchema,
  TrimmedNonEmptyTextSchema,
} from "@slopstop/protocol";
import { Schema } from "effect";
import { utcInstantSchema } from "./project-storage-node-schemas.js";

export const projectStorageManifestFilename = "manifest.json";
export const canonicalDatabaseFilename = "slopstop.db";
/** The runtime database file of every new generation (manifest version 3). */
export const runtimeDatabaseFilename = "runtime.db";
/** The runtime database file of every generation with manifest version 1 or 2. */
export const legacyRuntimeDatabaseFilename = "mastra.db";
export const canonicalWriterLeaseFilename = ".slopstop-writer.lock";
/** The manifest version of every new generation, created or upgraded. */
export const currentManifestVersion = 3;

/** The last canonical schema that a generation with manifest version 1 or 2 can have. */
const lastLegacyCanonicalSchemaVersion = 4;

const safeNonnegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);
const activationBaselineSchema = Schema.Struct({
  algorithm: Schema.Literal("sha256"),
  sizeBytes: safeNonnegativeIntegerSchema,
  sha256: Sha256HexSchema,
});

const manifestIdentityFields = {
  projectId: ProjectIdSchema,
  storageId: StorageIdSchema,
  generationId: StorageGenerationIdSchema,
};
const manifestTrailerFields = {
  producingApplicationVersion: TrimmedNonEmptyTextSchema,
  createdAt: utcInstantSchema,
};

const canonicalEntryFields = {
  kind: Schema.Literal("canonical"),
  databaseLineageId: CanonicalDatabaseLineageIdSchema,
  filename: Schema.Literal(canonicalDatabaseFilename),
  formatVersion: safeNonnegativeIntegerSchema,
  schemaVersion: safeNonnegativeIntegerSchema,
  lastMigrationId: TrimmedNonEmptyTextSchema,
  activationBaseline: activationBaselineSchema,
};
const canonicalEntrySchema = Schema.Struct(canonicalEntryFields);
const legacyCanonicalEntrySchema = Schema.Struct({
  ...canonicalEntryFields,
  schemaVersion: safeNonnegativeIntegerSchema.check(
    Schema.isLessThanOrEqualTo(lastLegacyCanonicalSchemaVersion),
  ),
});

const runtimeHeadFields = {
  adapterFormatVersion: safeNonnegativeIntegerSchema,
  adapterSchemaVersion: safeNonnegativeIntegerSchema,
  adapterLastMigrationId: TrimmedNonEmptyTextSchema,
};
const runtimeEntrySchema = Schema.Struct({
  kind: Schema.Literal("runtime"),
  databaseLineageId: RuntimeDatabaseLineageIdSchema,
  filename: Schema.Literal(runtimeDatabaseFilename),
  ...runtimeHeadFields,
  activationBaseline: activationBaselineSchema,
});
const legacyRuntimeEntrySchema = Schema.Struct({
  kind: Schema.Literal("runtime"),
  databaseLineageId: RuntimeDatabaseLineageIdSchema,
  filename: Schema.Literal(legacyRuntimeDatabaseFilename),
  ...runtimeHeadFields,
  mastraMigrationHead: Schema.Null,
  activationBaseline: activationBaselineSchema,
});

const legacyDatabaseEntries = {
  canonical: legacyCanonicalEntrySchema,
  runtime: legacyRuntimeEntrySchema,
};
const databaseEntries = { canonical: canonicalEntrySchema, runtime: runtimeEntrySchema };

const initialCreateProvenanceSchema = Schema.Struct({
  kind: Schema.Literal("initial-create"),
  createRequestId: ProjectStorageCreateRequestIdSchema,
  sourceGenerationId: Schema.Null,
  storageOperationId: Schema.Null,
});
const stagedUpgradeProvenanceSchema = Schema.Struct({
  kind: Schema.Literal("staged-upgrade"),
  createRequestId: ProjectStorageCreateRequestIdSchema,
  sourceGenerationId: StorageGenerationIdSchema,
  storageOperationId: ProjectStorageCreateRequestIdSchema,
}).check(
  Schema.makeFilter(
    (provenance) =>
      provenance.storageOperationId === provenance.createRequestId ||
      "Upgrade storage operation must equal its create request.",
  ),
);

const emptyProgressFields = {
  projectSequence: Schema.Literal(0),
  runtimeWaterline: Schema.Literal(0),
};
const progressFields = {
  projectSequence: safeNonnegativeIntegerSchema,
  runtimeWaterline: safeNonnegativeIntegerSchema,
};

const ProjectStorageManifestV1Schema = Schema.Struct({
  manifestVersion: Schema.Literal(1),
  ...manifestIdentityFields,
  provenance: initialCreateProvenanceSchema,
  ...legacyDatabaseEntries,
  ...emptyProgressFields,
  ...manifestTrailerFields,
});

const ProjectStorageManifestV2Schema = Schema.Struct({
  manifestVersion: Schema.Literal(2),
  ...manifestIdentityFields,
  provenance: stagedUpgradeProvenanceSchema,
  ...legacyDatabaseEntries,
  ...progressFields,
  ...manifestTrailerFields,
});

const ProjectStorageManifestV3CreatedSchema = Schema.Struct({
  manifestVersion: Schema.Literal(3),
  ...manifestIdentityFields,
  provenance: initialCreateProvenanceSchema,
  ...databaseEntries,
  ...emptyProgressFields,
  ...manifestTrailerFields,
});

const ProjectStorageManifestV3UpgradedSchema = Schema.Struct({
  manifestVersion: Schema.Literal(3),
  ...manifestIdentityFields,
  provenance: stagedUpgradeProvenanceSchema,
  ...databaseEntries,
  ...progressFields,
  ...manifestTrailerFields,
});

const ProjectStorageManifestSchema = Schema.Union([
  ProjectStorageManifestV1Schema,
  ProjectStorageManifestV2Schema,
  ProjectStorageManifestV3CreatedSchema,
  ProjectStorageManifestV3UpgradedSchema,
]);
export type ProjectStorageManifest = typeof ProjectStorageManifestSchema.Type;

/** The runtime file names of a generation: the one its manifest version uses, and the other. */
export type RuntimeFilenames = Readonly<{ own: string; other: string }>;

type ManifestVersionFacts = Readonly<{ runtime: RuntimeFilenames; backupVersion: 1 | 2 }>;

const legacyVersionFacts: ManifestVersionFacts = {
  runtime: { own: legacyRuntimeDatabaseFilename, other: runtimeDatabaseFilename },
  backupVersion: 1,
};

/**
 * What each manifest version means, stated per version and never relative to the current one: a
 * new version does not compile until it says so here, and older ones keep their meaning.
 */
const manifestVersionFacts: Readonly<
  Record<ProjectStorageManifest["manifestVersion"], ManifestVersionFacts>
> = {
  1: legacyVersionFacts,
  2: legacyVersionFacts,
  3: {
    runtime: { own: runtimeDatabaseFilename, other: legacyRuntimeDatabaseFilename },
    backupVersion: 2,
  },
};

/** The one answer to which runtime file name a generation uses, by its manifest version. */
export function runtimeFilenamesFor(
  manifest: Pick<ProjectStorageManifest, "manifestVersion">,
): RuntimeFilenames {
  return manifestVersionFacts[manifest.manifestVersion].runtime;
}

export function parseProjectStorageManifest(source: string): ProjectStorageManifest {
  const json: unknown = JSON.parse(source);
  return decodeStrict(ProjectStorageManifestSchema, json);
}

export function serializeProjectStorageManifest(input: unknown): string {
  const manifest = decodeStrict(ProjectStorageManifestSchema, input);
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

const backupIdentityFields = {
  kind: Schema.Literal("pre-upgrade-backup"),
  backupId: ProjectStorageCreateRequestIdSchema,
  projectId: ProjectIdSchema,
  storageId: StorageIdSchema,
  sourceGenerationId: StorageGenerationIdSchema,
};

/** The backup of a generation with manifest version 1 or 2. */
const ProjectStorageBackupManifestV1Schema = Schema.Struct({
  manifestVersion: Schema.Literal(1),
  ...backupIdentityFields,
  ...legacyDatabaseEntries,
  ...progressFields,
  ...manifestTrailerFields,
});

/** The backup of a generation with manifest version 3. */
const ProjectStorageBackupManifestV2Schema = Schema.Struct({
  manifestVersion: Schema.Literal(2),
  ...backupIdentityFields,
  ...databaseEntries,
  ...progressFields,
  ...manifestTrailerFields,
});

const ProjectStorageBackupManifestSchema = Schema.Union([
  ProjectStorageBackupManifestV1Schema,
  ProjectStorageBackupManifestV2Schema,
]);
export type ProjectStorageBackupManifest = typeof ProjectStorageBackupManifestSchema.Type;

/** The backup manifest version for a source generation, by the source's manifest version. */
export function backupManifestVersionFor(
  source: Pick<ProjectStorageManifest, "manifestVersion">,
): ProjectStorageBackupManifest["manifestVersion"] {
  return manifestVersionFacts[source.manifestVersion].backupVersion;
}

/** Decodes a pre-upgrade backup manifest strictly; it holds no paths or credentials. */
export function parseProjectStorageBackupManifest(source: string): ProjectStorageBackupManifest {
  const json: unknown = JSON.parse(source);
  return decodeStrict(ProjectStorageBackupManifestSchema, json);
}

export function serializeProjectStorageBackupManifest(input: unknown): string {
  const manifest = decodeStrict(ProjectStorageBackupManifestSchema, input);
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
