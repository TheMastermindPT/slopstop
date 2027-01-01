import { randomUUID } from "node:crypto";
import type {
  CanonicalProjectActivationRequest,
  CanonicalProjectActivationResult,
  CanonicalProjectCommandRequest,
  CanonicalProjectCommandResult,
  CanonicalProjectSwitchRequest,
  CanonicalProjectSwitchResult,
  ProjectActivationId,
  ProjectConversationReadRequest,
  ProjectConversationReadResult,
  ProjectConversationSaveRequest,
  ProjectConversationSaveResult,
  ProjectReplyReadRequest,
  ProjectReplyReadResult,
  ProjectReplySaveRequest,
  ProjectReplySaveResult,
  ProjectReplyStartRequest,
  ProjectReplyStartResult,
  ProjectReplyStopRequest,
  ProjectReplyStopResult,
  ProjectUpgradeRequest,
  ProjectUpgradeResult,
  ReleaseFailureDiagnostic,
} from "@slopstop/protocol";
import {
  CANONICAL_PROJECT_RELEASE_FAILURE_TAG,
  type CanonicalProjectActivationDiagnosticCode,
  CanonicalProjectActivationResultSchema,
  CanonicalProjectCommandResultSchema,
  CanonicalProjectSwitchResultSchema,
  decodeStrict,
  type ProjectId,
  projectAvailabilityMessages,
  ReleaseFailureDiagnosticSchema,
} from "@slopstop/protocol";
import { Data, Deferred, Effect } from "effect";
import {
  type ConversationPorts,
  readConversation,
  saveConversation,
} from "./active-project-conversation.js";
import { type ActiveWorkKind, admitActiveWork } from "./active-work-admission.js";
import {
  type CanonicalProjectWriter,
  CanonicalProjectWriterReleaseError,
  createCanonicalProjectWriter,
} from "./canonical-project-writer.js";
import { readProjectConversationReadOnly } from "./conversation/conversation-store.js";
import {
  type ReplyPorts,
  readHeldReply,
  readStoredReplies,
  saveReply,
  startReply,
  stopReply,
} from "./execution/active-project-replies.js";
import { noReplies, type ReplyOwner } from "./execution/reply-contract.js";
import type {
  ProjectStorageActivationOutcome,
  ProjectStorageActivationPort,
  ProjectStorageActivationSession,
} from "./project-storage-application.js";
import { coordinatorUpgradeRefusal, projectUpgradeResult } from "./project-upgrade-outcome.js";
import type {
  CanonicalCommandRepositoryActivationResult,
  CanonicalCommandRepositoryFactory,
  WriterCapabilityToken,
} from "./storage/canonical-command-repository.js";
import {
  type CanonicalWriterLease,
  type CanonicalWriterLeaseAcquisition,
  type CanonicalWriterLeaseCleanup,
  CanonicalWriterLeaseError,
  type CanonicalWriterLeaseFactory,
} from "./storage/canonical-writer-lease.js";
import { createPermitLock, withPermit } from "./storage/permit-lock.js";
import type { ProjectStorageUpgradePort } from "./storage/project-storage-upgrade.js";
import { retryableAttempt } from "./storage/retryable-attempt.js";
export interface ActiveProjectCoordinator {
  activate(request: CanonicalProjectActivationRequest): Promise<CanonicalProjectActivationResult>;
  switchProject(request: CanonicalProjectSwitchRequest): Promise<CanonicalProjectSwitchResult>;
  execute(request: CanonicalProjectCommandRequest): Promise<CanonicalProjectCommandResult>;
  /** Reads one page of the active Project's conversation. */
  conversationRead(request: ProjectConversationReadRequest): Promise<ProjectConversationReadResult>;
  /** Saves one user message in the active Project's conversation. */
  conversationSave(request: ProjectConversationSaveRequest): Promise<ProjectConversationSaveResult>;
  /** Asks Claude to answer one message of the active Project. */
  replyStart(request: ProjectReplyStartRequest): Promise<ProjectReplyStartResult>;
  /** Reads replies; the text of a running one is answered when there is more of it. */
  replyRead(request: ProjectReplyReadRequest): Promise<ProjectReplyReadResult>;
  replyStop(request: ProjectReplyStopRequest): Promise<ProjectReplyStopResult>;
  /** Stores again the end of a reply that could not be stored. */
  replySave(request: ProjectReplySaveRequest): Promise<ProjectReplySaveResult>;
  upgrade(request: ProjectUpgradeRequest): Promise<ProjectUpgradeResult>;
  /**
   * Whether a Project is held or being activated or released; false while inactive or stopped.
   * A coordinator without it is treated as holding one.
   */
  holdsProject?(): boolean;
  stop(): Promise<void>;
}
/** The Project this session holds, as an owner outside the queue sees it during its turn. */
export type HeldProject = Readonly<{
  projectId: ProjectId;
  /**
   * Closes it as a switch does: admitted work ends first, and a close that failed is kept, so the
   * next one goes on from there. It rejects once the turn has ended.
   */
  release(): Promise<HeldProjectRelease>;
}>;
type HeldProjectRelease =
  | Readonly<{ status: "released" }>
  | Readonly<{ status: "failed"; diagnostic: ReleaseFailureDiagnostic }>;
