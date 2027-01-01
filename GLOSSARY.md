# Ragnarok Glossary

Use these terms consistently in code, schemas, tests, and UI copy. This file holds the core terms; every other domain term is defined in [`docs/glossary.md`](docs/glossary.md). A term lives in exactly one of the two files.

| Term | Meaning |
| --- | --- |
| Ragnarok | The official name of the local-first desktop coding harness previously called SlopStop. Product identity and UI/UX direction are recorded in `PRODUCT.md`. |
| SlopStop | The former provisional name of Ragnarok; references under this name denote the same product. |
| Project | One saved Git repository and its local SlopStop state. |
| Project lifecycle | The independent active or archived axis of one Project; archiving preserves identity and history and never means close, delete, ready, or healthy. |
| Project backup | A sealed, checksum-verified snapshot of both quiescent Project databases and their identity/schema manifest; it contains no raw credentials. |
| Project restore | A staged, verified activation of a Project backup for the same Project and database lineages that preserves the previously active generation. |
| Project export | A portable Project backup stored outside application data for reinstall or machine transfer; it excludes machine-local paths and raw credentials. |
| Project snapshot | One immutable backup or export with its own opaque identity, sealed manifest, and checksums over an exact Storage generation. |
| Application registry | Reconstructible installation-local location and active-generation data used to find and operate Storage; it is never canonical Project truth. |
| Canonical database | The Project's `slopstop.db`, which owns directly queryable current state, immutable Accepted revisions, command settlement, and Canonical events without requiring event replay. |
| Runtime database | The separately owned runtime database (file `runtime.db`; `mastra.db` in generations with manifest version 1 or 2), whose private runtime state cannot decide canonical Project truth. |
| Reply attempt | One Execution-owned try to answer one stored message of the person on its own conversation branch, stored as started before anything else happens and ended once as complete, stopped or failed; a new try is a new attempt with the next number. |
| Reply owner | The one part of the harness that runs replies, one at a time and never as admitted work: it knows each Reply attempt from before its start is stored until its end is stored, also after a switch. |
| Database lineage | The opaque identity of one canonical or runtime database history, preserved by same-Project restore and replaced only by a contract that explicitly permits it. |
| Canonical recovery package | An explicitly incomplete package containing verified canonical Project truth when runtime persistence is unavailable; it opens only in safe mode and requires explicit runtime reset before normal use. |
| Persistence health | The independent healthy, migration-required, recovery-required, missing, corrupt, identity-conflict, unsupported-newer, unavailable, or broken state of one canonical or runtime database. |
| Storage generation | One activated physical pairing of canonical and runtime Project persistence; restore, import, or runtime reset creates a new generation without redefining Project identity. |
| Storage operation | One durable backup, export, migration, restore, import, runtime-reset, or delete attempt whose journal and ADR 0013 `storage-operation` Effect partition remain together in `application.db`, outside every Storage generation it may alter. |
| Staged upgrade | The temporary single-marker form of the migration Storage operation (ADR 0005 amendment of 2026-10-06): one `storage_upgrades` row per upgrade until the full Storage-operation journal replaces it. |
| Pre-upgrade backup | The pre-migration backup that ADR 0005 requires, taken by a staged upgrade under `snapshots/<upgradeId>/`; both names denote the same backup. |
| Storage safe mode | The read-only Project mode entered when either database is not healthy; only diagnosis and explicit storage-recovery operations remain available. |
| Prior-state witness | Any registry record, marker, manifest, generation, database sidecar, local snapshot, or unfinished-operation journal proving that missing files must enter recovery instead of fresh initialization. |
| Deletion tombstone | The external operation witness retained while destructive Project-data deletion is incomplete; it blocks fresh initialization until deletion either completes or is recovered. |
| Strand | (Formerly Feature.) A durable objective container with its own Frame record, goals, constraints, revisions, and Waypoints; it may have one Strand coordination budget, which Execution owns. |
| Waypoint | A durable project objective; never an agent session or temporary worker task. |
| Application coordinator | Deterministic software that owns canonical project state, scheduling, policy, budgets, and recovery. |
| Forger | The single logical AI lead of one Run (formerly "Waypoint parent"; ADRs 0007-0020 and existing code identifiers keep the former name until migrated), preserving identity across safe restart, resume, compaction, runtime session replacement, and model changes. |
| Worker | One bounded, attributed, non-nesting attempt to perform an exact Delegation task. |
| Supervisor | ADR 0021 (GitHub #99): the agent above Runs that proposes how to split a user request into new or changed Waypoints (through Frame, as a map revision the user accepts), coordinates Forgers of linked Waypoints by admitting and routing cross-Waypoint dialogues, answers as Supervisor proxy for a Waypoint without a Run, and commissions deep and architecture reviews; it never changes files, approves, starts a Run, or reads code. |
| Run | One supervised attempt to perform an exact Action version on one Waypoint. |
| Action | A reusable capability such as Frame, Research, Implement, or Validate; not a mandatory pipeline stage. |
| Behavior Contract | One immutable accepted revision of the user-visible outcomes, examples, non-goals, limits, and failure behavior expected from an exact Waypoint Action. |
| Test Contract | One immutable accepted revision of the checks, oracles, commands, and Evidence required to prove exact Behavior Contract and Completion Contract clauses. |
| Composition | One deterministic operation that combines an exact predecessor-closed selection of Worker results into a downstream Task input or Candidate manifest; conflict or incomplete input creates no output authority. |
| Effect | One stable attributed identity for one immutable declared attempt to cross a local, process, repository, credential, or external-service boundary; it has exactly one closed Effect subject and keeps intent/dispatch history separate from its Evidence-owned current outcome. |
| Finding | One stable canonical Project-scoped material claim identified by `FindingId`; its current class and disposition come only from its immutable Finding decision ledger and atomic current decision pointer, never from a validator or Validation Episode. |
| Task workspace | The Evidence scope for one immutable Delegation task and Worker attempt over one exact Run workspace, sealed input snapshot, accepted start fingerprint, result fingerprint, and attributed producer; it is not another checkout or Execution aggregate. |
| Board | The canonical append-only index of ordered references to one Waypoint's conversation messages and approved typed events; it owns neither source content nor presentation. |
| Board entry | One immutable, Project-ordered reference to a Waypoint conversation message or approved typed event, with structural provenance and optional supersession but no copied source content. |
| Board position | A monotonic Project-scoped ordering value assigned by the canonical writer when it accepts a Board entry; it is separate from Board-entry identity and source time. |
| Board admission policy | The versioned canonical policy that decides which typed event references enter a Waypoint Board and which of those also appear in the Project activity feed. |
| Board read position | The monotonic highest contiguous Board position confirmed as presented in one scope; the Project feed and each Waypoint keep independent positions. |
| Typed command | A validated request that may change canonical state through the coordinator. |
| Command receipt | The durable applied, unchanged, or rejected settlement of the first distinct Typed-command fingerprint under one Project and command identity. |
| Canonical event | An append-only fact emitted only by an applied command for audit and integration; current Project state never depends on replaying it. |
| Accepted revision | An immutable, explicitly accepted version of canonical aggregate content to which directly queryable current state may point. |
| Decision scope | Where one accepted product or plan decision applies: the Project, one Strand, or one Waypoint; recorded separately from the Waypoints that implement it and never inferred from conversation location or `blocks`. |
| Attention | The list of items that need the user's action, ordered by impact then age; it counts items, not rows, and a load failure never shows as an empty list. |
| Writer generation | A durable fencing identity acquired under the operating-system writer lease and checked by every canonical command settlement. |
| Runtime handoff | A versioned immutable request crossing from canonical outbox to the runtime inbox through at-least-once delivery, stable reservation, and evidence-backed reconciliation. |
| Workspace protocol | The application-facing identity and transport boundary for Conversation, Frame, and Memory projections; it owns no Execution checkout, lease, process, or effect state. |
| Verified memory | A durable claim accepted through evidence and policy, with provenance, scope, confidence, and invalidation rules; its mandatory dependencies may also include accepted decision revisions. |
| Recovery journal | Evidence-owned append-only write-ahead facts for one Effect's intent, start, dispatch, terminal, fingerprint, cancellation, and reconciliation observations; the facts preserve history but do not decide the current outcome. |

## Former Names

Older documents, accepted ADR text and code identifiers may still use a former name; it denotes the same concept. Code identifiers move in a dedicated rename slice.

| Former name | Current name | Since |
| --- | --- | --- |
| Feature | Strand | 2026-10-10 (decisions log §30) |
| Saga (map view label) | Weave | 2026-10-10 (decisions log §30) |
| Chapter (map view label) | Strand view | 2026-10-10 (decisions log §30) |
| Waypoint parent | Forger | 2026-10-09 (ADR 0021) |
| SlopStop | Ragnarok | product name; technical rename deferred |

## Status Families

Waypoint, Run, Worker, Control request, Run-workspace resource, Process job, Language process set, Language operation attempt, Composition, Candidate user review, Finding, Integration, Memory Revision trust, onboarding readiness, Project lifecycle, Storage operation, and persistence health statuses are separate fixed models. Logical Run-workspace health is a derived projection over its Run and resource states, not another mutable status authority. Action availability is a separate derived projection. Each Evidence family has its own versioned observation, evaluation, decision, and verdict vocabulary; there is no universal Evidence verdict. Do not reuse one family's state to stand in for another.

## Graphs

- The project graph stores durable intent, decisions, relationships, evidence, and status.
- An execution graph represents one attempt with tools, workers, retries, and approvals.
- A conversation graph stores model turns, forks, summaries, and tool results.

These graphs link to one another but never share one canonical state model.
