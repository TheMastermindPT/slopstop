# ADR 0006: Physical Persistence Layout

- Status: Accepted; amended 2026-10-16 by note (Accepted)
- Date: 2026-08-26
- Decision owners: Pedro Mesquita

## Note (2026-10-10): former names

This ADR uses "Feature", the former name of **Strand** (decisions log §30; see `GLOSSARY.md` Former Names). The two names denote the same concept; this note changes no decision.

## Note (2026-10-16): amended by the #99 phase 2 amendment set (Accepted)

Status: Accepted (2026-10-16). Source: [ADR 0021 Amendment 1](0021-supervisor-forger-and-mediated-agent-dialogue.md), [ADR 0011 Amendment 1](0011-approved-run-preparation-and-amendment-authority.md), [ADR 0013 Amendment 1](0013-effect-reconciliation-and-recovery-journal.md), [ADR 0017 Amendment 1](0017-evidence-to-memory-invalidation-and-trusted-read-authority.md), [ADR 0022 Amendment 1](0022-decision-scope-and-implementing-waypoints.md); decisions log §90-§98. Line references (`:N`) point to this ADR as accepted before the note (commit `1b2256a`). No sentence above is rewritten; each listed sentence reads as stated here.

- :41-58 (physical table families) gain these owner families in `slopstop.db`:
  - Execution: the Project-keyed agent-dialogue family (dialogues, participants, admissions, payers, messages, routing events, technical-agreement entries, contest and withdrawal records); the coordination-budget family (budgets, approved revisions, waterlines); the Run-absent invocation family; joint amendment sets, task holds, change-Run proposals and their decisions (ADR 0011 Amendment 1);
  - Application coordinator and Evidence: the `project-coordination` Effect subject (ADR 0013 Amendment 1) and its Evidence scope (ADR 0010 note);
  - Integration: the `decision-search-capture` request and its commands; Evidence: the target observation, its `decision-search-capture` source child, its limit binding and its content Artifact (ADR 0010, ADR 0015 and ADR 0019 notes);
  - Decisions: revisions with meaning version and revision kind (`content | retirement`), the wording-only link, scope and implementing children, the `decision-current-meaning-replaced` event child, echoes, echo searches and candidates, decision-change row answers, and decision follow-up proposals, their decisions and their Run links (`decision_follow_up_proposals`, `decision_follow_up_proposal_decisions`, `decision_follow_up_run_links`) (ADR 0022 Amendment 1);
  - Memory: the decision member of the mandatory dependency set (ADR 0017 Amendment 1).
- :62 still holds: none of these tables is created before its first behaviour.
- :66-69 is unchanged: one applied receipt already may carry several events, which the joint approval receipt uses.
- :70: ADR 0017 Amendment 1 also requires a `decision-current-meaning-replaced` relational child in the same transaction as every meaning-changing decision revision and every retirement.
- :82-85: a cross-Waypoint dialogue's `map-link` admission reads a current, non-archived `blocks` (either direction) or `related-to` relationship; `derived-from` admits nothing.
- :102: Execution-owned Invocation context records may also target a Run-absent invocation (Supervisor or Project agent).
- :129: opening integrity also proves that every meaning-changing decision revision and retirement has its exact typed event.
- :136: required indexes add decision members of Memory dependency sets by decision and meaning version.
- :137 is unchanged: no full-text index; the decision echo search reads a captured content Artifact.

## Context

The accepted Project identity, command settlement, profile, onboarding, status, Board, writer, runtime-handoff, and Storage-lifecycle contracts need one physical layout before implementation can be designed. The canonical database must remain directly queryable without event replay, Mastra must retain private ownership of runtime persistence, and the installation registry must locate and operate Storage without becoming Project truth. SQLite cannot provide a transaction across the canonical and runtime databases, so identities, manifests, migration metadata, handoffs, and recovery evidence must make every cross-database outcome explicit.

## Decisions

### Files And Authority

