import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  decodeStrict,
  HarnessBootstrapSchema,
  harnessReconciliationFailureCode,
  harnessReconciliationFailureMessage,
} from "@slopstop/protocol";
import { Cause, Context, Data, Effect, Exit, Fiber, Layer, ManagedRuntime, Result } from "effect";
import type { ActiveProjectCoordinatorWithHeld } from "./active-project-coordinator.js";
import {
  type CanonicalProjectApplication,
  createCanonicalProjectApplication,
} from "./canonical-project-application.js";
import {
  ConversationStorageBroken,
  ConversationStorageBusy,
} from "./conversation/conversation-errors.js";
import { untypedRejection, unwrapRejection } from "./effect-rejection.js";
import { openInstalledClaude } from "./execution/claude-cli-process.js";
import type { ReplyOwner } from "./execution/reply-contract.js";
import { createReplyOwner } from "./execution/reply-owner.js";
import { createHarnessRequestDiagnostics } from "./harness-request-diagnostics.js";
import {
  type HarnessTransport,
  type StopHarnessRuntime,
  startHarnessRuntime,
} from "./harness-runtime.js";
import { createNodeActiveProjectCoordinator } from "./node-active-project-coordinator.js";
import {
  createProjectStorageApplication,
  type ProjectStorageOwner,
} from "./project-storage-application.js";
import type { RegistrationRegistry } from "./registration/registration-registry.js";
import {
  type ApplicationDatabaseAuthority,
  acquireApplicationDatabaseAuthority,
} from "./storage/application-database-authority.js";
import { requirePhysicalRoot } from "./storage/physical-root.js";
import { createNodeProjectStorageDependencies } from "./storage/project-storage-node-adapters.js";
import { createProjectStorageOwner } from "./storage/project-storage-store.js";
import type { ProjectStorageUpgradePort } from "./storage/project-storage-upgrade.js";
import { createUpgradeDiagnosticsLogger } from "./upgrade-diagnostics-logger.js";
import { systemUtcClock, type UtcClock } from "./utc-clock.js";
import { createUnavailableWorkspaceApplication } from "./workspace-application.js";

function trustedRoot(value: string): string {
  const root = path.resolve(fileURLToPath(value));
  if (!path.isAbsolute(root)) {
    throw new Error("Harness bootstrap root must resolve absolutely.");
  }
  return requirePhysicalRoot(root);
}

