# Harness

## Responsibility

The transport-independent harness runtime: one utility process that decodes the bootstrap, builds every owner once on one `ManagedRuntime`, routes protocol messages to the application facades and stops them in a fixed order. This guide covers the package root, `src/` top level and `src/conversation/`; `src/storage/`, `src/registration/` and `tests/integration/` have their own guides.

## Architectural Dependencies

- `effect` 4: `Context.Service` classes, Layers, one `ManagedRuntime`, `Deferred`, `Data.TaggedError`.
- `@slopstop/protocol`: bootstrap decode, `parseDesktopMessage`, the event creators and fixed failure messages. No kernel dependency.
- `drizzle-kit` (dev, build-time migrations only), `pino` (logging), `koffi` and `fs-native-extensions` (native, kept external by the desktop Vite build).

## Consumers

- Desktop bundles `src/process-entry.ts` as `harness.cjs` and starts it with `utilityProcess.fork`; it never imports harness source. The entry receives a `MessagePort` plus the bootstrap through `parentPort`.
- `src/index.ts` exports factories, but no workspace package imports `@slopstop/harness`.

## Module Structure

- Process edge: `process-entry.ts` (the only module with top-level side effects), `process-connection.ts`, `process-shutdown.ts`, `process-fatal-diagnostics.ts` (summary by tag or kind, never message, path or stack), `harness-logger.ts`.
- Composition: `process-bootstrap.ts` declares every service, builds every Layer, wires `harnessServicesLayer` and owns the only `ManagedRuntime.make`.
- Routing and stop order: `harness-runtime.ts` (`startHarnessRuntime`, command families, shutdown order).
- Canonical Project lifecycle: `active-project-coordinator.ts`, `canonical-project-application.ts`, `canonical-project-writer.ts`, `active-work-admission.ts`, `canonical-command-registry.ts`.
- Other facades and support: `project-storage-application.ts`, `workspace-application.ts`, `harness-request-diagnostics.ts`, `effect-rejection.ts`, `utc-clock.ts`.
- `src/conversation/`: Effect store programs, strict row decode, `Busy`/`Broken` errors, the save path.
- `src/execution/`: Claude's replies.
  - The owner: `reply-contract.ts` (its interface and types), `reply-owner.ts` (from a start to its rest), `reply-register.ts` (every attempt this process knows), `reply-ends.ts` (stores ends: three tries, or one while the Project is left).
  - Storage: `reply-attempt-store.ts` (one start and one end, through the Project's writer), `reply-attempt-rows.ts`, `reply-reads.ts` (pages, texts and what a reply is made from). `active-project-replies.ts` turns requests into results.
  - Claude's program: `claude-cli-discovery.ts` (where it is), `claude-cli-launch.ts` (its exact arguments and environment), `claude-cli-process.ts` and `windows-process-tree.ts` (the process and everything it starts), `claude-session.ts` (time limits and stop), `claude-session-reader.ts` (what each line means), `reply-prompt.ts` (what Claude is told), `reply-text.ts`.
- Configs and scripts: three `drizzle.*.config.ts`, the Vitest project configs, gate scripts in `scripts/` behind `gate-entry.mjs`.

## Services And Layers (One Declaration Site)

```ts
class ProcessClock extends Context.Service<ProcessClock, UtcClock>()("slopstop/harness/ProcessClock") {}
const harnessServicesLayer = canonicalProjectsLayer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(projectStorageLayer, projectRegistrationLayer, claudeRepliesLayer),
  ),
  Layer.provideMerge(applicationDatabaseLayer), /* ... */);
```

Tag strings are `"slopstop/harness/<Name>"`. A broken invariant inside a Layer uses `Effect.orDie`; background work in a Layer uses `Effect.forkScoped`.

## Result Envelopes (Status Plus Stable Code)

Every result is built through `decodeStrict(ResultSchema, {...fields, request})` with a discriminated `status` and `diagnostic: {code, message}`. Facades re-check outgoing results with `validatedResult` (strict decode plus request correlation). Unexpected failures become the fixed `HARNESS_INTERNAL_FAILURE`.

## Message Dispatch (Parse, Route, Answer, Then Sequence)

`parseDesktopMessage` runs first; a failed parse sends `PROTOCOL_MESSAGE_INVALID` or `PROTOCOL_VERSION_UNSUPPORTED`. Messages route by family through `Extract<DesktopMessage, {command: ...}>` guards. Metadata is taken after the answer settles, so sequence numbers follow emission order. A throwing handler is caught once and reported through `requestDiagnostics.requestFailed`.

## Replies (One Owner, Never Admitted Work)

- The start is stored before Claude's program runs; a start that is not stored, or not confirmed, runs nothing. The end is stored once; while it is not, the register keeps the text and no new reply starts in that Project.
- A release tells the owner to stop first (`replies.leave`) and only then waits for admitted work, so a switch never waits for a whole reply. A stop also ends the search and the opening of Claude's program: then nothing is started. Asking for a reply, its running text and a stop are not admitted work.
- At an opening for writing, and again before each start, the attempts that nothing runs are ended as `interrupted`.
- Text of a conversation is data: it goes to Claude as JSON behind a fixed sentence, never raw.
- No test may find the person's own Claude: `vitest.config.ts`, the three integration configurations and `vitest.reply-mutation.config.ts` call `sealClaudeSearch()`. Any new configuration whose tests can start a reply must call it too, for mutation as well.

## Critical Invariants and Boundaries

- NO second runtime: `ManagedRuntime.make` appears only in `launchOnProcessRuntime`; dispose is bounded (500 ms).
- NO interruption reported as clean, and no reconciliation failure swallowed (degrade-distinguishes-broken).
- NO import from `apps/desktop`; only kernel-free protocol imports.
- Generated migrations are checked by `pnpm check:migrations` (in `check:deep`); see `src/storage/AGENTS.md`.
- Legacy to leave alone, not copy: facades that `throw` tagged errors, `checkHarnessBootstrap` plain `Error`s, `vi.useFakeTimers` and hand-rolled `new Promise` gates in root tests.

<important if="adding a new harness command end to end">
1. Protocol: command schema, result event, result schema with status and codes, `create*` builders and protocol tests.
2. Logic: an `Effect.fn` program returning `decodeStrict(ResultSchema, {...fields, request})`; expected failures are `Data.TaggedError` values mapped to a status.
3. Facade: add the method to the owner interface and wrap it in `validatedResult`; a new owner gets a service and Layer in `process-bootstrap.ts`.
4. Dispatch: add the literal to a family `Extract`, its guard and a handler branch that sends the result event.
5. Tests: a red behavior test through `startRuntime(TestTransport)` in `harness-runtime.test.ts`, unit tests with port fakes that fail with `Effect.fail`, real SQLite in `tests/integration/`.
</important>

<important if="writing harness unit tests">
- Unit tests live beside source; the `harness` project runs `src/**/*.test.ts` and `scripts/**/*.test.mjs` on threads with `isolate: false`.
- Use `TestClock` for time, not `vi.useFakeTimers`, in new or touched tests; use `Deferred` or `Latch`, not `new Promise` gates.
- Real disk, database or worker threads belong in `tests/integration/`.
</important>
