import { Effect, Result } from "effect";
import type { CanonicalProjectWriter } from "../canonical-project-writer.js";
import {
  ConversationStorageBroken,
  type ConversationStorageFailure,
  conversationStorageFailure,
} from "../conversation/conversation-errors.js";
import {
  type ConversationExecutor,
  executeStatement,
  selectRows,
} from "../conversation/conversation-rows.js";
import { withReadOnlyClient } from "../conversation/conversation-store.js";
import type { LocalLibsqlClient } from "../storage/local-libsql-worker-client.js";
import {
  type EndedReplyState,
  type ReplyAttempt,
  type ReplyAttemptBranch,
  type ReplyAttemptEnd,
  ReplyAttemptSchema,
  type ReplyAttemptStart,
  type ReplyEndRefusal,
  StoredEndRowSchema,
  type StoredReplyEnd,
  type StoredReplyStart,
  StoredStartRowSchema,
  storedReplyEnd,
  storedReplyStart,
  TotalRowSchema,
} from "./reply-attempt-rows.js";

type AlreadyEnded = Readonly<{ status: "already-ended"; state: EndedReplyState }>;

type StartOutcome =
  | Readonly<{ status: "started"; attemptNumber: number }>
  | AlreadyEnded
  | Readonly<{
      status: "attempt-id-reused" | "unknown-message" | "not-last-message" | "unfinished-reply";
    }>;

type EndOutcome =
  | Readonly<{ status: "ended"; state: EndedReplyState }>
  | AlreadyEnded
  | Readonly<{ status: "unknown-attempt" }>;

/**
 * What a write answers when the store itself did not: the writer refused it, or its commit was
 * not confirmed and a check then found it absent (`not-stored`) or could not look (`uncertain`).
 */
type UnwrittenOutcome =
  | Readonly<{ status: "stale-writer" | "writer-unavailable" | "not-stored" }>
  | Readonly<{ status: "uncertain"; cause: ConversationStorageFailure }>;

export type ReplyStoreAccess = Readonly<{
  writer: Pick<CanonicalProjectWriter, "conversation">;
  canonicalDatabasePath: string;
  /** Opens the check's read-only client (default: the generation pool). */
  openReadOnlyClient?: (databasePath: string) => LocalLibsqlClient;
}>;

type StoreProgram<Value> = (
  tx: ConversationExecutor,
) => Effect.Effect<Value, ConversationStorageFailure>;

/**
 * Runs one write in the writer's slot. After an unconfirmed commit, `check` reads what is really
 * stored on a separate read-only connection.
 */
function writeOnce<Value>(
  access: ReplyStoreAccess,
  write: StoreProgram<Value>,
  check: StoreProgram<Value | undefined>,
): Effect.Effect<Value | UnwrittenOutcome, ConversationStorageFailure> {
  const checked: Effect.Effect<Value | UnwrittenOutcome> = withReadOnlyClient(access, check).pipe(
    Effect.map((found) => found ?? { status: "not-stored" as const }),
    Effect.catch((cause) => Effect.succeed({ status: "uncertain" as const, cause })),
  );
  return Effect.promise(() => access.writer.conversation(write)).pipe(
    Effect.flatMap(
      (outcome): Effect.Effect<Value | UnwrittenOutcome, ConversationStorageFailure> => {
        if (outcome.status === "completed") return Effect.fromResult(outcome.result);
        return outcome.status === "commit-uncertain"
          ? checked
          : Effect.succeed({ status: outcome.status });
      },
    ),
  );
}

/** The answer for an attempt id that is stored already, or `undefined` when it is new. */
const priorStart = Effect.fn("priorStart")(function* (
  tx: ConversationExecutor,
  start: StoredReplyStart,
): Effect.fn.Return<StartOutcome | undefined, ConversationStorageFailure> {
  const [stored] = yield* selectRows(
    tx,
    {
      sql: `SELECT conversation_id AS conversationId, branch_id AS branchId,
          answered_message_id AS answeredMessageId, model_requested AS modelRequested,
          start_record AS startRecord, attempt_number AS attemptNumber, state
        FROM conversation_reply_attempts WHERE attempt_id = ?`,
      args: [start.attemptId],
    },
    StoredStartRowSchema,
  );
  if (stored === undefined) return undefined;
  const same = [
    stored.conversationId === start.conversationId,
    stored.branchId === start.branchId,
    stored.answeredMessageId === start.answeredMessageId,
    stored.modelRequested === start.modelRequested,
    stored.startRecord === start.startRecord,
  ].every(Boolean);
  if (!same) return { status: "attempt-id-reused" };
  return stored.state === "started"
    ? { status: "started", attemptNumber: stored.attemptNumber }
    : { status: "already-ended", state: stored.state };
});