/** Runs one operation in the lifecycle queue with the Project this session holds, if any. */
export type WithHeldProject = <Result>(
  operation: (held: HeldProject | undefined) => Promise<Result>,
) => Promise<Result>;
/** The coordinator plus a queued view of the Project it holds, for owners outside its queue. */
export type ActiveProjectCoordinatorWithHeld = ActiveProjectCoordinator &
  Readonly<{
    /**
     * Runs `operation` in the lifecycle queue with the Project this session holds, including
     * one it is still releasing, so no activation, switch or stop lands while it runs.
     */
    withHeldProject: WithHeldProject;
  }>;
export type ActiveProjectCoordinatorDependencies = Readonly<{
  validateTarget?(
    request: CanonicalProjectActivationRequest,
  ): Promise<CanonicalProjectActivationResult | undefined>;
  validateSession?(
    request: CanonicalProjectActivationRequest,
    session: Extract<ProjectStorageActivationSession, { mode: "read-write" }>,
  ): Promise<CanonicalProjectActivationResult | undefined>;
  storage: ProjectStorageActivationPort & ProjectStorageUpgradePort;
  leases: CanonicalWriterLeaseFactory;
  repositories: CanonicalCommandRepositoryFactory;
  /** Builds each activation's writer (default `createCanonicalProjectWriter`). */
  createWriter?: typeof createCanonicalProjectWriter;
  createActivationId(): ProjectActivationId;
  createWriterToken(): WriterCapabilityToken;
  /** Conversation and message ids (default `randomUUID`). */
  createConversationId?(): string;
  /** Reads a page through a per-request read-only client (default `readProjectConversationReadOnly`). */
  readConversationReadOnly?: ConversationPorts["readConversationReadOnly"];
  /** Opens the save reconciliation's read-only client (default: the generation pool). */
  openReconciliationClient?: ConversationPorts["openReconciliationClient"];
  /** Runs Claude's replies beside this queue; without it no Project gets one. */
  replies?: ReplyOwner;
  now(): string;
}>;
type Ownership = Readonly<{ session: ProjectStorageActivationSession }> &
  (
    | Readonly<{ stage: "storage" }>
    | Readonly<{ stage: "lease"; lease: CanonicalWriterLease }>
    | Readonly<{ stage: "lease-file-cleanup"; cleanup: CanonicalWriterLeaseCleanup }>
    | Readonly<{
        stage: "repository-cleanup";
        cleanup: Readonly<{ close(): Promise<void> }>;
        lease: CanonicalWriterLease;
      }>
    | Readonly<{ stage: "writer"; writer: CanonicalProjectWriter }>
  );
