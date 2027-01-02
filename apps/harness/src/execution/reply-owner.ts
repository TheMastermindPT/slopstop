import { Cause, Deferred, Effect, Exit, Result, Scope } from "effect";
import { ConversationStorageBusy } from "../conversation/conversation-errors.js";
import { sha256Hex } from "../sha256-text.js";
import { requestedModel } from "./claude-cli-launch.js";
import { followClaudeSession } from "./claude-session.js";
import type { ReplyOutcome } from "./claude-session-reader.js";
import { startReplyAttempt } from "./reply-attempt-store.js";
import {
  type ReplyActivation,
  type ReplyOwner,
  type ReplyOwnerDependencies,
  type ReplyStartAnswer,
  type ReplyStorageFailure,
  ReplyWriterGone,
} from "./reply-contract.js";
import { createReplyEnds, noFacts, readInSlot, storeAccess } from "./reply-ends.js";
import { replyInput, systemPrompt } from "./reply-prompt.js";
import { readReplySource } from "./reply-reads.js";
import { createReplyRegister, type PreparedReply, type ReplyEntry } from "./reply-register.js";

/** The refusals of the store in the words of an answer. */
const refusals = {
  "attempt-id-reused": "attempt-reused",
  "unknown-message": "unknown-message",
  "not-last-message": "not-last-message",
  "unfinished-reply": "reply-running",
} as const;

/** What the store said about a start; only `run` lets Claude start. */
type StoredStart = Readonly<{ answer: ReplyStartAnswer; run?: PreparedReply }>;

/** Stores the starts of replies, each from what was fixed for it once. */
function createReplyStarts(
  dependencies: ReplyOwnerDependencies,
  ends: ReturnType<typeof createReplyEnds>,
) {
  /** Reads and fixes everything the attempt needs, or says why it is refused. */
  const prepare = Effect.fn("prepareReply")(function* (
    entry: ReplyEntry,
    activation: ReplyActivation,
  ): Effect.fn.Return<PreparedReply | "unknown-message" | "not-last-message", ReplyStorageFailure> {
    const name = yield* dependencies.projectName(activation.projectId);
    const source = yield* readInSlot(activation, (tx) =>
      readReplySource(tx, {
        projectId: activation.projectId,
        answeredMessageId: entry.messageId,
      }),
    );
    if (source.status !== "ready") return source.status;
    const prompt = systemPrompt(name);
    return {
      systemPrompt: prompt,
      input: replyInput(source.earlier, source.message),
      start: {
        ...source.branch,
        attemptId: entry.attemptId,
        answeredMessageId: entry.messageId,
        modelRequested: requestedModel,
        startedAt: dependencies.now(),
        startRecord: {
          version: 1,
          sentMessageIds: source.sentMessageIds,
          sentAttemptIds: source.sentAttemptIds,
          olderOmitted: source.olderOmitted,
          systemPromptSha256: sha256Hex(prompt),
        },
      },
    };
  });

  return Effect.fn("storeReplyStart")(function* (
    entry: ReplyEntry,
    activation: ReplyActivation,
  ): Effect.fn.Return<StoredStart, ReplyStorageFailure> {
    yield* ends.closeLeftovers(activation, entry.attemptId);
    const prepared = entry.prepared ?? (yield* prepare(entry, activation));
    if (typeof prepared === "string") return { answer: { status: "refused", reason: prepared } };
    entry.prepared = prepared;
    const stored = yield* startReplyAttempt({
      ...storeAccess(dependencies, activation),
      attempt: prepared.start,
      onlyLastMessage: true,
    });
    const { olderOmitted } = prepared.start.startRecord;
    switch (stored.status) {
      case "started":
        return { answer: { status: "started", olderOmitted }, run: prepared };
      case "already-ended":
        return { answer: { status: "started", olderOmitted } };
      case "uncertain":
        return { answer: { status: "uncertain" } };
      case "not-stored":
        return yield* new ConversationStorageBusy({ cause: "The start was not committed." });
      case "writer-unavailable":
      case "stale-writer":
        return yield* new ReplyWriterGone({ status: stored.status });
      default:
        return { answer: { status: "refused", reason: refusals[stored.status] } };
    }
  });
}

