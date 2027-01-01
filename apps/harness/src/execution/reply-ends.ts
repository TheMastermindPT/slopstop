import { projectConversationDiagnostics as rows } from "@slopstop/protocol";
import { Deferred, Effect } from "effect";
import {
  ConversationStorageBusy,
  type ConversationStorageFailure,
} from "../conversation/conversation-errors.js";
import type { ConversationExecutor } from "../conversation/conversation-rows.js";
import type { ClaudeSessionEnd } from "./claude-session.js";
import { createClaudeSessionReader } from "./claude-session-reader.js";
import type { ReplyAttemptEnd } from "./reply-attempt-rows.js";
import { endReplyAttempt, type ReplyStoreAccess } from "./reply-attempt-store.js";
import {
  type ReplyActivation,
  type ReplyOwnerDependencies,
  type ReplySaveAnswer,
  type ReplyStorageFailure,
  ReplyWriterGone,
} from "./reply-contract.js";
import { readUnfinishedReplies } from "./reply-reads.js";
import type { ReplyEntry, ReplyRegister } from "./reply-register.js";

const maximumTries = 3;
const betweenTriesMs = 500;

/** The facts of a session that never reported any. */
export const noFacts = createClaudeSessionReader().facts();

type StoredEnd =
  | Readonly<{ status: "saved" | "replaced" }>
  | Extract<ReplySaveAnswer, { status: "not-saved" }>;

const unsaved = (row: Readonly<{ code: string }>, retryable: boolean) =>
  ({ status: "not-saved", unsaved: { code: row.code, retryable } }) as const;

/** What each answer of the store means for an end. */
const storedEnds = {
  ended: { status: "saved" },
  "already-ended": { status: "replaced" },
  "stale-writer": unsaved(rows.staleWriter, false),
  "writer-unavailable": unsaved(rows.writerUnavailable, false),
  "not-stored": unsaved(rows.storageUnavailable, true),
  uncertain: unsaved(rows.saveUnconfirmed, true),
  // Its start is not there, or the end contradicts itself: storing it can never work.
  "unknown-attempt": unsaved(rows.storageBroken, false),
  refused: unsaved(rows.storageBroken, false),
} as const satisfies Record<
  Effect.Success<ReturnType<typeof endReplyAttempt>>["status"],
  StoredEnd
>;

const failedEnd = (failure: ConversationStorageFailure): StoredEnd =>
  failure._tag === "ConversationStorageBusy"
    ? unsaved(rows.storageUnavailable, true)
    : unsaved(rows.storageBroken, true);

function shownEnd(end: ReplyAttemptEnd, stored: StoredEnd): ReplyEntry["end"] {
  if (stored.status === "replaced") return { state: "replaced" };
  const missing = stored.status === "not-saved" ? stored.unsaved : null;
  return end.state === "failed"
    ? { state: "failed", code: end.failureCode ?? "", unsaved: missing }
    : { state: end.state, unsaved: missing };
}

/** How the store is reached through an opening of a Project. */
export const storeAccess = (
  dependencies: Pick<ReplyOwnerDependencies, "openReadOnlyClient">,
  activation: ReplyActivation,
): ReplyStoreAccess => ({
  writer: activation.writer,
  canonicalDatabasePath: activation.canonicalDatabasePath,
  ...(dependencies.openReadOnlyClient === undefined
    ? {}
    : { openReadOnlyClient: dependencies.openReadOnlyClient }),
});

/** Runs a read in the writer's slot, after every write before it. */
export const readInSlot = <Value>(
  activation: ReplyActivation,
  program: (tx: ConversationExecutor) => Effect.Effect<Value, ConversationStorageFailure>,
): Effect.Effect<Value, ReplyStorageFailure> =>
  Effect.promise(() => activation.writer.conversationRead(program)).pipe(
    Effect.flatMap(
      (outcome): Effect.Effect<Value, ReplyStorageFailure> =>
        outcome.status === "completed"
          ? Effect.fromResult(outcome.result)
          : new ReplyWriterGone({ status: outcome.status }),
    ),
  );

/** An end that is only here is never replaced by "interrupted". */
const stillHeld = (entry: ReplyEntry | undefined) =>
  entry?.phase === "active" || entry?.phase === "unsaved";

const interruptedEnd = (attemptId: ReplyEntry["attemptId"], endedAt: string): ReplyAttemptEnd => ({
  attemptId,
  state: "failed",
  text: "",
  failureCode: "interrupted",
  endRecord: noFacts,
  endedAt,
});