type ActiveActivation = Readonly<{
  projectId: ProjectId;
  activationId: ProjectActivationId;
  ownership: Ownership;
  /** The Project database, for reads through a per-request read-only client. */
  canonicalDatabasePath: string;
}> &
  (
    | Readonly<{ access: "read-only" }>
    | Readonly<{ access: "read-write"; writer: CanonicalProjectWriter }>
  );
type State =
  | Readonly<{ status: "inactive" }>
  | Readonly<{ status: "activating" }>
  | Readonly<{ status: "stopped" }>
  | Readonly<{ status: "active"; activation: ActiveActivation }>
  | Readonly<{
      status: "releasing" | "release-failed";
      projectId: ProjectId;
      activationId: ProjectActivationId | null;
      ownership: Ownership;
    }>;
function heldProjectId(state: State): ProjectId | undefined {
  if (state.status === "active") return state.activation.projectId;
  if (state.status === "releasing" || state.status === "release-failed") return state.projectId;
  return undefined;
}
type ReleaseResult =
  | Readonly<{ status: "released" }>
  | Readonly<{
      status: "failed";
      ownership: Ownership;
      code: CanonicalProjectActivationDiagnosticCode;
    }>;

/** A stop whose activation release failed; `code` names the release step that failed. */
class CanonicalProjectReleaseFailed extends Data.TaggedError(
  CANONICAL_PROJECT_RELEASE_FAILURE_TAG,
)<{
  readonly message: string;
  readonly code: CanonicalProjectActivationDiagnosticCode;
}> {}

function activationFailure(
  request: CanonicalProjectActivationRequest,
  status: "broken" | "unavailable" | "rejected",
  code: CanonicalProjectActivationDiagnosticCode,
  message: string,
  retryable = false,
): CanonicalProjectActivationResult {
  return decodeStrict(CanonicalProjectActivationResultSchema, {
    status,
    request,
    diagnostic: { code, message, retryable },
  });
}
const commandDiagnostics = {
  inactive: {
    code: "PROJECT_INACTIVE",
    message: "No Project is active for Typed commands.",
    retryable: false,
  },
  "project-mismatch": {
    code: "PROJECT_NOT_ACTIVE",
    message: "The command Project is not active.",
    retryable: false,
  },
  "stale-activation": {
    code: "PROJECT_ACTIVATION_STALE",
    message: "The command activation is stale.",
    retryable: false,
  },
  "read-only": {
    code: "WRITER_UNAVAILABLE",
    message: "The active Project has no write authority.",
    retryable: true,
  },
  "stale-writer": {
    code: "WRITER_FENCE_STALE",
    message: "The active Writer fence is stale.",
    retryable: false,
  },
  broken: {
    code: "WRITER_FENCE_CHECK_FAILED",
    message: "The active Writer fence could not be verified.",
    retryable: false,
  },
  "settlement-unavailable": {
    code: "COMMAND_SETTLEMENT_UNAVAILABLE",
    message: "Typed-command settlement is not available in this release slice.",
    retryable: false,
  },
  "coordinator-unavailable": {
    code: "PROJECT_COORDINATOR_UNAVAILABLE",
    message: projectAvailabilityMessages.coordinatorUnavailable,
    retryable: false,
  },
} as const;
const switchDiagnostics = {
  inactive: {
    code: "PROJECT_INACTIVE",
    message: "No Project is active for switching.",
    retryable: false,
  },
  "coordinator-unavailable": commandDiagnostics["coordinator-unavailable"],
  "project-mismatch": {
    code: "PROJECT_NOT_ACTIVE",
    message: "The switch source Project is not active.",
    retryable: false,
  },
  "stale-activation": {
    code: "PROJECT_ACTIVATION_STALE",
    message: "The switch source activation is stale.",
    retryable: false,
  },
} as const;

function switchRejection(state: State): keyof typeof switchDiagnostics | undefined {
  if (state.status === "inactive") return "inactive";
  if (state.status === "active") return undefined;
  if (state.status === "release-failed" && state.activationId !== null) return undefined;
  return "coordinator-unavailable";
}