- Keep `application.db` under Electron `userData`. It owns installation-scoped mutable profile state, Diagnostic consent, credential references, the reconstructible Storage registry, Storage-operation journals, and deletion tombstones. It contains no canonical Project content or credential values.
- Store each Project Storage generation as `manifest.json`, `slopstop.db`, and `mastra.db`. `slopstop.db` is the directly queryable authority for Project state. `mastra.db` is runtime-private except for the adapter-owned handoff namespace.
- Use independent opaque `ProjectId`, `StorageId`, and `StorageGenerationId` values. Moving a Storage preserves `StorageId`; migration, restore, import, or runtime reset activates a new `StorageGenerationId` without changing `ProjectId`.
- Let the registry's active-generation pointer select the local files to open, but require it to agree with the manifest and the `storage_identity` row in `slopstop.db`. Registry state is reconstructible location data, not an alternative source of Project truth.

### SQLite Representation

- Store branded UUIDs as lowercase `TEXT`, RFC 3339 UTC instants as `TEXT`, non-negative sequences and versions as `INTEGER` with checks, and booleans as `INTEGER` constrained to `0` or `1`. Validate complete UUID and timestamp syntax with the versioned Zod boundary schemas before persistence.
- Include `project_id` in every canonical primary, unique, and foreign key. A reference to another canonical entity uses a composite `(project_id, entity_id)` key so cross-Project references cannot be represented.
- Keep identity, status, relationship, filter, and ordering fields relational. Permit versioned JSON only for immutable variable provider, tool, or external payload details. Do not index JSON.
- Enable and verify foreign keys for every connection. Use `RESTRICT` or `NO ACTION` for canonical identities and history. Use `CASCADE` only for aggregate-private child rows that have no independent identity or history.

### Aggregate And Revision Shape

- Give each revisioned aggregate a current table and an immutable revision table. Current rows use `(project_id, aggregate_id)` as their primary key and hold `entity_version`, `current_revision_id`, archive state, and only the fields required for direct current-state queries.
- Key revisions by `(project_id, aggregate_id, revision_id)` and make `(project_id, aggregate_id, revision_number)` unique. Record acceptance sequence, accepting actor, command receipt, entity version, and the optional superseded revision.
- Use deferred composite foreign keys between a current row and its current revision, between a revision and its aggregate identity, and from `supersedes_revision_id` to a revision of the same aggregate. This permits atomic creation of an identity and its first revision without exposing an incomplete row.
- Enforce the expected current `entity_version`, strictly increasing revision number, and valid supersession head in the kernel transaction. Restoring old content accepts a new revision derived from that content; it never rewinds a current pointer to rewrite history.
- Store ordered revision content in private child tables with a non-negative `position` unique within the revision. Give independently addressable child elements opaque IDs unique within that revision.

### Physical Table Families

`slopstop.db` owns these trust-spine families:

| Owner | Tables |
| --- | --- |
| Identity | `project_state`, `storage_identity`, `repository_bindings`, `workspaces` |
| Writer | `writer_fence`, `writer_generations`, `writer_handoffs`, `writer_recovery_records` |
| Map | `features`, `feature_revisions`, `waypoints`, `waypoint_revisions`, `waypoint_relationships`, `waypoint_relationship_revisions`, `worker_task_promotions` |
| Contracts | current and revision tables for Behavior, Test, and Completion contracts plus their private ordered child tables |
| Settlement | `command_idempotency`, `command_receipts`, `command_rejections`, `canonical_events` |
| Status | `project_status_transitions`, `project_status_transition_conditions`, `waypoint_status_transitions`, `waypoint_status_transition_conditions` |
| Onboarding | `onboarding_sources`, `onboarding_observations`, `onboarding_decisions`, `onboarding_decision_dependencies`, `onboarding_decision_reuses`, `onboarding_readiness` |
| Profiles | `project_profiles`, `project_profile_revisions`, and revision children for provider overrides, tool decisions, exact Capability-version decisions, Development-discipline overrides, and restrictions |
| Board | `board_admission_policy_versions`, `board_entries`, `board_message_sources`, `board_execution_sources`, `board_supersessions`, `board_read_positions` |
| Durable workspace | `conversations`, `conversation_branches`, `conversation_messages`, `conversation_context_records`, `frame_drafts` |
| Execution invocation context | `invocation_context_records`, `invocation_context_sources`, `invocation_context_transformations`, `invocation_context_retrievals`, `invocation_context_recent_turn_slices`, `invocation_context_compactions`, `invocation_context_artifacts` |
| Evidence-to-Memory invalidation | ADR 0017 replacement-event, Memory dependency, trust-transition, settlement, and consumer-failure tables |
| Runtime handoff | `runtime_handoffs`, `runtime_handoff_attempts`, `runtime_acknowledgements`, `runtime_outcomes` |
| Migration metadata | `schema_metadata` |