/** For an end that must be stored before anything else happens: not storing it is a failure. */
function requireStored(
  stored: Effect.Success<ReturnType<typeof endReplyAttempt>>,
): Effect.Effect<void, ReplyStorageFailure> {
  switch (stored.status) {
    case "writer-unavailable":
    case "stale-writer":
      return Effect.fail(new ReplyWriterGone({ status: stored.status }));
    case "uncertain":
      return Effect.fail(stored.cause);
    case "not-stored":
      return Effect.fail(new ConversationStorageBusy({ cause: "The end was not committed." }));
    default:
      return Effect.void;
  }
}

/** Stores the ends of replies: of one that just ended, and of those nothing runs any more. */
export function createReplyEnds(
  dependencies: Pick<ReplyOwnerDependencies, "now" | "log" | "openReadOnlyClient">,
  register: ReplyRegister,
) {
  const store = (activation: ReplyActivation, end: ReplyAttemptEnd) =>
    endReplyAttempt({ ...storeAccess(dependencies, activation), end });

  /** One try to store the end of an entry, and what the window is told about it. */
  const tryToStore = (
    entry: ReplyEntry,
    activation: ReplyActivation,
    end: ReplyAttemptEnd,
  ): Effect.Effect<StoredEnd> =>
    store(activation, end).pipe(
      Effect.map(({ status }): StoredEnd => storedEnds[status]),
      Effect.catch((failure) => Effect.succeed(failedEnd(failure))),
      Effect.tap((stored) =>
        Effect.sync(() => {
          // While more tries may come, the window is told nothing.
          if (entry.phase === "active") return;
          show(entry, end, stored);
        }),
      ),
    );

  const show = (entry: ReplyEntry, end: ReplyAttemptEnd, stored: StoredEnd) => {
    entry.end = shownEnd(end, stored);
    register.rest(entry, stored.status === "not-saved" ? "unsaved" : "settled");
  };

  /** Tries again to store an end that is only here; nothing happens to any other entry. */
  const storeKept = (entry: ReplyEntry, activation: ReplyActivation) =>
    entry.phase === "unsaved" && entry.toStore !== undefined
      ? tryToStore(entry, activation, entry.toStore)
      : Effect.succeed({ status: "unknown-reply" } as const);

  return {
    /** Stores the end of a reply: three tries, or only the one under way once it is being left. */
    settle: Effect.fn("settleReply")(function* (
      entry: ReplyEntry,
      activation: ReplyActivation,
      { outcome, facts }: ClaudeSessionEnd,
    ) {
      const end: ReplyAttemptEnd = {
        attemptId: entry.attemptId,
        state: outcome.state,
        text: entry.text.value(),
        failureCode: outcome.state === "failed" ? outcome.code : null,
        endRecord: facts,
        endedAt: dependencies.now(),
      };
      entry.toStore = end;
      dependencies.log.info(
        { event: "reply.ended", state: outcome.state, code: end.failureCode },
        "Reply ended.",
      );
      let stored = yield* tryToStore(entry, activation, end);
      for (let tries = 1; tries < maximumTries; tries += 1) {
        const canRetry = stored.status === "not-saved" && stored.unsaved.retryable;
        if (!canRetry || (yield* Deferred.isDone(entry.leaving))) break;
        yield* Deferred.await(entry.leaving).pipe(
          Effect.timeoutOrElse({ duration: betweenTriesMs, orElse: () => Effect.void }),
        );
        stored = yield* tryToStore(entry, activation, end);
      }
      show(entry, end, stored);
    }),

    /** Tries again to store an end that is only here; one that is stored already says so. */
    saveAgain: (entry: ReplyEntry, activation: ReplyActivation): Effect.Effect<ReplySaveAnswer> => {
      if (entry.phase === "settled")
        return Effect.succeed({ status: entry.end?.state === "replaced" ? "replaced" : "saved" });
      return storeKept(entry, activation);
    },

    /** Ends the replies of the Project that nothing runs, except `current`. */
    closeLeftovers: Effect.fn("closeLeftoverReplies")(function* (
      activation: ReplyActivation,
      current: ReplyEntry["attemptId"] | null,
    ): Effect.fn.Return<void, ReplyStorageFailure> {
      for (const entry of register.ofProject(activation.projectId))
        yield* storeKept(entry, activation);
      const unfinished = yield* readInSlot(activation, (tx) =>
        readUnfinishedReplies(tx, activation.projectId),
      );
      for (const attemptId of unfinished) {
        const entry = register.get(attemptId);
        if (attemptId === current || stillHeld(entry)) continue;
        yield* store(activation, interruptedEnd(attemptId, dependencies.now())).pipe(
          Effect.flatMap(requireStored),
        );
        if (entry !== undefined) register.rest(entry, "gone");
      }
    }),
  };
}
