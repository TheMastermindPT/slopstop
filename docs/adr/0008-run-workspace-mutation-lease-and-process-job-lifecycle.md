# ADR 0008: Run Workspace, Mutation Lease, And Process Job Lifecycle

- Status: Accepted; amended 2026-10-16 by note (Accepted); amended 2026-12-23 (see Amendment 1, Accepted)
- Date: 2026-08-26
- Decision owners: Pedro Mesquita

## Note (2026-10-16): amended by the #99 phase 2 amendment set (Accepted)

Status: Accepted (2026-10-16). Source: [ADR 0011 Amendment 1](0011-approved-run-preparation-and-amendment-authority.md); decisions log §90-§98. Line references (`:N`) point to this ADR as accepted before the note (commit `1b2256a`). No sentence above is rewritten.

- :72-75 (checkpoints, pause and cancellation): a **Worker hold checkpoint** applies the Worker stop checkpoint proof of :74 to one held in-flight Worker, without terminal stop. It allows that Worker to become `paused` under a task hold while the rest of the Run continues. It is not a Run pause and does not require a Run Safe checkpoint.
- :34, :52 and :56 are unchanged: the Run-absent read-only Project agent has no Run workspace and no tools. How a Run-absent governed CLI session is launched, and whether it is a Process job under :50-52, is decided in issue [#136](https://github.com/TheMastermindPT/slopstop/issues/136) with the C2 CLI work (decisions log §97, K6).

## Context

ADR 0007 gives each Run an exact Run-workspace reference and fingerprint waterline, but deliberately leaves checkout mechanics, Process jobs, and effect records to a dedicated owner decision. The product must support observation of the current checkout, explicitly authorized editing of that checkout, and isolated Git worktrees without allowing concurrent workers, external edits, process failure, or application restart to blur attribution. ADR 0005 also requires uncertain effects to remain visible, while ADR 0006 reserves application Workspace identity for a different protocol boundary.

The existing `Workspace` protocol and ADR 0006 `workspaces` identity are the application boundary for Conversation, Frame, and Memory projections. This decision therefore names the separate Execution aggregate `Run workspace`; its types use `RunWorkspaceId` and its physical tables use the `run_workspace` prefix rather than overloading application Workspace identity.

ADR 0015 later preserves one logical Run workspace per Run but replaces this decision's singular physical-resource binding and Worker-only mutation lease with a typed physical-resource collection and one Repository mutation-lease owner union shared by Run resources and Integration targets. The revised clauses below state the combined current contract.

## Decisions

### Aggregate And Resource Identity

- Give each Run exactly one logical `Run workspace`. Its `RunWorkspaceId`, mode, Repository binding, and baseline are immutable, while its typed physical-resource collection grows through explicit provision and cleanup operations. A material mode or baseline change supersedes the Run instead of silently rebinding it.
- Give every physical checkout, managed worktree, composition area, Candidate materialization, and validation copy its own `RunWorkspaceResourceId`. Derive its canonical `RepositoryResourceKey` from Repository binding, Git common directory, and worktree administrative identity, never from a path alone.
- Permit several read-only Run workspaces or resources to reference one physical resource at the same accepted fingerprint. Apply read claims and mutation exclusivity to the Repository resource key so separate logical or physical identities cannot bypass coordination.
- Treat the current normalized path as observed location data. A move, disappearance, administrative mismatch, or repair changes location or health, not Run workspace identity.

### Modes And Provisioning

- Use the closed v1 mode vocabulary `current-checkout-read-only`, `current-checkout-editable`, and `isolated-worktree`.
- Let a read-only current checkout start from an exact clean or dirty fingerprint. Let an editable current checkout start dirty only after the user explicitly approves that exact baseline. Never copy dirty current-checkout state into an isolated worktree implicitly; import requires a separate attributed operation.
- Provision isolated worktrees under an application-managed root in Electron `userData`, from one exact baseline commit and, when needed, reconstruct the bound immutable Task-input manifest before the resource becomes ready. Any managed branch is an adapter detail and never result, Composition, Candidate, or Integration authority. Before creation, inspect `git worktree list --porcelain`, verify the Git common directory, baseline commit, branch availability when used, target absence, input manifest, and prior-state witnesses. A failed selected mode blocks the Run and never falls back to a weaker mode.
- Create, verify, and then lock a managed worktree with an identifying reason. The Git lock protects administrative metadata from pruning; it is not a file-mutation lock and grants no SlopStop authority.
- Keep the logical Run-workspace identity, mode, baseline, and current fingerprint waterline directly queryable, but derive its health and lifecycle projection from the Run plus its typed physical resources; it has no independently mutable status family. Give each physical Run-workspace resource the lifecycle `provisioning -> ready -> active -> quiescing -> retained`, permit `ready | retained -> active`, and clean it through `retained -> cleanup-requested -> removed`. ADR 0015 permits `cleanup-requested -> retained` only through explicit cancellation before cleanup Effect `started`. `removed` is terminal. Keep `missing`, `conflicting`, `broken`, and `recovery-required` as distinct resource states that never degrade to removed, clean, or newly provisioned.

### Read Claims And Mutation Leases

- Give every read-only Process job a short-lived read claim bound to one exact Run-workspace resource, Repository resource key, and accepted fingerprint. Mutation admission closes incompatible read dispatch, waits for active read jobs to finish or be cancelled, captures a fresh fingerprint, and only then attempts an atomic lease grant.
- Grant a `RepositoryMutationLeaseId` with compare-and-set under the canonical Writer. Its checked owner union names either one exact Run-workspace resource plus Worker or Execution operation principal, or one exact Integration attempt, target, Repository resource key, and target fingerprint. At most one active lease may exist for one canonical Repository resource key.
- Record each lease grant immutably and keep a directly queryable active-lease row. A lease has no time-based expiry and survives application, Waypoint parent, Worker, process, and Integration interruption. Another lease may be granted only after the earlier lease is conclusively released.
- Require every mutating Process job, workspace effect, and Integration apply to reference the active lease, exact owner arm, declared scope, and expected fingerprint. Release requires no active mutating operation, no uncertain effect, and an accepted end fingerprint or terminal Integration proof.
- Treat the lease as SlopStop coordination, not an operating-system lock. An unattributed external change closes conflicting dispatch, invalidates dependent Evidence, and puts the owning Run resource or Integration attempt into its exact blocked or recovery-required state according to effect certainty. It is never adopted into a Worker result or Candidate delta; a Run-resource retry or replacement rebuilds from the same immutable Task-input snapshot when still authorized, while a changed logical baseline requires a superseding Run.

### Fingerprint And Effect Authority

- Let Evidence own Workspace fingerprints, deltas, Recovery Journal records, effect reconciliation, and safety proofs. Execution requests captures and stores only exact Evidence references and waterlines; it does not compute a competing fingerprint or effect ledger.
- Let Execution own Run workspaces, their resource collection, read claims, Run-resource lease use, Process jobs, ADR 0016 Language process sets, ready waterlines, checks and operation attempts, checkpoints, and recovery orchestration. Integration owns its target-side lease use and alone applies an immutable Candidate delta to its target. The Application coordinator owns the common lease identity and checked owner union.
- Describe each committed action with a `DeclaredEffectSet` using ADR 0013's sole closed class and `EffectResourceKeyKind` vocabularies. This ADR does not copy or extend those lists. Workspace or Git effects require the matching Repository mutation lease. Process launch, external cost or state, and credential access require a Recovery Journal entry even when the checkout remains read-only.
- Derive read-only or mutating behavior from a versioned Capability, never from a Worker assertion or executable name. Verify before and after fingerprints. Any undeclared path, Git, local, or external effect is `PROCESS_EFFECT_SCOPE_VIOLATION`, closes dispatch, and requires remediation even when the process exits zero.
- Bind old Evidence permanently to its original fingerprint. A reader may finish local computation after a later mutation, but its result is stale before acceptance and must be reproduced against the newer fingerprint unless an accepted family contract, such as ADR 0016 Language observations, proves a narrower complete dependency closure and the mutation is outside every member. Whole-resource fallback retains the conservative stale rule.

### Process Job Authority And Lifecycle

- Make the deterministic Application coordinator the sole authority that creates and launches operating-system processes. Waypoint parents, Workers, and typed Execution operation owners submit bounded requests; they never call a shell, repository tool, analyzer, or process API directly.
- Use the Process-job lifecycle `queued`, `starting`, `running`, `cancel-requested`, `exited`, `failed-to-start`, `timed-out`, `output-limit-exceeded`, `cancelled`, and `interrupted`. The last six states are terminal. `exited` records an exit code but does not claim semantic or effect success. `interrupted` means trusted process observation was lost.
- Bind each Process job to Project, Run, Run workspace, physical resource, Capability version, policy epoch, Command ID, command fingerprint, declared effect set, timeout, output policy, and any required lease and Recovery Journal entry. Use one checked principal union: an exact Worker or an ADR 0016 Language process generation. Record a redacted final invocation manifest, process-start identity, transitions, exit observation, artifact references, and truncation state.
- Build invocations from an executable and separate arguments. Shell use, cwd, environment names, stdin, network access, descendants, and shared caches require explicit Capability policy. Resolve secret references only at spawn and never persist secret values.
- Control the complete process tree. Cancellation first requests graceful termination, waits the Capability's grace period, then uses bounded forced termination. Classify the job as cancelled, timed out, or output-limit-exceeded only after disappearance is confirmed; otherwise classify it as interrupted.
- Stop a process when bounded output is exceeded, persist only the allowed local bytes with explicit truncation, and reconcile effects separately. Never send process output, source, model output, secrets, environment values, or full paths to Sentry.
- Keep Model and tool invocations out of Process-job state. Execution owns their distinct invocation and normalized attributed-observation records; provider, optional runtime, and tool adapters emit observations without owning execution state. For a provider effect, Execution creates and flushes the Model attempt after command and policy admission, durable Recovery Journal `started`, and ADR 0013's separately observed and accepted pre-boundary `EFFECT_STARTED_UNSETTLED` decision, immediately before the adapter boundary. That record references the decision/version and is an admitted dispatch attempt, not proof of provider invocation. The coordinator authorizes every effect through the same Capability, Command ID, command fingerprint, `DeclaredEffectSet`, and Recovery Journal rules.
- Keep ADR 0016 Language operation requests and observations outside Process-job state. Starting, stopping, or restarting their operating-system language process is a normal Process job and Effect. A read-only operation against an already ready process may use explicit `no-effect` only when its accepted Language Capability proves no repository, Git, credential, external-service, cost, or canonical mutation. Process loss invalidates readiness and in-flight attempts but does not rewrite completed Language observations.

### Idempotency And Recovery

- Require the canonical command idempotency contract for every Run-workspace resource, Repository mutation lease, checkpoint, and Process-job command. An exact retry returns the original settlement; a reused Command ID with different content is `IDEMPOTENCY_CONFLICT`.
- Consume a Process-job identity permanently once its effect reaches `started`. Never relaunch that identity. A proven-safe retry uses a new Process-job identity, Recovery Journal entry, before fingerprint, and lease proof.
- Persist and flush effect intent, then `started`. Before any Process-job `starting` record, Model attempt, consumed effectful Tool-invocation identity, spawn, or adapter crossing, append the `started-before-boundary` observation and separately accept current `EFFECT_STARTED_UNSETTLED` exactly as ADR 0013 specifies. Only then persist and flush the owner-specific boundary record, cross the physical boundary, and later persist terminal observations and after fingerprints when available. Do not promise exactly-once across the operating system or external services; use provider idempotency keys where supported and reconcile before any retry.
- For provider dispatch, persist and flush the exact Model-attempt identity after the accepted pre-boundary Effect decision and before adapter-boundary crossing. Without that pre-boundary owner, a crash after a possible external request could leave late provider evidence, usage, cost, or uncertainty unattributable. Recovery distinguishes `proven-not-started`, `provider-invocation-observed`, and `invocation-uncertain`; only `proven-not-started` is safely retryable without remote reconciliation.
- Reconcile crash windows conservatively: intent without `started`, `started` without its sequence observation, and an observation without its decision are directly distinct. Accepted pre-boundary `EFFECT_STARTED_UNSETTLED` without a Process-job `starting` record or other owner-specific boundary record has touched no physical resource and may continue only the admitted first attempt under current authority. An owner-specific boundary record without an outcome is observed or stopped because spawn or crossing may have occurred; a terminal process without an after fingerprint leaves the effect uncertain; complete Journal and fingerprint proof may reconstruct a missing checkpoint without replay.
- On startup, reconcile all nonterminal Run workspaces and resources, Repository mutation leases, Process jobs, ADR 0016 Language process generations and operation attempts, and Journal entries before runtime, Language, or Integration dispatch. Compare managed records with Git porcelain state and fresh read-only observations. Mark continuity-lost jobs interrupted, invalidate their Language ready waterlines, fence late Language results, and let Evidence classify effects before rebuilding Action availability.
- After Evidence closes an uncertain effect, only ADR 0007 `ApplyRunRecoveryReconciliation` may remove the exact Run recovery condition. Run-workspace health, fingerprints, leases, jobs, and every other blocker are recomputed before any dispatch, stopped-Worker retry, or replacement; reconciliation never implies `running` by itself.
- Define `missing` as unavailable expected path or metadata without a competing claimant, `conflicting` as an identity claimed by another resource, and `broken` as the expected identity with unusable or inconsistent Git state. Repair only after proving the same identity. Recreation, force, or adoption never substitutes for that proof.

### Checkpoints, Pause, And Cancellation

- Make a Safe checkpoint an Execution-owned durable record referencing an Evidence safety proof. It requires closed dispatch; zero in-flight Model attempts and Tool invocations; no starting, running, or cancel-requested mutating job; no active Repository mutation lease owned by the checkpointed scope; no unresolved effect; an accepted fingerprint captured after the last effect or completed compensation; settled usage and budget waterlines; and settled Writer state. Historical partial, scope-violating, or uncertain Effect outcomes remain visible but may be bounded only by an accepted Recovery safety proof over exact completed compensation and current state. `invocation-uncertain`, a nonterminal Tool invocation, or an admitted provider dispatch without a reconciled boundary makes the checkpoint unavailable even when no mutating Process job exists.
- Keep a Resume checkpoint separate. It adds the exact Resume capsule, Waypoint parent and Worker context, Capability versions, policy epoch, budgets, approvals, and Action availability inputs needed to continue. A Safe checkpoint permits quiescence and salvage; it does not by itself move a Run or Worker to another lifecycle state and does not promise resumability.
- A Worker stop checkpoint applies the same zero-in-flight Model-attempt and Tool-invocation proof to the exact Worker, plus its Process jobs, claims, leases, effects, final classifications, Workspace fingerprint, and usage. A warning-time effect snapshot is historical input only; final Evidence may refine it without requiring equality.
- Pause by persisting the Control request, closing dispatch, allowing an active mutating effect to settle, handling read-only jobs under policy, creating a Safe checkpoint, releasing the lease, and retaining the Run workspace. Confirm `paused` only from that proof. If no Resume checkpoint exists, `ResumeRun` remains unavailable rather than guessing context.
- Cancel by closing dispatch and attempting bounded process-tree termination. Keep the Run in `cancel-requested` or `recovery-required` while any effect is uncertain. A reconciled safe cancellation follows ADR 0007 to terminal `cancelled` with cause `USER_CANCELLED`; it never manufactures `failed` or deletes the Run workspace.

### Integration, Export, Discard, And Cleanup

- Retain the logical Run workspace and every referenced physical resource after Run completion, cancellation, supersession, or failure. Completion, Integration, Candidate-delta export, salvage, discard, and cleanup remain separate explicit decisions. Age or quota may block new provisioning but never delete retained work.
- Integration consumes only immutable Candidate manifests and Artifacts, never a live source resource. Integration success or conflict does not clean any Run resource automatically; exact retention holds decide eligibility independently.
- Require a Safe checkpoint and complete immutable Candidate authority for a `Candidate delta export`, including baseline, selected Worker results, manifest, provenance, hashes, and Validation state. Permit a visibly distinct recovery salvage bundle from uncertain or broken files, but never label it an integratable Candidate delta.
- Define discard of a current checkout as abandonment of SlopStop authority without reverting or deleting user files. Read-only discard removes only SlopStop's logical binding. Isolated managed resources may be removed only through exact-scope cleanup authority.
- Begin resource cleanup only after terminal applicable Run and Workers, released leases and claims, terminal Process jobs, no unresolved effects, a current Safe checkpoint where required, no live byte-requiring Task-input, unsettled Worker-result, Composition, Evidence, Validation, export, salvage, or other typed retention hold, and confirmation bound to the final fingerprint. Settled Candidate, Completion, and Integration provenance remains reachable through independently available Artifacts and manifests without retaining the physical Run resource. Treat cleanup itself as a journalled effect and mark one resource `removed` only after Git and filesystem verification.
- Unlock before removing a managed worktree. Prefer ordinary `git worktree remove`; permit one `--force` only for an explicitly confirmed dirty isolated-worktree discard whose fingerprint is rechecked immediately before removal. Never use double force. Delete a managed branch only through a separate decision and preserve any branch with unique commits by default.
- Never run `git worktree prune` automatically because it is repository-global and may affect resources SlopStop does not own. A dry run may support diagnosis, while global cleanup remains a separate explicit user action.

### Stable Failure Vocabulary

Use at least these stable failures and derive Action availability from them rather than returning a boolean or free-text error:

`WORKSPACE_NOT_READY`, `WORKSPACE_MISSING`, `WORKSPACE_CONFLICTING`, `WORKSPACE_BROKEN`, `WORKSPACE_FINGERPRINT_MISMATCH`, `WORKSPACE_EXTERNAL_CHANGE`, `REPOSITORY_MUTATION_LEASE_CONFLICT`, `REPOSITORY_MUTATION_LEASE_REQUIRED`, `REPOSITORY_MUTATION_LEASE_STALE`, `ACTIVE_READ_CLAIMS`, `PROCESS_CAPABILITY_DENIED`, `PROCESS_EFFECT_SCOPE_VIOLATION`, `PROCESS_OUTPUT_LIMIT_EXCEEDED`, `PROCESS_INTERRUPTED`, `RECOVERY_REQUIRED`, `SAFE_CHECKPOINT_UNAVAILABLE`, `RESUME_CHECKPOINT_UNAVAILABLE`, `CLEANUP_DEPENDENCIES_PRESENT`, `CLEANUP_CONFIRMATION_STALE`, and `IDEMPOTENCY_CONFLICT`.

### Physical Tables

Execution adds these owner tables to `slopstop.db` under ADR 0006's Project-scoped key, transition, command-settlement, and indexing rules:

| Family | Tables |
| --- | --- |
| Run workspace | `run_workspaces` |
| Run-workspace resources | `run_workspace_resources`, `run_workspace_coordination_resources`, `run_workspace_task_resources`, `run_workspace_composition_resources`, `run_workspace_candidate_materialization_resources`, `run_workspace_candidate_validation_resources`, `run_workspace_resource_provisioning_operations`, `run_workspace_resource_provisioning_attempts`, `run_workspace_resource_status_transitions`, `run_workspace_resource_status_transition_conditions` |
| Coordination | `run_workspace_read_claims`, `repository_mutation_leases`, `repository_mutation_lease_run_resources`, `repository_mutation_lease_integration_targets`, `repository_active_mutation_leases`, `repository_mutation_lease_releases`, `run_workspace_checkpoints` |
| Process job | `process_jobs`, `process_job_workers`, `process_job_language_generations`, `process_job_effect_scopes`, `process_job_status_transitions`, `process_job_status_transition_conditions`, `process_job_outputs` |

- Make the Run reference unique in `run_workspaces`, keep its logical mode, baseline, and fingerprint waterline directly queryable, derive its health projection without a second status authority, and permit many typed resources under `(project_id, run_workspace_id)`. A closed resource-principal discriminator plus creation and opening-integrity checks require exactly one matching typed principal child per root. Point every Run-resource claim, checkpoint, and Process-job foreign key to its exact resource. Give every Process job a closed principal discriminator and exactly one Worker or Language-process-generation child whose composite foreign key proves the same Run, Run workspace, physical resource, Capability, and policy epoch. Give each immutable lease grant candidate key `(project_id, repository_resource_key, repository_mutation_lease_id)`. Key `repository_active_mutation_leases` by Project and canonical Repository resource key, use that full candidate key to reference one grant with exactly one Run-resource or Integration-target owner child, and require the typed child to bind that same key to its exact owner resource or target through a composite foreign key. Remove the active row only in the same settlement that appends a conclusive release. None references ADR 0006 application `workspaces`.
- Reserve the `run_workspace*` family for Execution. Any later owner extension must preserve the distinct identity and cannot rename or reuse application `workspaces` as a Run workspace.
- Keep Evidence-owned fingerprints, deltas, Journal entries, reconciliations, and safety proofs in Evidence tables defined by its own decision. Execution tables hold exact composite references without copying their payloads or authority.
- Keep machine-local location and invocation details redacted or installation-local as required by the portable-export contract. No portable package may expose a full local path or credential value.

## Consequences

- Logical Run ownership and physical resource coordination remain distinct, so parallel readers cannot accidentally create parallel writers through separate workspace identities.
- Conservative Process-job and Recovery-Journal ordering may report uncertainty when no effect occurred, but it cannot safely report a started unknown effect as clean or repeat it blindly.
- Current-checkout editing remains vulnerable to external human or tool changes because a lease is coordination rather than sandboxing. Fingerprint invalidation makes that limitation visible and protects attribution.
- Retained worktrees and artifacts may consume disk space until the user acts. Explicit cleanup and quota blocking trade convenience for preservation of failed, cancelled, and uncertain work.
- Git worktree provisioning, locking, removal, branch cleanup, external-service idempotency, and process-tree control need adapter-level integration tests before implementation can claim this contract.

## Amendment 1: The Process Of A Conversation Turn

- Status: Accepted (2026-12-23)
- Date: 2026-12-23
- Decision owners: Pedro Mesquita
- Issue: [#136](https://github.com/TheMastermindPT/slopstop/issues/136)
- Implementation: not built yet; phase p2 of `docs/maps/ragnarok-v1.md` builds it

Line references in this amendment (`:N`) point to the text of this ADR as accepted before the amendment (commit `09efd7b`).

- The Application coordinator launches and stops it, like every other process (:57 unchanged).
- It is a Process job by nature: whole-tree control, a time limit, bounded output and an explicit environment apply. Its principal is the Run-absent `conversation-turn` invocation, a third arm of the principal union (:59), with no Run workspace, physical resource or lease.
- Until p3 its record is the reply attempt row. `process_jobs` and its family are deferred by name.
- The Supervisor and Project agent members are not decided here. They may use the same principal when they are built (p7).
