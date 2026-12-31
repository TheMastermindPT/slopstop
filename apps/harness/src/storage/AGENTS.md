# Harness Storage

## Responsibility

All harness persistence: the installation `application.db` (registry, registration journals, upgrade markers), each Project Storage generation (`slopstop.db`, `runtime.db`, `manifest.json`) with create, open, safe mode and staged upgrade, and the canonical single-Writer machinery (OS writer lease, fence, command ledger, recovery).

## Architectural Dependencies

- `node:sqlite` behind a `worker_threads` client (`local-libsql-worker-client.ts`). The `LocalLibsql*` names are legacy; there is no libsql package. Two serial pools: `"application"` and `"generation"`. Transactions are always `BEGIN IMMEDIATE`.
- Drizzle at build time only: `*-schema.ts` feed `drizzle-kit`, which writes `apps/harness/drizzle/<kind>/`. No runtime module imports `drizzle-orm`.
- `fs-native-extensions` for the writer byte-range lock.
- `effect` 4, partly migrated: tagged errors, `ProjectStorageLocks` service, `acquireRelease` authority, `Deferred` drains.

## Consumers

- `process-bootstrap.ts` acquires `ApplicationDatabaseAuthority` as a scoped resource and builds the Storage owner.
- `node-active-project-coordinator.ts`, `canonical-project-writer.ts`, `active-project-coordinator.ts` (lease, permits, retries).
- `conversation/*` and `registration/*` use the worker client types. Known cycles: `storage` ↔ `registration` (`repository-identity-observer.ts`) and `storage` ↔ `canonical-command-registry.ts`.

## Module Structure

- Application DB: `application-database-authority.ts`, `application-database-migration.ts`, registry rows and clients.
- Canonical DB and Writer: `canonical-schema.ts`, `canonical-command-{repository,ledger,settlement}.ts`, `canonical-writer-lease.ts`, `canonical-writer-recovery.ts`.
- Runtime DB: `runtime-schema.ts`. The file is `runtime.db` with manifest version 3 and `mastra.db` with versions 1 and 2; `runtimeFilenamesFor` in `project-storage-manifest.ts` is the only place that decides it.
- Project Storage owner: `project-storage-store.ts`, `project-storage-node-adapters.ts`, opening, filesystem authority, file adapter, rename retry, locks, transactions, manifests, errors.
- Upgrade pipeline: `project-storage-upgrade*.ts`, `generated-migrations.ts`.
- Schema specs and verification: `project-storage-database-specs.ts`, `project-storage-spec-builders.ts`, `database-schema-verifier.ts`, `generated-migration-resources.ts`, and the SQLite schema scanner.

## Locks As A Service (Per-Project Permit)

```ts
export class ProjectStorageLocks extends Context.Service<ProjectStorageLocks>()("harness/ProjectStorageLocks", {
  make: Effect.sync(() => { const { createPermit, retainProject } = createLockSet(); return {
    forCreate: (eff) => withPermitEffect(createPermit)(eff),
    forProject: (id, eff) => Effect.acquireUseRelease(Effect.sync(() => retainProject(id)),
      (r) => withPermitEffect(r.permit)(eff), (r) => Effect.sync(r.release)) }; }) }) {}
```

`createProjectStorageLocksFacade` is a temporary Promise facade (#123).

## Upgrade Steps (One Tagged Error Per Stage)

Each step is `step(pipeline, run, (cause) => new UpgradeXFailed({ cause }))`: `Effect.tryPromise` with `lifecycle.assertRunning()` before and after. `committingStep` checks only before, because a commit is durable. Codes map through `satisfies Record<Code, …>` to `projectUpgradeDiagnostics`.

## Failure Classification (One Owner)

`project-storage-node-errors.ts` owns `isSqliteBusy`, `isHeldFileError` (EACCES/EPERM/EBUSY), `isUnavailableStorageError` and `storageFailureFor`. Every failure normalizes to `ProjectStorageBrokenError` or `ProjectStorageUnavailableError`. `runClassifiedWriteTransaction` reports `not-attempted | uncertain | acknowledged`; a commit failure is "uncertain", never "failed clean".

## Critical Invariants and Boundaries

- NO hand edit of generated SQL: change `*-schema.ts`, run `pnpm db:generate:<kind>`, then `pnpm check:migrations`.
- NO non-additive upgrade: only `CREATE TABLE` and `CREATE [UNIQUE] INDEX`, built in staging, verified, sealed and switched atomically. A failure before the switch discards only proven output; after the switch the answer stays "upgraded".
- NO second Writer: the OS lock on byte 0 of `.slopstop-writer.lock` is the only permission to become Writer (ADR 0006); on Windows `EBUSY` is `contended`.
- NO create over prior state: create proceeds only with zero prior-state witnesses; roots are canonicalized and symlinks refused.
- NO opening failure shown as an empty Project: it enters safe mode.
- Application DB writes are serialized in-process only; cross-process writes are not coordinated.
- Legacy to leave alone, not copy: the Promise worker broker (waivers EW4/EW5) and `withWriteTransaction` that throws.

<important if="changing a database schema or adding a migration">
1. Edit `*-schema.ts` and run `pnpm --filter @slopstop/harness db:generate:<kind>`.
2. Bump `schemaVersion` and add tables, columns, checks and indexes to `DatabaseSpec` (schema N has exactly N migrations); for application, update `knownPreviousHeads`.
3. For canonical, add a `pinnedCanonicalSuccessors` entry with the statements hash.
4. Run `pnpm check:migrations`.
5. Add a chained-upgrade integration test (templates: `project-storage-chained-upgrade`, `canonical-generation-four-pin`, `project-storage-conversation-schema`).
</important>

<important if="adding a storage operation">
Write it as an Effect (or a pipeline `step()`) with rename, platform and client as ports; map errors through `storageFailureFor`; serialize through `ProjectStorageLocks.forProject`; unit-test with injected ports and `TestClock`; add a real-disk test under `tests/integration/`.
</important>