function ownedActivation(state: State) {
  if (state.status === "active") return state.activation;
  if (state.status === "release-failed" || state.status === "releasing") return state;
  throw new Error("Canonical Project lifecycle state is inconsistent.");
}

function rejectSwitchSource(state: State, request: CanonicalProjectSwitchRequest) {
  const unavailable = switchRejection(state);
  if (unavailable !== undefined) return unavailable;
  const source = ownedActivation(state);
  if (source.projectId !== request.from.projectId) return "project-mismatch";
  if (source.activationId !== request.from.activationId) return "stale-activation";
  return undefined;
}
function commandFailure(
  request: CanonicalProjectCommandRequest,
  status: keyof typeof commandDiagnostics,
): CanonicalProjectCommandResult {
  return decodeStrict(CanonicalProjectCommandResultSchema, {
    status,
    projectId: request.projectId,
    activationId: request.activationId,
    commandId: request.command.commandId,
    diagnostic: commandDiagnostics[status],
  });
}

async function releaseStage(owned: Ownership, time: string): Promise<Ownership | undefined> {
  switch (owned.stage) {
    case "writer":
      await owned.writer.close(time);
      return { stage: "storage", session: owned.session };
    case "repository-cleanup":
      await owned.cleanup.close();
      return { stage: "lease", session: owned.session, lease: owned.lease };
    case "lease-file-cleanup":
      await owned.cleanup.close();
      return { stage: "storage", session: owned.session };
    case "lease":
      await owned.lease.release();
      return { stage: "storage", session: owned.session };
    case "storage":
      await owned.session.close();
      return undefined;
  }
}
function releaseCode(owned: Ownership, error: unknown): CanonicalProjectActivationDiagnosticCode {
  if (owned.stage === "writer")
    return error instanceof CanonicalProjectWriterReleaseError
      ? error.code
      : "WRITER_FENCE_RELEASE_FAILED";
  if (owned.stage === "lease")
    return error instanceof CanonicalWriterLeaseError ? error.code : "WRITER_LEASE_CLOSE_FAILED";
  const codes = {
    "repository-cleanup": "WRITER_REPOSITORY_CLOSE_FAILED",
    "lease-file-cleanup": "WRITER_LEASE_CLOSE_FAILED",
    storage: "PROJECT_STORAGE_RELEASE_FAILED",
  } as const;
  return codes[owned.stage];
}
async function releaseOwnership(ownership: Ownership, time: string): Promise<ReleaseResult> {
  let remaining: Ownership | undefined = ownership;
  while (remaining !== undefined) {
    const current = remaining;
    try {
      remaining = await releaseStage(current, time);
    } catch (error) {
      return { status: "failed", ownership: current, code: releaseCode(current, error) };
    }
  }
  return { status: "released" };
}

/** Why the open Project could not be closed, in the words a switch and a removal share. */
const releaseDiagnostic = (
  code: CanonicalProjectActivationDiagnosticCode,
): ReleaseFailureDiagnostic =>
  decodeStrict(ReleaseFailureDiagnosticSchema, {
    code,
    message: "Project activation resources could not be released.",
    retryable: code !== "WRITER_FENCE_STALE",
  });

function nonReadyResult(
  request: CanonicalProjectActivationRequest,
  storage: Exclude<ProjectStorageActivationOutcome, { status: "ready" }>,
): CanonicalProjectActivationResult {
  switch (storage.status) {
    case "unavailable":
      return activationFailure(
        request,
        "unavailable",
        "PROJECT_STORAGE_UNAVAILABLE",
        projectAvailabilityMessages.storageUnavailable,
        true,
      );
    case "broken":
      return activationFailure(
        request,
        "broken",
        "PROJECT_STORAGE_BROKEN",
        "Project Storage activation failed.",
      );
    case "not-registered":
      return { status: "not-registered", request };
  }
}