- Keep Identity-owned `workspaces` for the application Workspace protocol used by Conversation, Frame, and Memory projections. It is not an Execution checkout or Run workspace. ADRs 0008 and 0015 own the separate logical `run_workspaces` family and its typed physical-resource children; no foreign key may use one identity in place of the other.
- Keep conversation and Frame-draft rows durable in `slopstop.db`, but outside canonical command sequence, revision, and event authority until an explicit accepted command turns a proposal into canonical state.
- Do not create empty tables for program behavior still owned by Execution, Evidence, Memory, Language, or Frame. ADR 0009 defines the Execution invocation-context family, but its migration still lands only with its first behavior. Other migrations add owner-specific entities and status-transition tables later while following this key and revision contract. Exact Capability catalogue acceptance, Project enablement, and ADR 0011 Run policy epochs remain distinct owner records; a Project-profile child stores an exact accepted Capability-version reference rather than collapsing those gates.

### Commands And Canonical Events

- Key `command_idempotency` by `(project_id, command_id)`. It records the normalized original fingerprint and original receipt. Key receipts by `(project_id, receipt_id)`, make `(project_id, command_id, command_fingerprint)` unique, and make each first durable result's `(project_id, project_sequence)` unique.
- Return the original receipt for an exact retry without allocating a new sequence. A reused command ID with a different fingerprint creates one durable `IDEMPOTENCY_CONFLICT` rejection receipt per distinct conflicting fingerprint.
- Persist applied, unchanged, and rejected settlements. Give rejected receipts one structured `command_rejections` row. Unexpected command failures remain non-durable failures and cannot masquerade as rejections.
- Insert Canonical events only for applied receipts. Key events by `(project_id, event_id)`, make `(project_id, project_sequence, event_ordinal)` unique, and bind every event to its receipt, aggregate identity, aggregate version, event type/version, immutable payload, and payload hash. All events from one applied receipt share its Project sequence.
- ADR 0017 requires an `evidence-current-evaluation-replaced` relational child whenever one `slopstop.db` Evidence transaction replaces non-null current authority. The current advance, accepted decision, Canonical event, typed child, and payload hash settle together. Later Memory settlement appends a directly queryable trust transition and does not emit another Canonical event.
- Fence settlement against the current `writer_fence` generation. Stamp the receipt with that durable Writer generation; revisions, transitions, and events trace their authority through the receipt. The operating-system lease remains the only permission to acquire Writer authority.

### Status Storage

- Keep current status columns on the aggregate that owns them. Persist append-only transitions in owner-specific tables with real composite foreign keys, never in one polymorphic status table.
- Record status family and version, axis, prior and next state, cause code, command receipt, actor, Project sequence, and entity version. Store ordered, de-duplicated condition codes in private transition-condition rows.
- Use Project transition rows for Project lifecycle and onboarding readiness, and Waypoint transition rows for Waypoint status. Registry location and persistence transitions remain installation-owned in `application.db`. Run, Worker, Control-request, Process-job, ADR 0014 Finding, and ADR 0015 Composition, Run-resource, Candidate user-review, and Integration owners use equivalent owner-specific rows with real entity foreign keys. The Finding root's current state/class/decision/version tuple and its append-only decisions and transitions settle atomically.
- Keep Action availability as a derived live projection. It is never accepted or persisted as a status decision.

### Map Constraints