/** One counting query's answer. */
const total = Effect.fn("total")(function* (
  tx: ConversationExecutor,
  sql: string,
  args: readonly string[],
): Effect.fn.Return<number, ConversationStorageFailure> {
  const [row] = yield* selectRows(tx, { sql, args }, TotalRowSchema);
  if (row === undefined)
    return yield* new ConversationStorageBroken({ cause: "A count answered no row." });
  return row.total;
});

/** Stores a start, in the caller's write transaction: identity, then message, then branch. */
const insertStart = Effect.fn("insertStart")(function* (
  tx: ConversationExecutor,
  start: StoredReplyStart,
  onlyLastMessage: boolean,
): Effect.fn.Return<StartOutcome, ConversationStorageFailure> {
  const prior = yield* priorStart(tx, start);
  if (prior !== undefined) return prior;
  const { conversationId, branchId, answeredMessageId } = start;
  const messages = yield* total(
    tx,
    `SELECT count(*) AS total FROM conversation_messages
      WHERE conversation_id = ? AND branch_id = ? AND message_id = ?`,
    [conversationId, branchId, answeredMessageId],
  );
  if (messages === 0) return { status: "unknown-message" };
  const later = yield* total(
    tx,
    `SELECT count(*) AS total FROM conversation_messages AS later
      JOIN conversation_messages AS answered ON answered.message_id = ?
      WHERE later.branch_id = ? AND later.cursor > answered.cursor`,
    [answeredMessageId, branchId],
  );
  if (onlyLastMessage && later > 0) return { status: "not-last-message" };
  const unfinished = yield* total(
    tx,
    `SELECT count(*) AS total FROM conversation_reply_attempts
      WHERE branch_id = ? AND state = 'started'`,
    [branchId],
  );
  if (unfinished > 0) return { status: "unfinished-reply" };
  const lastNumber = yield* total(
    tx,
    `SELECT coalesce(max(attempt_number), 0) AS total FROM conversation_reply_attempts
      WHERE answered_message_id = ?`,
    [answeredMessageId],
  );
  const attemptNumber = lastNumber + 1;
  yield* executeStatement(tx, {
    sql: `INSERT INTO conversation_reply_attempts (attempt_id, conversation_id, branch_id,
        answered_message_id, attempt_number, model_requested, state, start_record, started_at)
      VALUES (?, ?, ?, ?, ?, ?, 'started', ?, ?)`,
    args: [
      start.attemptId,
      conversationId,
      branchId,
      answeredMessageId,
      attemptNumber,
      start.modelRequested,
      start.startRecord,
      start.startedAt,
    ],
  });
  return { status: "started", attemptNumber };
});

/**
 * Stores the start of a reply before anything else happens for it. Repeating the same start is
 * safe: it never makes a second attempt, and it says when the first one ended. With
 * `onlyLastMessage` a new start for an older message is refused in the same transaction.
 */
export function startReplyAttempt(
  input: ReplyStoreAccess & Readonly<{ attempt: ReplyAttemptStart; onlyLastMessage?: boolean }>,
): Effect.Effect<StartOutcome | UnwrittenOutcome, ConversationStorageFailure> {
  return Effect.suspend(() => {
    const start = storedReplyStart(input.attempt);
    return writeOnce<StartOutcome>(
      input,
      (tx) => insertStart(tx, start, input.onlyLastMessage ?? false),
      (client) => priorStart(client, start),
    );
  });
}

/** The stored state of an attempt, and whether its end is exactly `end`. */
const storedEnd = Effect.fn("storedEnd")(function* (
  tx: ConversationExecutor,
  end: StoredReplyEnd,
): Effect.fn.Return<typeof StoredEndRowSchema.Type | undefined, ConversationStorageFailure> {
  const [stored] = yield* selectRows(
    tx,
    {
      sql: `SELECT state, state <> 'started' AND state = ? AND coalesce(failure_code, '') = ?
          AND body = ? AND end_record = ? AND ended_at = ? AS sameEnd
        FROM conversation_reply_attempts WHERE attempt_id = ?`,
      args: [end.state, end.failureCode, end.text, end.endRecord, end.endedAt, end.attemptId],
    },
    StoredEndRowSchema,
  );
  return stored;
});