function rootsOverlap(first: string, second: string): boolean {
  const relative = path.relative(first, second);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

/** How long a process stop or a failed startup waits for the runtime dispose. */
const HARNESS_RUNTIME_DISPOSE_DEADLINE_MS = 500;

/** A runtime dispose that did not settle by its deadline; it keeps running as the process exits. */
export class HarnessRuntimeDisposeUnconfirmed extends Data.TaggedError(
  "HarnessRuntimeDisposeUnconfirmed",
)<{
  readonly message: string;
  readonly deadlineMs: number;
}> {
  constructor(deadlineMs: number) {
    super({ message: "Harness runtime dispose is unconfirmed.", deadlineMs });
  }
}

type CombinedFailureMessage = "Harness process shutdown failed." | "Harness startup failed.";

/** One failure is reported as is; two are reported together, in order, never replaced. */
function combinedFailure(failures: readonly unknown[], message: CombinedFailureMessage): unknown {
  return failures.length === 1 ? failures[0] : new AggregateError(failures, message);
}

/**
 * Disposes `runtime` and answers its failures, at most one. The dispose closes its scope
 * uninterruptibly, so it runs detached and only the wait for it is bounded: past the deadline
 * it keeps running while the process exits.
 */
function boundedDispose(
  runtime: Pick<ManagedRuntime.ManagedRuntime<unknown, unknown>, "disposeEffect">,
  deadlineMs: number,
): Effect.Effect<readonly unknown[]> {
  return Effect.forkDetach(runtime.disposeEffect).pipe(
    Effect.flatMap(Fiber.await),
    Effect.map((exit) => (Exit.isSuccess(exit) ? [] : [Cause.squash(exit.cause)])),
    Effect.timeoutOrElse({
      duration: deadlineMs,
      orElse: () => Effect.succeed([new HarnessRuntimeDisposeUnconfirmed(deadlineMs)]),
    }),
  );
}

/**
 * Builds one process runtime from `layer` and starts the harness on it. The returned stop runs
 * the program, then a bounded dispose; a startup failure is reported only after a bounded
 * dispose settled. Runs on the global runtime, which outlives the process runtime.
 */
export function launchOnProcessRuntime<Services, LayerError>(
  input: Readonly<{
    layer: Layer.Layer<Services, LayerError>;
    start: (runtime: ManagedRuntime.ManagedRuntime<Services, LayerError>) => StopHarnessRuntime;
    disposeDeadlineMs?: number;
  }>,
): Promise<StopHarnessRuntime> {
  const deadlineMs = input.disposeDeadlineMs ?? HARNESS_RUNTIME_DISPOSE_DEADLINE_MS;
  const runtime = ManagedRuntime.make(input.layer);
  const shutdown = (stopHarness: StopHarnessRuntime) =>
    Effect.gen(function* () {
      const program = yield* Effect.result(
        Effect.tryPromise({ try: () => stopHarness(), catch: untypedRejection }),
      );
      const failures = [
        ...(Result.isFailure(program) ? [program.failure.cause] : []),
        ...(yield* boundedDispose(runtime, deadlineMs)),
      ];
      if (failures.length > 0) {
        return yield* untypedRejection(
          combinedFailure(failures, "Harness process shutdown failed."),
        );
      }
    });
  return Effect.runPromise(
    Effect.gen(function* () {
      const started = yield* Effect.result(
        Effect.try({ try: () => input.start(runtime), catch: untypedRejection }),
      );
      if (Result.isSuccess(started)) return started.success;
      const disposeFailures = yield* boundedDispose(runtime, deadlineMs);
      return yield* untypedRejection(
        combinedFailure([started.failure.cause, ...disposeFailures], "Harness startup failed."),
      );
    }),
  ).then(
    (stopHarness) => {
      // Built at the Promise edge, after the startup ran: every call shares one stop outcome.
      let disposal: Promise<void> | undefined;
      return () => {
        disposal ??= Effect.runPromise(shutdown(stopHarness)).catch((failure: unknown) => {
          throw unwrapRejection(failure);
        });
        return disposal;
      };
    },
    (failure: unknown) => {
      throw unwrapRejection(failure);
    },
  );
}

/** The two Pino calls the harness process log is used through, each with an optional message. */
export type HarnessProcessLogger = Readonly<{
  info(fields: Readonly<Record<string, unknown>>, message?: string): void;
  warn(fields: Readonly<Record<string, unknown>>, message?: string): void;
}>;

type HarnessRuntimeIo = Readonly<{
  transport: HarnessTransport;
  /** The process log: upgrade, reconciliation and request-failure diagnostics go here. */
  logger: HarnessProcessLogger;
  /**
   * The clock for registration times and message `sentAt`; the system clock when absent.
   * Project Storage and the canonical coordinator read `systemUtcClock` directly.
   */
  clock?: UtcClock;
}>;

export async function startHarnessProcessRuntime(
  input: HarnessRuntimeIo & Readonly<{ bootstrap: unknown }>,
): Promise<StopHarnessRuntime> {
  return launchHarnessProcessRuntime(checkHarnessBootstrap(input.bootstrap), input);
}

/** Decodes the bootstrap message and checks its roots; it throws before any runtime exists. */
export function checkHarnessBootstrap(message: unknown): HarnessRootPaths {
  const bootstrap = decodeStrict(HarnessBootstrapSchema, message);
  const applicationStorageRoot = trustedRoot(bootstrap.applicationStorageRootUrl);
  const migrationResourcesRoot = trustedRoot(bootstrap.migrationResourcesRootUrl);
  if (
    rootsOverlap(applicationStorageRoot, migrationResourcesRoot) ||
    rootsOverlap(migrationResourcesRoot, applicationStorageRoot)
  ) {
    throw new Error("Harness bootstrap roots must not overlap.");
  }
  return { applicationStorageRoot, migrationResourcesRoot };
}

export function launchHarnessProcessRuntime(
  roots: HarnessRootPaths,
  input: HarnessRuntimeIo,
): Promise<StopHarnessRuntime> {
  // One runtime per harness process builds the owners once, sharing one application
  // database authority. Their shutdown order stays explicit in the harness runtime.
  return launchOnProcessRuntime({
    layer: harnessServicesLayer(roots, input.logger, input.clock),
    start: (runtime) => {
      const services = runtime.runSync(
        Effect.gen(function* () {
          return {
            applicationDatabase: yield* ApplicationDatabase,
            projectStorage: yield* ProjectStorage,
            registration: yield* ProjectRegistration,
            canonicalProjects: yield* CanonicalProjects,
            clock: yield* ProcessClock,
            requestDiagnostics: createHarnessRequestDiagnostics(yield* HarnessLog),
          };
        }),
      );
      const { registration, requestDiagnostics } = services;
      return startHarnessRuntime({
        projectRegistration: withListRemoval(
          registration.flow,
          createListRemoval({
            options: registration.options,
            withHeldProject: services.canonicalProjects.withHeldProject,
          }),
        ),
        projectListing: createRegistrationListing(registration),
        applicationDatabase: services.applicationDatabase,
        transport: input.transport,
        requestDiagnostics,
        canonicalProjectApplication: services.canonicalProjects,
        workspaceApplication: createUnavailableWorkspaceApplication(requestDiagnostics),
        projectStorageApplication: createProjectStorageApplication(
          services.projectStorage,
          requestDiagnostics,
        ),
        harnessVersion: "0.0.0",
        createId: randomUUID,
        now: services.clock.now,
        runtime,
      });
    },
  });
}

type HarnessRootPaths = Readonly<{
  applicationStorageRoot: string;
  migrationResourcesRoot: string;
}>;

/**
 * The harness process log, built once by its Layer: the upgrade diagnostics, the start's
 * reconciliation warning and the request diagnostics are all written through it.
 */
class HarnessLog extends Context.Service<HarnessLog, HarnessProcessLogger>()(
  "slopstop/harness/HarnessLog",
) {}
/** The clock for registration times and message `sentAt`, built by its Layer. */
export class ProcessClock extends Context.Service<ProcessClock, UtcClock>()(
  "slopstop/harness/ProcessClock",
) {}
class HarnessRoots extends Context.Service<HarnessRoots, HarnessRootPaths>()(
  "slopstop/harness/HarnessRoots",
) {}
/** The harness process's one shared application database authority, built by its Layer. */
export class ApplicationDatabase extends Context.Service<
  ApplicationDatabase,
  ApplicationDatabaseAuthority
>()("slopstop/harness/ApplicationDatabase") {}
class ProjectStorage extends Context.Service<
  ProjectStorage,
  ProjectStorageOwner & ProjectStorageUpgradePort
>()("slopstop/harness/ProjectStorage") {}
class ProjectRegistration extends Context.Service<
  ProjectRegistration,
  Readonly<{
    registry: RegistrationRegistry;
    owner: ReturnType<typeof createProjectRegistrationOwner>;
    observer: ProjectRegistrationObserver;
    flow: ProjectRegistrationFlow;
    options: RegistrationDatabaseOptions;
  }>
>()("slopstop/harness/ProjectRegistration") {}
/** The one owner of Claude's running replies, built by its Layer. */
class ClaudeReplies extends Context.Service<ClaudeReplies, ReplyOwner>()(
  "slopstop/harness/ClaudeReplies",
) {}
class CanonicalProjects extends Context.Service<
  CanonicalProjects,
  CanonicalProjectApplication & Pick<ActiveProjectCoordinatorWithHeld, "withHeldProject">
>()("slopstop/harness/CanonicalProjects") {}

const applicationDatabaseLayer = Layer.effect(
  ApplicationDatabase,
  Effect.gen(function* () {
    // Scoped: disposing the runtime closes an authority the shutdown never stopped or withheld.
    // `checkHarnessBootstrap` already canonicalized the roots, so a refusal here is a broken
    // invariant: it dies with the tagged error, and the startup failure reports it.
    return yield* Effect.orDie(acquireApplicationDatabaseAuthority(yield* HarnessRoots));
  }),
);

const projectStorageLayer = Layer.effect(
  ProjectStorage,
  Effect.gen(function* () {
    const roots = yield* HarnessRoots;
    return createProjectStorageOwner(
      createNodeProjectStorageDependencies({
        ...roots,
        applicationVersion: "0.0.0",
        applicationDatabase: yield* ApplicationDatabase,
        upgradeDiagnostics: createUpgradeDiagnosticsLogger(yield* HarnessLog),
      }),
    );
  }),
);

/**
 * Settles the observations a killed harness left unsettled. A new installation has no journal
 * yet, so there is nothing to settle, and reconciling would create its database. A broken
 * reconciliation logs one code-only warning; its rows keep the gates closed.
 */
function reconcileLeftObservations(
  registry: Pick<RegistrationRegistry, "reconcileAtStart">,
  input: Readonly<{ applicationStorageRoot: string; logger: HarnessProcessLogger }>,
) {
  return Effect.gen(function* () {
    const journal = path.join(input.applicationStorageRoot, "application.db");
    if (!(yield* Effect.sync(() => existsSync(journal)))) return;
    const outcome = yield* Effect.result(
      Effect.tryPromise(() =>
        registry.reconcileAtStart(
          process.platform === "win32" ? createWindowsObserverAbsencePort() : undefined,
        ),
      ),
    );
    if (Result.isSuccess(outcome) && reconciliationAnswered(outcome.success.status)) return;
    yield* Effect.sync(() =>
      input.logger.warn(
        { code: harnessReconciliationFailureCode },
        harnessReconciliationFailureMessage,
      ),
    );
  });
}

/** Settled, or left pending for an observation whose absence is not proven: not broken. */
function reconciliationAnswered(status: string): boolean {
  return status === "settled" || status === "pending-recovery";
}

const projectRegistrationLayer = Layer.effect(
  ProjectRegistration,
  Effect.gen(function* () {
    const roots = yield* HarnessRoots;
    const options = {
      ...roots,
      applicationVersion: "0.0.0",
      applicationDatabase: yield* ApplicationDatabase,
      clock: yield* ProcessClock,
    };
    const selection = createDirectoryHandoff();
    const registry = createRegistrationRegistry(options, selection.port);
    // The registry's unsettled-observer gates wait for this one reconciliation to end.
    yield* Effect.forkScoped(
      reconcileLeftObservations(registry, {
        applicationStorageRoot: roots.applicationStorageRoot,
        logger: yield* HarnessLog,
      }),
    );
    const observer = createProjectRegistrationObserver(
      createGitVersionInspection(
        registry,
        createVersionObservationExecution({
          inspectIdentity: observeSelectedExecutable,
          journal: registry,
          child: createWindowsVersionChild(roots.applicationStorageRoot),
        }),
      ),
      registry,
    );
    const owner = createProjectRegistrationOwner(registry, options, roots.applicationStorageRoot);
    return {
      registry,
      owner,
      observer,
      options,
      flow: createProjectRegistrationFlow({
        registry,
        observer,
        selection,
        discoverGit: () => discoverGitExecutable(process.env),
        createId: randomUUID,
        owner,
        options,
      }),
    };
  }),
);

/** A name that could not be read, as the storage failure a reply answers with. */
const nameFailure = (failed: RegistryReadFailed) =>
  failed.failure.status === "unavailable"
    ? new ConversationStorageBusy({ cause: failed })
    : new ConversationStorageBroken({ cause: failed });

const claudeRepliesLayer = Layer.effect(
  ClaudeReplies,
  Effect.gen(function* () {
    const roots = yield* HarnessRoots;
    const registryOptions = { ...roots, applicationDatabase: yield* ApplicationDatabase };
    return createReplyOwner({
      // Disposing the runtime ends a reply that the shutdown did not stop.
      scope: yield* Effect.scope,
      openSession: openInstalledClaude({
        environment: process.env,
        storageRoot: roots.applicationStorageRoot,
      }),
      projectName: (projectId) =>
        readListedProjectName(registryOptions, projectId).pipe(Effect.mapError(nameFailure)),
      now: systemUtcClock.now,
      log: yield* HarnessLog,
    });
  }),
);

const canonicalProjectsLayer = Layer.effect(
  CanonicalProjects,
  Effect.gen(function* () {
    const roots = yield* HarnessRoots;
    const applicationDatabase = yield* ApplicationDatabase;
    const registryOptions = { ...roots, applicationDatabase };
    const coordinator = createNodeActiveProjectCoordinator({
      validateTarget: createRegisteredProjectTargetValidation(registryOptions),
      validateSession: createRegisteredProjectSessionValidation(registryOptions),
      storage: yield* ProjectStorage,
      replies: yield* ClaudeReplies,
    });
    return {
      ...createCanonicalProjectApplication(coordinator),
      withHeldProject: coordinator.withHeldProject,
    };
  }),
);

/**
 * The harness process's application Layer: the owners built once for its one runtime, sharing
 * one application database authority.
 */
export function harnessServicesLayer(
  roots: HarnessRootPaths,
  log: HarnessProcessLogger,
  clock: UtcClock = systemUtcClock,
) {
  return canonicalProjectsLayer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(projectStorageLayer, projectRegistrationLayer, claudeRepliesLayer),
    ),
    Layer.provideMerge(applicationDatabaseLayer),
    Layer.provideMerge(Layer.succeed(HarnessRoots, roots)),
    Layer.provideMerge(Layer.succeed(HarnessLog, log)),
    Layer.provideMerge(Layer.succeed(ProcessClock, clock)),
  );
}