- Make every current Waypoint belong to exactly one current Feature. Store Feature membership in the accepted Waypoint revision so moving a Waypoint requires a new accepted revision. Permit Project-local relationships across Features.
- Treat each Waypoint relationship as a revisioned aggregate. Denormalize its current type and endpoints into the current row for map queries, while the accepted revision remains the content authority.
- Reject self-relations. Store `related-to` endpoints in lowercase UUID order so one canonical row represents the symmetric pair. Make active `(project_id, relationship_type, source_waypoint_id, target_waypoint_id)` unique.
- Keep `blocks` and `derived-from` directed. Validate `blocks` acyclicity in the single-Writer kernel transaction and repeat that validation during open, migration, restore, and import. Do not duplicate graph traversal in a SQL trigger. No accepted contract currently requires `derived-from` to be acyclic.
- Record promotion of a Worker task to a new independently framed Waypoint in `worker_task_promotions`. A Worker task is provenance, not a false endpoint in the Waypoint relationship graph.

### Onboarding And Profiles

- Persist immutable, versioned onboarding source, observation, and decision identities. Bind decision dependencies to semantic fingerprints and record explicit reuse links so a changed dependency stales only affected decisions. Keep current readiness directly queryable and preserve its transition history.
- Keep the Application profile as mutable singleton state with optimistic versioning in `application.db`, accompanied by append-only `application_profile_audit_events`. It has no immutable accepted-revision chain.
- Keep the Application Development-discipline default outside the Application profile. Store each accepted selection as an append-only `application_development_discipline_default_decisions` row and select the current fallback through the singleton `application_development_discipline_defaults` row. The mutable Application profile supplies no identity to this decision chain.
- Keep Project profiles as revisioned canonical aggregates. Normalize provider overrides, tool decisions, exact Capability-version decisions, and restrictions into revision child rows. Derive effective policy from the accepted Project profile plus separately owned live ceilings, revocations, and ADR 0011 Run policy epochs; do not persist a flattened effective-policy authority.

### Board And Durable Workspace

- Give each `board_entries` row an opaque identity, one unique Project-wide Board position, one Waypoint, source kind, source and acceptance times, admission-policy version, Project-feed eligibility, and attribution metadata. Source content remains outside Board.
- Require exactly one private source row in either `board_message_sources` or `board_execution_sources`. Make each stable source reference unique within the Project so idempotent admission cannot create duplicate entries. Validate the required one-of-two child shape in the admission transaction and during integrity checks.
- Represent correction links in `board_supersessions`. Make the replacing entry unique and the replaced entry unique so a chain cannot branch; the command also requires the expected current head.
- Key read positions by Project and exact scope, allowing one Project-feed position and one position per Waypoint. A read position can only advance to a confirmed contiguous Board position.
- Give conversations Project or Waypoint scope, acyclic branches, immutable messages, and cursor order. Keep Conversation-owned immutable Context records linked to exact response messages and separate from mutable Frame drafts. None of these rows gains canonical authority through storage location alone.
- Keep Execution-owned Invocation context records in their own table family. They target an exact Waypoint parent or Worker candidate and never reuse `conversation_context_records`, `ContextRecordId`, or the Conversation projection's required `responseMessageId`.

### Runtime Handoff And Writer Recovery

- Store immutable canonical requests in `runtime_handoffs`, append-only delivery attempts in `runtime_handoff_attempts`, and distinct acknowledgements and outcomes in their own tables. Bind them to the exact runtime database lineage and Storage generation.
- Reserve the adapter-owned `slopstop_runtime_inbox`, `slopstop_run_reservations`, and `slopstop_runtime_results` tables inside `mastra.db`. Do not add foreign keys across databases or inspect Mastra-private tables as canonical state.
- Make handoff request identity and hash unique on both sides. At-least-once delivery may repeat an attempt, while inbox identity and stable Run reservation make processing idempotent. Reconcile uncertain acknowledgement or outcome from durable evidence instead of replaying or guessing.
- Keep Writer generations, directed handoffs, and recovery checks durable. Keep access sessions and heartbeat samples as replaceable operational projections; they are not canonical history. A heartbeat never grants Writer authority.