/** The conditional update of an end; anything but exactly one changed row is broken storage. */
const updateToEnd = (tx: ConversationExecutor, end: StoredReplyEnd) =>
  Effect.tryPromise({
    try: () =>
      tx.execute({
        sql: `UPDATE conversation_reply_attempts
          SET state = ?, failure_code = nullif(?, ''), body = ?, end_record = ?, ended_at = ?
          WHERE attempt_id = ? AND state = 'started'`,
        args: [end.state, end.failureCode, end.text, end.endRecord, end.endedAt, end.attemptId],
      }),
    catch: conversationStorageFailure,
  }).pipe(
    Effect.flatMap((updated) =>
      updated.rowsAffected === 1
        ? Effect.void
        : new ConversationStorageBroken({ cause: "The reply did not end exactly once." }),
    ),
  );

/** Ends an attempt once, in the caller's write transaction; this very end again is no second one. */
const writeEnd = Effect.fn("writeEnd")(function* (
  tx: ConversationExecutor,
  end: StoredReplyEnd,
): Effect.fn.Return<EndOutcome, ConversationStorageFailure> {
  const prior = yield* checkEnd(tx, end);
  if (prior !== undefined) return prior;
  yield* updateToEnd(tx, end);
  return { status: "ended", state: end.state };
});

/** What is stored for an end: this end, another one, no attempt, or nothing yet. */
const checkEnd = Effect.fn("checkEnd")(function* (
  client: ConversationExecutor,
  end: StoredReplyEnd,
): Effect.fn.Return<EndOutcome | undefined, ConversationStorageFailure> {
  const stored = yield* storedEnd(client, end);
  if (stored === undefined) return { status: "unknown-attempt" };
  if (stored.state === "started") return undefined;
  return { status: stored.sameEnd === 1 ? "ended" : "already-ended", state: stored.state };
});

/** An end's answer; `refused` is an end that makes no sense, stored nowhere. */
type EndAnswer =
  | EndOutcome
  | UnwrittenOutcome
  | Readonly<{ status: "refused"; reason: ReplyEndRefusal }>;

/**
 * Stores the end of a reply once, with its text and the facts of its session. A second end
 * changes nothing and says which one is stored.
 */
export function endReplyAttempt(
  input: ReplyStoreAccess & Readonly<{ end: ReplyAttemptEnd }>,
): Effect.Effect<EndAnswer, ConversationStorageFailure> {
  return Effect.suspend((): Effect.Effect<EndAnswer, ConversationStorageFailure> => {
    const end = storedReplyEnd(input.end);
    if (Result.isFailure(end)) return Effect.succeed({ status: "refused", reason: end.failure });
    return writeOnce<EndOutcome>(
      input,
      (tx) => writeEnd(tx, end.success),
      (client) => checkEnd(client, end.success),
    );
  });
}

/**
 * Every attempt of one branch, by answered message and then attempt number. One attempt that
 * cannot be read makes the whole answer broken; it is never left out.
 */
export function readReplyAttempts(
  tx: ConversationExecutor,
  branch: ReplyAttemptBranch,
): Effect.Effect<readonly ReplyAttempt[], ConversationStorageFailure> {
  return selectRows(
    tx,
    {
      sql: `SELECT a.attempt_id AS attemptId, a.conversation_id AS conversationId,
          a.branch_id AS branchId, a.answered_message_id AS answeredMessageId,
          a.attempt_number AS attemptNumber, a.model_requested AS modelRequested, a.state,
          a.failure_code AS failureCode, a.body AS text, a.start_record AS startRecord,
          a.end_record AS endRecord, a.started_at AS startedAt, a.ended_at AS endedAt
        FROM conversation_reply_attempts AS a
        LEFT JOIN conversation_messages AS m ON m.message_id = a.answered_message_id
        WHERE a.conversation_id = ? AND a.branch_id = ?
        ORDER BY m.cursor, a.attempt_number`,
      args: [branch.conversationId, branch.branchId],
    },
    ReplyAttemptSchema,
  );
}
