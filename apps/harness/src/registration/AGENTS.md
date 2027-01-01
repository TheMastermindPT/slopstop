# Harness Registration

## Responsibility

The Project registration flow inside the harness: folder selection and repository trust, finding and pinning Git, `git --version` then the identity queries, proposal and confirmation (reserve the Project, create its Storage), listing and removal, and re-checking a registered Project at activation. Every step is stored in the shared `application.db`.

## Architectural Dependencies

- `@slopstop/protocol`: `ProjectRegistrationRequest`/`Result` and the ID and code schemas; every result is re-decoded with `decodeStrictResult` before it leaves.
- `koffi` and Win32: Git runs as a native child through a job object, with no shell and no `node:child_process`. Only win32-x64 runs Git; other platforms get `GIT_UNAVAILABLE`.
- `effect` 4 at the edges: `step()`, the registry Effect helpers, `Deferred` tracking, `Effect.timeoutOrElse` for drains. Most owners are still Promise-based and throw `RegistryFault`.

## Consumers

- `process-bootstrap.ts` (`projectRegistrationLayer`) wires the registry, flow, owner and observer and forks `reconcileAtStart`.
- `harness-runtime.ts` takes `ProjectRegistrationFlow`; `canonicalProjectsLayer` uses the registered target and session validation.
- `storage/repository-identity-observer.ts` calls back into `windows-file-identity.ts` (a known cycle).

## Module Structure

- Flow and steps: `project-registration-flow.ts` (dispatches the steps), `registration-proposal-steps.ts`, `registration-step.ts`, `list-visibility.ts`.
- Consent and trust stores: `registration-registry.ts`, `executable-consent-store.ts`, `identity-query-consent.ts`, `repository-trust.ts`.
- Git discovery and version: `git-executable-discovery.ts`, `git-version-inspection.ts`, `version-observation-execution.ts`, `windows-version-child.ts`, `observer-limits.ts`.
- Identity queries: `repository-identity-query-owner.ts`, `identity-query-child.ts`, `identity-query-control.ts`, `identity-query-journal.ts`.
- Journals and recovery: `observer-journal.ts`, `windows-observer-absence.ts`.
- Windows identity: `windows-file-identity.ts`, `physical-identity.ts`, `executable-identity.ts`.
- Proposal, confirmation and listing: preparation, proposal and confirmation stores, `registration-storage-bootstrap.ts`, listing, `registry-database.ts`, `registry-effect.ts`, `registry-failure.ts`.

## Hardened Git Child (Allow-Listed Argv, Empty Environment)

```ts
const environment = { SystemRoot: system, PATH: [dirname(exe), System32, system].join(";"),
  HOME: dir, USERPROFILE: dir, APPDATA: dir, TEMP: dir,
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0", GIT_ALLOW_PROTOCOL: "", LC_ALL: "C" };
```

The environment never inherits `process.env`. Output is bounded at 8192 bytes per stream; past the limit the attempt is invalidated with `OBSERVATION_LIMIT_EXCEEDED`.

## Write-Ahead Journal (Intent, Child, Terminal, Outcome)

Each phase is one INSERT in its own write transaction, inputs decoded strictly first. An outcome is written only after proof of exit code, both pipes closed and an empty job tree. Settled results are never rewritten.

## Idempotent Decisions (Same Decision Or Conflict)

Look up by ID first: the same stored decision returns `recorded`; a different one fails with `REGISTRATION_IDEMPOTENCY_CONFLICT`; otherwise insert with `clock.now()`. Registry reads use `registryRead` and `withRegistryTransaction`; rows that do not decode are `REGISTRY_CORRUPT`.

## Removing The Open Project (One Turn: Check, Close, Hide)

`list-visibility.ts` does the whole removal in one turn of the coordinator's lifecycle queue (`withHeldProject`), so an opening, a switch or a stop lands before or after it.

- A held Project is closed only with `closeFirst`, which the window sends after a question that said so; without it the answer is `PROJECT_ACTIVE`.
- Order: the list is checked in its own short transaction, then the Project is closed, then it is hidden. A list that cannot change costs nobody the open Project, and nothing holds the list while the close waits for a save.
- `held.release()` is the close of a switch: it keeps what it could not close, so the next try goes on from there. It works only during its turn.
- Answers: `not-closed` (still held), `closed-not-removed` (closed, with the list's own failure) and `removed` with `closed: true`. Any other failure means that this request closed nothing.

## Critical Invariants and Boundaries

- NO Git inside a repository before trust: two-stage consent (version consent on a pinned executable, then identity-query consent bound to a validated version outcome), an `accepted` trust row and the same physical directory identity as at selection. Each query re-checks executable and directory before and after.
- NO path from the renderer: the application owner supplies the folder.
- NO path comparison for identity: compare volume, 128-bit file ID and birth time, on local NTFS only (else `IDENTITY_CAPABILITY_UNAVAILABLE`); executables also by SHA-256 with a before/after snapshot.
- NO new work while an observer is unsettled: `OBSERVER_CLEANUP_UNCONFIRMED`. A missing owner settles only on proven absence; an unconfirmed cleanup is `pending-recovery`, never `closed`.
- NO internal detail on the wire: `failureOf()` keeps only wire fields.
- Legacy to leave alone, not copy: `throw`/`try-finally` owners and the waived `new Promise` deadline races EW1 and EW3.

<important if="adding a registration step or outcome">
1. Protocol: add the request variant and result code in `project-registration-flow-protocol.ts`; a code missing there decodes to `INTERNAL_FAILURE` at the flow boundary.
2. Owner: a registry write transaction, or an Effect using `registryRead`/`withRegistryTransaction`.
3. Flow: an `Effect.gen` step that calls `step(() => registry.x(decodeStrict(S, {...})))`, a `case` in `dispatch` (or `dispatchProposal`), and a widened `registry` `Pick<>` in the dependencies.
4. Tests: fakes wired into `createProjectRegistrationFlow`, results through `Effect.runPromise(flow.handle(...))`, ordering gated with `Deferred`; error codes in `registration-error-contract.test.ts`.
</important>