### Installation Registry And Diagnostics

`application.db` contains `application_state`, `application_profile_audit_events`, `application_development_discipline_defaults`, `application_development_discipline_default_decisions`, `application_development_discipline_default_commands`, `diagnostic_consent_state`, `diagnostic_consent_decisions`, `diagnostic_delivery_outcomes`, `credential_references`, `storage_registrations`, `storage_locations`, `storage_generations`, `storage_operations`, `storage_operation_steps`, `storage_tombstones`, and `schema_metadata`.

- Key registration by `storage_id`, bind it to one `project_id`, and point it to the active `generation_id` and location. Keep observed locations and generations separately so move and recovery evidence are not overwritten. Use one partial unique active-generation index per Storage and reject an already registered Project identity during import.
- Keep normalized machine-local paths only in `storage_locations`; exclude them from Project persistence, manifests, portable exports, and transmitted diagnostics. Credential references contain operating-system secret identifiers, never secret values.
- Journal Storage operations and their idempotent owned steps outside every generation they may alter. Keep deletion tombstones until destructive cleanup is proven complete.
- ADR 0013 extends `application.db` with the external `storage-operation` partition of its Effect identity/declaration, Project-operation Evidence scope, Recovery Journal, typed observation, evaluation, decision, current-authority, evaluator/version, and required dependency tables. ADR 0013 owns the exact `project-storage` class, typed logical resource-key child tables, `effect_project_storage_observations`, and delete-subject plus one-or-more generation-member rows in this partition. These rows bind to `storage_operations` and use its request fingerprint, journal ordinal, and operation revision as admission, order, and fence. They contain no machine path, Run/Worker, Integration, Artifact-removal, canonical command receipt, Project Writer generation, or generic Project content. No matching Effect identity exists in `slopstop.db`, and no cross-database foreign key or transaction is permitted.
- Store versioned Diagnostic-consent decisions and current consent separately. Delivery outcomes contain only destination, disclosure version, allowlisted result or error, and local correlation. They contain no event payload, prompt, source, model output, secret, environment value, or full path and are never replay queues.

### Manifests, Migrations, And Opening Proof

- Validate `manifest.json` with a versioned schema. Record Project, Storage, Storage-generation, snapshot when applicable, canonical and runtime database-lineage identities, source generation, database kinds and schema or migration heads, relative filenames, producing application version, UTC creation time, operation identity, Project sequence, runtime waterline, and checksum metadata. Exclude absolute paths, credentials, and Project content.
- Treat size and SHA-256 as exact proof for sealed staged generations and snapshots. If an activated database later changes, retain the checksum only as an explicitly labelled activation baseline; never present it as a hash of current live content.
- Use packaged, generated Drizzle migrations as the executable migration ledger for schemas owned by SlopStop. Keep `schema_metadata` directly readable before normal ORM access with database kind, format version, schema version, and last migration identity. Do not use schema push or `PRAGMA user_version` as authority.
- Let the Mastra adapter migrate only its prefixed handoff tables and let Mastra own its private schema. Record both runtime migration heads in the manifest without making either one canonical Project state.
- Compose migrations from ordered trust-spine, onboarding, map-and-contract, Board-and-conversation, Evidence-and-Memory-invalidation, and runtime-handoff modules. A migration cannot depend on an optional future owner or remove shared history when a module is retired.
- Open a Storage only after checking manifest compatibility, cross-file identities, migration metadata, foreign-key integrity, domain invariants including the `blocks` graph, and registry agreement. A genuine failure enters the exact read-only safe-mode state; it never degrades to an empty or clean Project.
- Opening integrity also proves that every non-initial `slopstop.db` Evidence current replacement has one exact typed ADR 0017 event and that event and settlement records agree with their relational members. Unreadable rows, broken foreign keys, or a Canonical Evidence event mismatch enter Project safe mode. A readable, structurally bound Memory Revision whose own digest or dependency-set count/hash fails is isolated as Memory `broken` under ADR 0017 instead of blocking unrelated Project state.