type AcquisitionContext = Readonly<{
  dependencies: ActiveProjectCoordinatorDependencies;
  request: CanonicalProjectActivationRequest;
  hold(owned: Ownership): void;
  publish(active: ActiveActivation): CanonicalProjectActivationResult;
  cleanup(): Promise<ReleaseResult>;
  retain(
    owned: Ownership,
    code: CanonicalProjectActivationDiagnosticCode,
  ): CanonicalProjectActivationResult;
  failed(
    code: CanonicalProjectActivationDiagnosticCode,
    message: string,
  ): Promise<CanonicalProjectActivationResult>;
}>;

function activationRejection(
  state: State,
  request: CanonicalProjectActivationRequest,
): CanonicalProjectActivationResult | undefined {
  if (state.status === "stopped")
    return activationFailure(
      request,
      "unavailable",
      "PROJECT_COORDINATOR_UNAVAILABLE",
      projectAvailabilityMessages.coordinatorUnavailable,
    );
  if (state.status !== "inactive")
    return activationFailure(
      request,
      "rejected",
      "PROJECT_ALREADY_ACTIVE",
      "A Project activation already owns this harness session.",
    );
  return undefined;
}

function activeResult(
  request: CanonicalProjectActivationRequest,
  active: ActiveActivation,
): CanonicalProjectActivationResult {
  if (active.access === "read-write")
    return {
      status: "active",
      request,
      access: "read-write",
      activationId: active.activationId,
      writerGeneration: active.writer.writerGeneration,
    };
  return {
    status: "active",
    request,
    access: "read-only",
    activationId: active.activationId,
    writerGeneration: null,
    diagnostic: {
      code: "WRITER_UNAVAILABLE",
      message: "Another SlopStop process holds Project write authority.",
      retryable: true,
    },
  };
}

async function failedLease(
  context: AcquisitionContext,
  session: ProjectStorageActivationSession,
  acquisition: Extract<CanonicalWriterLeaseAcquisition, { status: "broken" }>,
): Promise<CanonicalProjectActivationResult> {
  if (acquisition.cleanup !== undefined)
    return context.retain(
      { stage: "lease-file-cleanup", cleanup: acquisition.cleanup, session },
      "WRITER_LEASE_CLOSE_FAILED",
    );
  return context.failed(
    acquisition.error.code,
    new CanonicalWriterLeaseError(acquisition.error.code).message,
  );
}

async function failedRepository(
  context: AcquisitionContext,
  ownership: Extract<Ownership, { stage: "lease" }>,
  repository: Extract<CanonicalCommandRepositoryActivationResult, { status: "broken" }>,
): Promise<CanonicalProjectActivationResult> {
  if (repository.cleanup !== undefined)
    return context.retain(
      { ...ownership, stage: "repository-cleanup", cleanup: repository.cleanup },
      "WRITER_REPOSITORY_CLOSE_FAILED",
    );
  return context.failed("WRITER_FENCE_ACTIVATION_FAILED", "Writer fence could not be activated.");
}

async function acquireWritable(
  context: AcquisitionContext,
  session: Extract<ProjectStorageActivationSession, { mode: "read-write" }>,
): Promise<CanonicalProjectActivationResult> {
  const { dependencies, request } = context;
  const activationId = dependencies.createActivationId();
  const acquisition = await dependencies.leases.acquire(session.writerLeasePath);
  if (acquisition.status === "contended")
    return context.publish({
      access: "read-only",
      projectId: request.projectId,
      activationId,
      canonicalDatabasePath: session.canonicalDatabasePath,
      ownership: { stage: "storage", session },
    });
  if (acquisition.status === "broken") return failedLease(context, session, acquisition);
  const ownership = { stage: "lease", lease: acquisition.lease, session } as const;
  context.hold(ownership);
  const repository = await dependencies.repositories.activate({
    canonicalDatabasePath: session.canonicalDatabasePath,
    projectId: request.projectId,
    activationId,
    writerToken: dependencies.createWriterToken(),
    activatedAt: dependencies.now(),
  });
  if (repository.status === "broken") return failedRepository(context, ownership, repository);
  const writer = (dependencies.createWriter ?? createCanonicalProjectWriter)({
    projectId: request.projectId,
    activationId,
    writerGeneration: repository.writerGeneration,
    repository: repository.repository,
    lease: acquisition.lease,
  });
  return context.publish({
    projectId: request.projectId,
    activationId,
    canonicalDatabasePath: session.canonicalDatabasePath,
    ownership: { stage: "writer", writer, session },
    access: "read-write",
    writer,
  });
}

