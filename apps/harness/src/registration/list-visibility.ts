import type {
  ListRemovalFailure,
  ProjectId,
  ProjectRegistrationRequest,
  ProjectRegistrationResult,
} from "@slopstop/protocol";
import { Effect, Schema } from "effect";
import type { HeldProject, WithHeldProject } from "../active-project-coordinator.js";
import type { LocalLibsqlTransaction } from "../storage/local-libsql-worker-client.js";
import type { UtcClock } from "../utc-clock.js";
import type { ProjectRegistrationFlow } from "./project-registration-flow.js";
import { readProjectRegistrationRecords } from "./registration-confirmation-store.js";
import type { RegistrationDatabaseOptions } from "./registry-database.js";
import { decodeRegistryRows, registrationClock } from "./registry-database.js";
import {
  type RegistryReadFailed,
  registryRead,
  withRegistryTransaction,
} from "./registry-effect.js";

const hiddenRowsSchema = Schema.Array(Schema.Struct({ projectId: Schema.String }));

const statement = (
  transaction: LocalLibsqlTransaction,
  sql: string,
  args: ReadonlyArray<string> = [],
) => registryRead(transaction, (open) => open.execute({ sql, args: [...args] }));

/** The Projects removed from the saved list; their data and registration stay. */
export function readHiddenProjectIds(
  transaction: LocalLibsqlTransaction,
): Effect.Effect<ReadonlySet<string>, RegistryReadFailed> {
  return registryRead(transaction, async (open) => {
    const rows = await open.execute(
      "SELECT project_id AS projectId FROM registration_list_visibility",
    );
    return new Set(decodeRegistryRows(hiddenRowsSchema, rows).map((row) => row.projectId));
  });
}

/** Brings a removed Project back to the saved list. */
export function showProject(transaction: LocalLibsqlTransaction, projectId: string) {
  return Effect.asVoid(
    statement(transaction, "DELETE FROM registration_list_visibility WHERE project_id = ?", [
      projectId,
    ]),
  );
}

/** Why the list cannot take `projectId` out: it does not know it as a finished Project. */
function removalRefusal(transaction: LocalLibsqlTransaction, projectId: ProjectId) {
  return Effect.gen(function* () {
    const records = yield* registryRead(transaction, readProjectRegistrationRecords);
    const record = records.find(({ reservation }) => reservation.projectId === projectId);
    if (record === undefined) return { status: "rejected", code: "PROJECT_NOT_FOUND" } as const;
    if (record.publication === undefined)
      return { status: "rejected", code: "REGISTRATION_INCOMPLETE" } as const;
    return undefined;
  });
}

function hideProject(transaction: LocalLibsqlTransaction, projectId: ProjectId, clock: UtcClock) {
  return Effect.gen(function* () {
    const refusal = yield* removalRefusal(transaction, projectId);
    if (refusal !== undefined) return refusal;
    yield* statement(
      transaction,
      "INSERT OR IGNORE INTO registration_list_visibility (project_id, hidden_at) VALUES (?, ?)",
      [projectId, clock.now()],
    );
    return { status: "removed", projectId } as const;
  });
}

/** A request to take one Project out of the list. */
type RemovalRequest = Extract<ProjectRegistrationRequest, { step: "remove-from-list" }>;

/**
 * Remove from list (option A). The active-Project guard lives only here, and it runs with the
 * close and the hide inside one turn of the coordinator's lifecycle queue: no activation, switch
 * or stop can land between them.
 */
export function createListRemoval(
  dependencies: Readonly<{
    options: RegistrationDatabaseOptions;
    withHeldProject: WithHeldProject;
  }>,
) {
  /** One short transaction on the list; a list that fails answers with its own failure. */
  const onList = <Value>(
    program: (
      transaction: LocalLibsqlTransaction,
    ) => Effect.Effect<Value | ListRemovalFailure, RegistryReadFailed>,
  ): Effect.Effect<Value | ListRemovalFailure> =>
    withRegistryTransaction(dependencies.options, program).pipe(
      Effect.catchTag("RegistryReadFailed", (failed) => Effect.succeed(failed.failure)),
    );
  const hide = (projectId: ProjectId) =>
    onList((transaction) =>
      hideProject(transaction, projectId, registrationClock(dependencies.options)),
    );
  // The list is checked before the close, so a list that cannot change costs nobody the open
  // Project, and in a transaction of its own, so nothing holds the list while the close waits.
  const closeAndHide = (held: HeldProject) =>
    Effect.gen(function* () {
      const { projectId } = held;
      const refusal = yield* onList((transaction) => removalRefusal(transaction, projectId));
      if (refusal !== undefined) return refusal;
      const closed = yield* Effect.promise(() => held.release());
      if (closed.status === "failed")
        return { status: "not-closed", projectId, diagnostic: closed.diagnostic } as const;
      const hidden = yield* hide(projectId);
      return hidden.status === "removed"
        ? ({ ...hidden, closed: true } as const)
        : ({ status: "closed-not-removed", projectId, failure: hidden } as const);
    });
  const removal = (
    request: RemovalRequest,
    held: HeldProject | undefined,
  ): Effect.Effect<ProjectRegistrationResult> => {
    if (held?.projectId !== request.projectId) return hide(request.projectId);
    if (request.closeFirst !== true)
      return Effect.succeed({ status: "rejected", code: "PROJECT_ACTIVE" } as const);
    return closeAndHide(held);
  };
  return (request: RemovalRequest): Effect.Effect<ProjectRegistrationResult> =>
    Effect.promise(() =>
      dependencies.withHeldProject<ProjectRegistrationResult>((held) =>
        Effect.runPromise(removal(request, held)),
      ),
    );
}

/** The registration flow with Remove from list answered by the removal owner. */
export function withListRemoval(
  flow: ProjectRegistrationFlow,
  remove: ReturnType<typeof createListRemoval>,
): ProjectRegistrationFlow {
  return {
    handle: (request: ProjectRegistrationRequest) =>
      request.step === "remove-from-list" ? remove(request) : flow.handle(request),
  };
}