### Required Indexes

- Use primary and unique indexes for all identities, aggregate revision numbers, current revision references, command idempotency keys, Project sequences, event ordinals, Board positions, source references, supersession links, ordered child positions, and runtime request hashes.
- Index current Features by Project and archive state; current Waypoints by Project, Feature, status, and archive state; and current relationships by source, target, type, and active state. Use a partial unique index for active normalized relationship endpoints.
- Index status transitions by owner and descending Project sequence; receipts and events by Project sequence; Board entries by Project position and Waypoint plus position; read positions by exact scope; conversations by scope, branch, and cursor; onboarding records by source, semantic dependency fingerprint, decision, reuse, and readiness; and registry records by Project, Storage, generation, normalized location, and operation state.
- Index Evidence replacement events by source order and prior or replacement authority; mandatory Memory dependencies by exact Evidence evaluation and decision; Memory trust by revision; settlements by Event ID and hash; and unresolved consumer failures by affected revision.
- Add no full-text or speculative JSON indexes in this decision. Full-text search needs separate volume, ranking, privacy, and migration requirements.

## Consequences

- Current Project state, accepted history, command settlement, Board order, and recovery evidence can be queried directly without replaying Canonical events or joining Mastra-private data.
- Composite keys, deferred revision links, normalized relationship endpoints, family-owned transition tables, and owner-scoped indexes make invalid cross-Project or polymorphic references difficult to represent, at the cost of more tables and explicit migrations.
- The registry may be rebuilt without redefining Project truth, while operation journals and tombstones continue to prevent dangerous fresh initialization.
- Cross-database handoff and activation remain more complex than a shared database, but retries, uncertainty, runtime reset, and recovery preserve their real meaning instead of simulating atomicity.
- This decision defines layout and constraints only. Numeric limits, program-specific payload schemas, full-text search, and owner behavior for Execution, Evidence, Memory, Language, and Frame remain with measured evidence and their own designs.

## Amendment 2026-10-06: Upgraded Generations, Manifest Version 2 And Snapshots Layout

Context: ADR 0005's temporary single-marker staged upgrade (same date) needs physical representation before `storage_operations` exists.

- `application.db` gains `storage_upgrades` (registry migration `0007_storage_upgrades`, additive): `upgrade_id` primary key; storage, Project, location, source and target generation ids; the source generation's lineage ids, create request id and fingerprint, `created_at` and `activated_at`; `state` (`in-progress` | `completed`), `started_at`, `completed_at` (null exactly while in progress). Unique: one `in-progress` row per Storage; source generation; source create request. Until `storage_operations` replaces it, the registry authority requires: every row's Project is its Storage's registered Project; an in-progress row's source is the Storage's active generation and present, and its target is a `staging` row; the completed rows of a Storage satisfy the upgrade chain rule (amendment 2026-10-09 below). Violations are `REGISTRY_CORRUPT`.
- Generation manifest version 1 keeps `initial-create` provenance with zero Project sequence and runtime waterline. Version 2 is an upgraded generation: provenance `{ kind: "staged-upgrade", createRequestId, sourceGenerationId, storageOperationId }` with `storageOperationId` equal to `createRequestId` (the upgrade id), plus the source's Project sequence and runtime waterline. Opening decodes versions 1 and 2 strictly and reports 3 and above as `unsupported-newer`.
- Manifest/registry agreement: the active generation's manifest is version 2 exactly when a completed upgrade targets it, and then names that upgrade's source generation and id (the latest upgrade of a chain); otherwise it is version 1. Disagreement is `identity-conflict`. An upgraded generation's own create request id is the upgrade id; the registration's `created_at` is compared with the chain root's `source_created_at`, and a replay of the original create request answers the current generation.
- A Project root may hold, besides its active generation directory, the source directory of every completed upgrade of its chain and a reserved `snapshots/` directory. A pre-upgrade backup lives at `snapshots/<upgradeId>/` with `slopstop.db`, `mastra.db` and a strict `manifest.json` of kind `pre-upgrade-backup` (backup id, Project, Storage, source generation, canonical and runtime heads and lineages, sizes and SHA-256 of the copies, Project sequence, runtime waterline, producing application version, creation time; no paths or credentials). The backup manifest has its own `manifestVersion: 1`; its `backupId` is the upgrade id, and each database entry reuses the generation-manifest entry with the activation baselines of the backup copies. Upgrade directories are created only as `.staging-<uuid>` or `snapshots/<uuid>` beneath an existing Project root. Any other ordinary generation directory, or a missing retained source directory, is `recovery-required`.