// Closes what the activation holds; a failed close retains it instead of answering `settled`.
async function closeThen(
  context: AcquisitionContext,
  settled: CanonicalProjectActivationResult,
): Promise<CanonicalProjectActivationResult> {
  const closed = await context.cleanup();
  return closed.status === "failed" ? context.retain(closed.ownership, closed.code) : settled;
}

async function acquireProject(
  context: AcquisitionContext,
): Promise<CanonicalProjectActivationResult> {
  const { request, dependencies } = context;
  const storage = await dependencies.storage.acquireActivation(request);
  if (storage.status !== "ready") {
    await context.cleanup();
    return nonReadyResult(request, storage);
  }
  const session = storage.session;
  context.hold({ stage: "storage", session });
  if (session.mode === "safe-mode")
    return closeThen(context, {
      status: "safe-mode",
      request,
      identity: session.result.identity,
      canonicalHealth: session.result.canonicalHealth,
      runtimeHealth: session.result.runtimeHealth,
    });
  const refused = await dependencies.validateSession?.(request, session);
  if (refused !== undefined) return closeThen(context, refused);
  return acquireWritable(context, session);
}

export function createActiveProjectCoordinator(
  dependencies: ActiveProjectCoordinatorDependencies,
): ActiveProjectCoordinatorWithHeld {
  const lifecycle = createPermitLock();
  // Completion of each admitted command; release drains them before giving up ownership.
  const admitted = new Set<Deferred.Deferred<void>>();
  let state: State = { status: "inactive" };
  let pendingLifecycle = 0;

  const admit = (
    request: Readonly<{ projectId: ProjectId; activationId: ProjectActivationId }>,
    kind: ActiveWorkKind,
  ) => admitActiveWork({ pendingLifecycle, state }, request, kind);

  const conversationPorts: ConversationPorts = {
    createId: dependencies.createConversationId ?? randomUUID,
    now: dependencies.now,
    readConversationReadOnly:
      dependencies.readConversationReadOnly ?? readProjectConversationReadOnly,
    ...(dependencies.openReconciliationClient === undefined
      ? {}
      : { openReconciliationClient: dependencies.openReconciliationClient }),
  };
  const replies = dependencies.replies ?? noReplies;
  const replyPorts: ReplyPorts = {
    replies,
    ...(dependencies.openReconciliationClient === undefined
      ? {}
      : { openReadOnlyClient: dependencies.openReconciliationClient }),
  };

  // Admitted work registers its completion before its first await, so release drains it.
  const drained = async <Result>(run: () => Promise<Result>): Promise<Result> => {
    const completion = Deferred.makeUnsafe<void>();
    admitted.add(completion);
    try {
      return await run();
    } finally {
      Deferred.doneUnsafe(completion, Effect.void);
      admitted.delete(completion);
    }
  };

  const enqueue = <Result>(operation: () => Promise<Result>): Promise<Result> => {
    pendingLifecycle++;
    return withPermit(lifecycle, async () => {
      try {
        return await operation();
      } finally {
        pendingLifecycle--;
      }
    });
  };

  const release = async (
    owned: Readonly<{
      projectId: ProjectId;
      activationId: ProjectActivationId | null;
      ownership: Ownership;
    }>,
  ): Promise<ReleaseResult> => {
    // A reply is not admitted work: it is told to stop here, while the writer can store its end.
    await Effect.runPromise(replies.leave(owned.projectId));
    await Effect.runPromise(
      Effect.forEach([...admitted], (completion) => Deferred.await(completion), {
        concurrency: "unbounded",
        discard: true,
      }),
    );
    // Clock failure must leave the original active or retained state intact.
    const time = dependencies.now();
    state = { ...owned, status: "releasing" };
    const result = await releaseOwnership(owned.ownership, time);
    state =
      result.status === "released"
        ? { status: "inactive" }
        : { ...owned, status: "release-failed", ownership: result.ownership };
    return result;
  };

  const retainFailure = (
    request: CanonicalProjectActivationRequest,
    ownership: Ownership,
    code: CanonicalProjectActivationDiagnosticCode,
  ): CanonicalProjectActivationResult => {
    state = {
      status: "release-failed",
      projectId: request.projectId,
      activationId: null,
      ownership,
    };
    return activationFailure(
      request,
      "broken",
      code,
      "Project activation resources could not be released.",
    );
  };

  // What an activation in progress owns, and its one cleanup attempt.
  const activationOwnership = (request: CanonicalProjectActivationRequest) => {
    let ownership: Ownership | undefined;
    let cleanupAttempt: Promise<ReleaseResult> | undefined;
    const cleanup = (): Promise<ReleaseResult> => {
      if (cleanupAttempt !== undefined) return cleanupAttempt;
      if (ownership === undefined) {
        state = { status: "inactive" };
        return Promise.resolve({ status: "released" });
      }
      const retained = { projectId: request.projectId, activationId: null, ownership };
      state = { ...retained, status: "release-failed" };
      cleanupAttempt = release(retained);
      return cleanupAttempt;
    };
    const own = (owned: Ownership) => {
      ownership = owned;
    };
    // Cleans up, then retains on a failed release or answers `otherwise`.
    const afterCleanup = async (
      otherwise: () => CanonicalProjectActivationResult,
    ): Promise<CanonicalProjectActivationResult> => {
      const result = await cleanup();
      if (result.status === "failed") return retainFailure(request, result.ownership, result.code);
      return otherwise();
    };
    return { cleanup, own, afterCleanup };
  };

  /** Before a Project opened for writing is used, replies that nothing runs any more are ended. */
  const closeLeftReplies = async (): Promise<void> => {
    if (state.status !== "active" || state.activation.access !== "read-write") return;
    await Effect.runPromise(replies.opened(state.activation));
  };

  const activateWithinLifecycle = async (
    request: CanonicalProjectActivationRequest,
  ): Promise<CanonicalProjectActivationResult> => {
    const rejected = activationRejection(state, request);
    if (rejected !== undefined) return rejected;
    const refused = await dependencies.validateTarget?.(request);
    if (refused !== undefined) return refused;
    state = { status: "activating" };
    const { cleanup, own, afterCleanup } = activationOwnership(request);
    try {
      const result = await acquireProject({
        dependencies,
        request,
        cleanup,
        failed: (code, message) =>
          afterCleanup(() => activationFailure(request, "broken", code, message)),
        hold: own,
        retain: (owned, code) => {
          own(owned);
          return retainFailure(request, owned, code);
        },
        publish: (activation) => {
          own(activation.ownership);
          state = { status: "active", activation };
          return activeResult(request, activation);
        },
      });
      await closeLeftReplies();
      return result;
    } catch (error) {
      return afterCleanup(() => {
        throw error;
      });
    }
  };

  const stop = async (): Promise<void> => {
    const current = state;
    if (current.status === "stopped") return;
    if (current.status === "inactive") {
      state = { status: "stopped" };
      return;
    }
    const result = await release(ownedActivation(current));
    if (result.status === "failed")
      throw new CanonicalProjectReleaseFailed({
        message: "Canonical Project activation release failed.",
        code: result.code,
      });
    state = { status: "stopped" };
  };
  // A failed release leaves stop retryable; a successful stop stays the shared answer.
  const stopOnce = retryableAttempt(() => enqueue(stop));

  return {
    withHeldProject: (operation) =>
      enqueue(async () => {
        const projectId = heldProjectId(state);
        if (projectId === undefined) return operation(undefined);
        let inTurn = true;
        const releaseInTurn = async () => {
          // A caller that kept it past its turn is a bug: it could close what opened since.
          if (!inTurn) throw new Error("The turn of this held Project has ended.");
          const result = await release(ownedActivation(state));
          if (result.status === "released") return result;
          return { status: "failed", diagnostic: releaseDiagnostic(result.code) } as const;
        };
        try {
          return await operation({ projectId, release: releaseInTurn });
        } finally {
          inTurn = false;
        }
      }),
    activate: (request) => enqueue(() => activateWithinLifecycle(request)),
    switchProject: (request) =>
      enqueue(async () => {
        const rejected = rejectSwitchSource(state, request);
        if (rejected !== undefined)
          return decodeStrict(CanonicalProjectSwitchResultSchema, {
            status: rejected,
            request,
            diagnostic: switchDiagnostics[rejected],
          });
        const refused = await dependencies.validateTarget?.(request.to);
        if (refused !== undefined)
          return { status: "target-result", sourceReleased: false, request, target: refused };
        const released = await release(ownedActivation(state));
        if (released.status === "failed")
          return decodeStrict(CanonicalProjectSwitchResultSchema, {
            status: "release-failed",
            request,
            diagnostic: releaseDiagnostic(released.code),
          });
        return {
          status: "target-result",
          sourceReleased: true,
          request,
          target: await activateWithinLifecycle(request.to),
        };
      }),
    execute: async (request) => {
      const admission = admit(request, "command");
      if (admission.status === "refused") return commandFailure(request, admission.refusal);
      const active = admission.activation;
      if (active.access === "read-only") return commandFailure(request, "read-only");
      const submission = active.writer.settle(request.command);
      if (submission.status === "completed") return submission.result;
      const operation = submission.result;
      return drained(() => operation);
    },
    // Temporary Promise facades over the conversation programs, for the Promise-based runtime.
    conversationRead: (request) => {
      const admission = admit(request, "read");
      const run = () => Effect.runPromise(readConversation(admission, request, conversationPorts));
      return admission.status === "admitted" ? drained(run) : run();
    },
    conversationSave: (request) => {
      const admission = admit(request, "save");
      const run = () => Effect.runPromise(saveConversation(admission, request, conversationPorts));
      return admission.status === "admitted" ? drained(run) : run();
    },
    // The same facades over the reply programs. Asking for a reply, its running text and a stop
    // are not admitted work: a release would wait for the whole reply, and a switch under way
    // must not make them fail.
    replyStart: (request) =>
      Effect.runPromise(startReply(admit(request, "save"), request, replyPorts)),
    replyRead: async (request) => {
      const held = await Effect.runPromise(readHeldReply(request, replies));
      if (held !== undefined) return held;
      const admission = admit(request, "read");
      const run = () => Effect.runPromise(readStoredReplies(admission, request, replyPorts));
      return admission.status === "admitted" ? drained(run) : run();
    },
    replyStop: async (request) => stopReply(request, replies),
    replySave: (request) => {
      const admission = admit(request, "save");
      const run = () => Effect.runPromise(saveReply(admission, request, replyPorts));
      return admission.status === "admitted" ? drained(run) : run();
    },
    // Upgrades run in the lifecycle queue and only while no Project is held.
    upgrade: (request) =>
      enqueue(async () => {
        if (state.status === "stopped") return coordinatorUpgradeRefusal(request, "stopped");
        if (state.status !== "inactive") return coordinatorUpgradeRefusal(request, "holding");
        return projectUpgradeResult(request, await dependencies.storage.upgrade(request));
      }),
    holdsProject: () => state.status !== "inactive" && state.status !== "stopped",
    stop: stopOnce,
  };
}