export function createReplyOwner(dependencies: ReplyOwnerDependencies): ReplyOwner {
  const register = createReplyRegister();
  const ends = createReplyEnds(dependencies, register);
  const storeStart = createReplyStarts(dependencies, ends);

  /**
   * Runs Claude for a stored start, and stores the end while the program goes away. Answers how
   * the reply ended when Claude was never asked: that end is still to be stored.
   */
  const ask = Effect.fn("askClaude")(function* (
    entry: ReplyEntry,
    activation: ReplyActivation,
    prepared: PreparedReply,
  ): Effect.fn.Return<ReplyOutcome | undefined, never, Scope.Scope> {
    // A stop may have come already, and it also ends a long search of the program, as on a drive
    // that does not answer. It stands first, so that nothing is opened after it.
    const opened = yield* Effect.raceFirst(
      Effect.as(Deferred.await(entry.stop), "stopped" as const),
      Effect.result(dependencies.openSession(prepared.systemPrompt)),
    );
    if (opened === "stopped") return { state: "stopped" };
    if (Result.isFailure(opened)) return { state: "failed", code: opened.failure.code };
    const claude = opened.success;
    const end = yield* followClaudeSession({
      listen: claude.listen,
      send: claude.send,
      terminate: claude.terminate,
      input: prepared.input,
      text: entry.text,
      changed: () => register.changed(entry),
      stop: Deferred.await(entry.stop),
    });
    yield* Effect.all([ends.settle(entry, activation, end), claude.letGo], {
      concurrency: "unbounded",
      discard: true,
    });
    return undefined;
  });

  /** Ends the program and clears up after it; what goes wrong there changes no reply. */
  const cleanUp = (session: Scope.Closeable, exit: Exit.Exit<unknown, unknown>) =>
    Scope.close(session, exit).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          const failure = Cause.squash(cause);
          // The name alone: a message can hold a path.
          dependencies.log.info(
            {
              event: "reply.clean-up-failed",
              failure: failure instanceof Error ? failure.name : typeof failure,
            },
            "Claude's program was not cleared up after.",
          );
        }),
      ),
    );

  const run = (entry: ReplyEntry, activation: ReplyActivation, prepared: PreparedReply) =>
    Effect.acquireUseRelease(
      Scope.make(),
      (session) =>
        ask(entry, activation, prepared).pipe(
          Effect.provideService(Scope.Scope, session),
          Effect.flatMap((outcome) => {
            if (outcome === undefined) return Effect.void;
            // Side by side: a program that was starting as the stop came does not wait for the
            // storage, and the stored end does not wait for a slow clean-up.
            return Effect.all(
              [
                cleanUp(session, Exit.void),
                ends.settle(entry, activation, { outcome, facts: noFacts }),
              ],
              { concurrency: "unbounded", discard: true },
            );
          }),
        ),
      (session, exit) => cleanUp(session, exit),
    );

  /** What follows a stored start, or the lack of one. */
  const afterStart = (
    entry: ReplyEntry,
    activation: ReplyActivation,
    stored: Result.Result<StoredStart, ReplyStorageFailure>,
  ): Effect.Effect<unknown> => {
    if (Result.isFailure(stored)) {
      register.rest(entry, "gone");
      return Deferred.fail(entry.answer, stored.failure);
    }
    const { answer, run: prepared } = stored.success;
    const answered = Deferred.succeed(entry.answer, answer);
    if (prepared !== undefined) return Effect.andThen(answered, run(entry, activation, prepared));
    register.rest(entry, answer.status === "uncertain" ? "uncertain" : "gone");
    return answered;
  };

  /** One attempt from its request to its rest. */
  const attempt = (entry: ReplyEntry, activation: ReplyActivation) =>
    Effect.result(storeStart(entry, activation)).pipe(
      Effect.flatMap((stored) => afterStart(entry, activation, stored)),
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (Exit.isSuccess(exit)) return;
          // A bug or the end of the process: the stored start is closed at the next opening.
          Deferred.doneUnsafe(entry.answer, Exit.failCause(exit.cause));
          if (entry.phase === "active") register.rest(entry, "gone");
        }),
      ),
    );

  return {
    start: (activation, request) => {
      const begun = register.begin(activation.projectId, request);
      if (begun.status === "refused") return Effect.succeed(begun);
      const { entry, fresh } = begun;
      const answer = Deferred.await(entry.answer);
      if (!fresh) return answer;
      return Effect.forkIn(attempt(entry, activation), dependencies.scope, {
        startImmediately: true,
      }).pipe(Effect.andThen(answer));
    },
    text: register.text,
    known: (replies) => replies.map(register.known),
    stop: (attemptId) => {
      const entry = register.get(attemptId);
      if (entry?.phase === "active") register.askToStop(entry);
    },
    save: (activation, attemptId) => {
      const entry = register.get(attemptId);
      return entry?.projectId === activation.projectId
        ? ends.saveAgain(entry, activation)
        : Effect.succeed({ status: "unknown-reply" });
    },
    opened: (activation) =>
      ends
        .closeLeftovers(activation, null)
        .pipe(
          Effect.catch((failure) =>
            Effect.sync(() =>
              dependencies.log.info(
                { event: "reply.leftovers-kept", code: failure._tag },
                "Unfinished replies could not be closed yet.",
              ),
            ),
          ),
        ),
    leave: (projectId) =>
      Effect.suspend(() => {
        const running = register.ofProject(projectId).filter(({ phase }) => phase === "active");
        for (const entry of running) {
          Deferred.doneUnsafe(entry.leaving, Effect.void);
          register.askToStop(entry);
        }
        return Effect.forEach(running, ({ done }) => Deferred.await(done), { discard: true });
      }),
  };
}
