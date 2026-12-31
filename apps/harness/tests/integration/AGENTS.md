# Harness Integration Tests

## Responsibility

Tests that drive real adapters: disk trees, `node:sqlite` worker clients, Git and Node child processes, and the gate scripts. They import production code from `../../src/*`, never the built artifact, and never run in the fast gate.

## Architectural Dependencies

- Vitest, split into three projects by `/vitest.integration.config.ts` (`pnpm test:integration`, part of `check:deep`).
- `@slopstop/protocol` `decodeStrict` for fixed IDs and peer messages; `effect` `TestClock` and `Latch`.

## Consumers

Run by `check:deep:portable` and `check:deep:posix`. Nothing imports these files.

## Module Structure

- Shared fixtures: `project-storage-runtime-fixture.ts` (roots, create request, transport, cleanup), `project-storage-create-fixture.ts` (mostly the S4 switch contract), `conformance-counter-command.ts` (settlement composition, fault hooks, the counter command).
- Child-process peers: `*-peer.mjs` plus `registration-peer-loader.mjs`, `registration-peer-fixture.ts`.
- `canonical-*`: writer lease, recovery, reconciliation, command repository, fence, activation, switch, settlement.
- `project-storage-*` and `project-upgrade-*`: create, open, transaction, upgrade steps, faults, recovery, rename retry; `*-cases.ts` and `*-faults.ts` hold data.
- `registration-*`, `registry-*`, `project-registration*`: Git discovery, consent, identity, list, bootstrap, recovery.
- `conversation-*`, `application-database-authority*`, `local-database-worker-*`, runtime and bootstrap tests.
- Gate and infra tests: `effect-gate-real-compiler`, `gate-entry-alias`, `trace-94*`, `rename-when-released.ts`, `temporary-root.ts`.

## Three Projects (Split By Load)

- `harness-integration`: `**/*.test.ts` minus the two lists below; 15 s, 50% workers, group 0.
- `harness-registration`: files matched by `vitest.registration-files.ts`; 2 workers, group 1.
- `harness-native-long`: the explicit list in `vitest.native-long-files.ts`; 2 workers, group 2 (last).

A file named `registration-*` or added to the native-long list moves into a 2-worker project. Per-test timeouts override the project default; check the effective one before reporting margins.

## Peer Process (Loader First, IPC Back)

```ts
const child = spawn(process.execPath, ["--experimental-transform-types",
  fileURLToPath(new URL("./x-peer.mjs", import.meta.url)), root, migrations, checkpoint],
  { stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true });
// stderr goes into every rejection; finally: kill only this child, await close
```

The peer's first line is `import "./registration-peer-loader.mjs"`; it reads `process.argv.slice(2)` and reports with `process.send({ kind, ... })`.

## Windows Renames (Retry Or Name The Holder)

Rename a folder SQLite touched with `renameWhenReleased` (10 tries, 50 ms apart, only while `isHeldFileError`) or `renameNamingHolder` (one try; on EPERM it throws with the `handle.exe` holder output, and a missing tool says "not found", never empty).

## Critical Invariants and Boundaries

- Temporary roots: new tests use `mkdtemp(join(tmpdir(), "slopstop-<area>-"))` and remove the root in `afterEach` with `rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })`. `temporaryRoot()` (`%TEMP%\opencode\...`) is legacy.
- Fixtures decode fixed values at module load and build expected results with helpers; never read the expected value back from the code under test.
- Kill only the child process the test created.
- Reclassification: tests on real disk, database or worker threads belong here. The coordinator may approve a move alone when assertions are unchanged and the case count and name multiset match.
- New or touched tests use `Deferred`/`Latch` and `TestClock`; `switchDeferred` and hand-rolled `new Promise` gates are legacy.

<important if="adding an integration test with a fixture or a peer">
1. Fixture in `<area>-fixture.ts`: fixed decoded IDs and times, expected-result builders, re-exports from `project-storage-runtime-fixture.ts`.
2. A `slopstop-*` temporary root with `afterEach` cleanup.
3. Peer as `<area>-peer.mjs`: loader import first, argv inputs, fixed IDs and clock, `process.send` at checkpoints.
4. Rows as `it.for([...] as const)("… $name", { timeout: projectStorageIntegrationTimeout }, …)`; call `owner.stop()` in `finally`.
5. Long or registration-only files go into `vitest.native-long-files.ts` or match `vitest.registration-files.ts`.
</important>