import {
  createProjectRegistrationObserver,
  type ProjectRegistrationObserver,
} from "./project-registration-observer.js";
import { discoverGitExecutable } from "./registration/git-executable-discovery.js";
import { createGitVersionInspection } from "./registration/git-version-inspection.js";
import { createListRemoval, withListRemoval } from "./registration/list-visibility.js";
import { readListedProjectName } from "./registration/project-listing.js";
import {
  createDirectoryHandoff,
  createProjectRegistrationFlow,
  type ProjectRegistrationFlow,
} from "./registration/project-registration-flow.js";
import { createProjectRegistrationOwner } from "./registration/project-registration-owner.js";
import {
  createRegisteredProjectSessionValidation,
  createRegisteredProjectTargetValidation,
} from "./registration/registered-project-selection.js";
import { createRegistrationListing } from "./registration/registration-listing.js";
import { createRegistrationRegistry } from "./registration/registration-registry.js";
import type { RegistrationDatabaseOptions } from "./registration/registry-database.js";
import type { RegistryReadFailed } from "./registration/registry-effect.js";
import { createVersionObservationExecution } from "./registration/version-observation-execution.js";
import { createWindowsObserverAbsencePort } from "./registration/windows-observer-absence.js";
import { createWindowsVersionChild } from "./registration/windows-version-child.js";
import { observeSelectedExecutable } from "./storage/repository-identity-observer.js";