## Amendment 2026-10-09: Chained Upgrades

Context: Conversation C1 raises the canonical database to schema 4, so Projects that C1-0 already upgraded upgrade a second time. Design `.rpiv/artifacts/designs/2026-10-09_13-54-08_conversation-c1-local-save.md` (G9, G12, G16; slice S1); user decision Q1 = A in section 16 of `.rpiv/artifacts/evidence/2026-10-05_conversation-decisions.md`. It replaces the single-completed-row rule of the 2026-10-06 amendment.

- A Storage may have any number of completed `storage_upgrades` rows. Ordered by their source-to-target links from the root (the row whose source is no row's target), they must form one unbranched chain; exactly the last row's target is the active generation; and no row's source is in `storage_generations`. The order and the root come only from the links; `started_at` is never checked, so a clock that moved backwards cannot make a correctly linked chain corrupt. Anything else is `REGISTRY_CORRUPT`.
- The rule has one owner, the application database authority (`application-database-migration.ts`). Every reader asks it: the registry gate, the opening agreement, the registration receipts, the unfinished-upgrade discard proof and the listing. It answers the chain root's `source_created_at` (the Storage's original creation time), the generations the chain retains, and whether a receipt's original generation resolves.
- Every chain source directory and every `snapshots/<upgradeId>/` backup is retained; nothing is deleted.
- A registration receipt names the generation its reservation created. After upgrades that generation is gone; the receipt still resolves when it is the chain root's source, created by the reservation's create request, and the Storage is registered to the reservation's Project with its chain ending at the active generation.
- `storage_operations` (#92) replaces this rule together with the marker.

## Amendment 2026-10-11: Mastra Withdrawn

Mastra is not used (decision on #101; decisions log §55). In API mode the agent runtime is the official Anthropic client (`@anthropic-ai/sdk`) behind the ADR 0009 AgentRuntime port; subscription mode is a governed Claude CLI session. Read "Mastra" above as the runtime adapter: it owns only its prefixed handoff tables and any adapter-private schema in the runtime database. The runtime database keeps its file name `mastra.db` and the manifest keeps `mastraMigrationHead` until a later code slice, planned after #105 (TypeScript 7) and #123 (Effect migration) and before C2, decides whether a runtime database is still needed and renames or removes it with a storage upgrade (#93).

## Amendment 2026-12-23: Replies And The Runtime Database Name (#93)

- `slopstop.db` gains `conversation_reply_attempts`, owned by Execution. Reply text lives only there; `conversation_messages` holds the person's messages. It replaces the C1 design rule G3 for completed replies.
- `conversation_context_records` (:73) is deferred. The start record of the attempt holds its facts until p4.
- The runtime database file is `runtime.db` in every generation with manifest version 3. Version 3 has no `mastraMigrationHead` and carries either provenance: `initial-create` or `staged-upgrade`.
- Versions 1 and 2 stay readable and always mean `mastra.db`. Opening reports version 4 and above as `unsupported-newer` (changes the 2026-10-06 amendment, which says 3 and above).
- Agreement rule (replaces the version test in the 2026-10-06 amendment): a completed upgrade targets the active generation exactly when its manifest says `staged-upgrade`, and then names that upgrade.
- The backup of a version 3 generation has backup manifest version 2: file `runtime.db`, no `mastraMigrationHead`. Backups of older generations keep version 1.
- A generation that holds any file of the runtime name its manifest version does not use, sidecar files included, is `recovery-required` for the runtime database.
- The 2026-10-11 note said the rename comes "before C2". It comes with the first p2 upgrade.
