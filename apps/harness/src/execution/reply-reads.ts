import {
  ConversationBranchIdSchema,
  ConversationIdSchema,
  type ConversationMessageId,
  ConversationMessageIdSchema,
  type ListedReply,
  type ProjectId,
  type ReplyAttemptId,
  ReplyAttemptIdSchema,
} from "@slopstop/protocol";
import { Effect, Schema } from "effect";
import {
  ConversationStorageBroken,
  type ConversationStorageFailure,
} from "../conversation/conversation-errors.js";
import { type ConversationExecutor, selectRows } from "../conversation/conversation-rows.js";
import {
  type PagedReplyAttempt,
  PagedReplyAttemptSchema,
  type ReplyAttempt,
  type ReplyAttemptBranch,
  ReplyAttemptSchema,
} from "./reply-attempt-rows.js";
import { attemptToSend, recentTexts, type SentText } from "./reply-prompt.js";
import { maximumAnswerBytes } from "./reply-text.js";

type Read<Value> = Effect.Effect<Value, ConversationStorageFailure>;

/** Replies per page. */
const pageSize = 100;

const attemptColumns = `a.attempt_id AS attemptId, a.conversation_id AS conversationId,
  a.branch_id AS branchId, a.answered_message_id AS answeredMessageId,
  a.attempt_number AS attemptNumber, a.model_requested AS modelRequested, a.state,
  a.failure_code AS failureCode, a.start_record AS startRecord, a.end_record AS endRecord,
  a.started_at AS startedAt, a.ended_at AS endedAt`;

/** The replies of a Project's own conversation. */
const projectAttempts = `conversation_reply_attempts AS a
  JOIN conversations AS c ON c.conversation_id = a.conversation_id
    AND c.project_id = ? AND c.scope_kind = 'project'
  LEFT JOIN conversation_messages AS m ON m.message_id = a.answered_message_id`;

const PlaceSchema = Schema.Struct({
  cursor: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
  number: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
});

/** Where a page begins: after the given reply, which must be there. */
const placeAfter = Effect.fn("placeAfter")(function* (
  tx: ConversationExecutor,
  projectId: ProjectId,
  after: ReplyAttemptId | null,
): Effect.fn.Return<typeof PlaceSchema.Type, ConversationStorageFailure> {
  if (after === null) return { cursor: 0, number: 0 };
  const [place] = yield* selectRows(
    tx,
    {
      sql: `SELECT m.cursor, a.attempt_number AS number FROM ${projectAttempts}
        WHERE a.attempt_id = ?`,
      args: [projectId, after],
    },
    PlaceSchema,
  );
  if (place === undefined)
    return yield* new ConversationStorageBroken({ cause: "The page follows no stored reply." });
  return place;
});

function listedReply(attempt: PagedReplyAttempt): ListedReply {
  const ended = attempt.state !== "started";
  return {
    attemptId: attempt.attemptId,
    conversationMessageId: attempt.answeredMessageId,
    attemptNumber: attempt.attemptNumber,
    olderOmitted: attempt.startRecord.olderOmitted,
    text: attempt.text ?? "",
    whole: !ended || attempt.text !== null,
    state:
      attempt.state === "started"
        ? { state: "unfinished" }
        : attempt.state === "failed"
          ? { state: "failed", code: attempt.failureCode, unsaved: null }
          : { state: attempt.state, unsaved: null },
  };
}

/**
 * One page of a Project's replies, in the order of the conversation. Texts go in while all of
 * them together fit in one answer; the others are read one by one.
 */
export const readReplyPage = Effect.fn("readReplyPage")(function* (
  tx: ConversationExecutor,
  input: Readonly<{ projectId: ProjectId; after: ReplyAttemptId | null }>,
): Effect.fn.Return<
  Readonly<{ replies: readonly ListedReply[]; more: boolean }>,
  ConversationStorageFailure
> {
  const place = yield* placeAfter(tx, input.projectId, input.after);
  // A reply whose message is missing keeps a null place: it comes first and is broken.
  const rows = yield* selectRows(
    tx,
    {
      sql: `WITH page AS (
          SELECT ${attemptColumns}, a.body, coalesce(m.cursor, 0) AS place,
            coalesce(length(CAST(a.body AS BLOB)), 0) AS bytes
          FROM ${projectAttempts}
          WHERE m.cursor IS NULL OR m.cursor > ? OR (m.cursor = ? AND a.attempt_number > ?)
          ORDER BY place, a.attempt_number LIMIT ?)
        SELECT attemptId, conversationId, branchId, answeredMessageId, attemptNumber,
          modelRequested, state, failureCode, startRecord, endRecord, startedAt, endedAt,
          CASE WHEN sum(bytes) OVER (ORDER BY place, attemptNumber) <= ? THEN body END AS text
        FROM page ORDER BY place, attemptNumber`,
      args: [
        input.projectId,
        place.cursor,
        place.cursor,
        place.number,
        pageSize + 1,
        maximumAnswerBytes,
      ],
    },
    PagedReplyAttemptSchema,
  );
  return { replies: rows.slice(0, pageSize).map(listedReply), more: rows.length > pageSize };
});

/** One stored reply with its whole text, or `undefined` when this Project has none by that id. */
export const readStoredReply = (
  tx: ConversationExecutor,
  input: Readonly<{ projectId: ProjectId; attemptId: ReplyAttemptId }>,
): Read<ReplyAttempt | undefined> =>
  selectRows(
    tx,
    {
      sql: `SELECT ${attemptColumns}, a.body AS text FROM ${projectAttempts}
        WHERE a.attempt_id = ?`,
      args: [input.projectId, input.attemptId],
    },
    ReplyAttemptSchema,
  ).pipe(Effect.map(([attempt]) => attempt));

/** The replies of a Project that are stored as started and not as ended. */
export const readUnfinishedReplies = (
  tx: ConversationExecutor,
  projectId: ProjectId,
): Read<readonly ReplyAttemptId[]> =>
  selectRows(
    tx,
    {
      sql: `SELECT a.attempt_id AS attemptId FROM ${projectAttempts} WHERE a.state = 'started'`,
      args: [projectId],
    },
    Schema.Struct({ attemptId: ReplyAttemptIdSchema }),
  ).pipe(Effect.map((rows) => rows.map(({ attemptId }) => attemptId)));

const BytesSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const AnsweredSchema = Schema.Struct({
  conversationId: ConversationIdSchema,
  branchId: ConversationBranchIdSchema,
  text: Schema.String,
  cursor: PlaceSchema.fields.cursor,
  lastCursor: PlaceSchema.fields.cursor,
});
const EarlierMessageSchema = Schema.Struct({ id: ConversationMessageIdSchema, bytes: BytesSchema });
const EarlierAttemptSchema = Schema.Struct({
  id: ReplyAttemptIdSchema,
  messageId: ConversationMessageIdSchema,
  state: Schema.Literals(["complete", "stopped", "failed"]),
  bytes: BytesSchema,
});
const BodySchema = Schema.Struct({ id: Schema.String, text: Schema.String });

type Candidate =
  | Readonly<{ author: "person"; id: ConversationMessageId; bytes: number }>
  | Readonly<{
      author: "claude";
      id: ReplyAttemptId;
      bytes: number;
      state: (typeof EarlierAttemptSchema.Type)["state"];
    }>;

/** Every earlier text that may be sent, in order: each message, then its one reply. */
function candidates(
  messages: readonly (typeof EarlierMessageSchema.Type)[],
  attempts: readonly (typeof EarlierAttemptSchema.Type)[],
): readonly Candidate[] {
  const byMessage = new Map<ConversationMessageId, (typeof EarlierAttemptSchema.Type)[]>();
  for (const attempt of attempts)
    byMessage.set(attempt.messageId, [...(byMessage.get(attempt.messageId) ?? []), attempt]);
  return messages.flatMap(({ id, bytes }): Candidate[] => {
    const reply = attemptToSend(byMessage.get(id) ?? []);
    const message = { author: "person", id, bytes } as const;
    if (reply === undefined) return [message];
    return [message, { author: "claude", id: reply.id, bytes: reply.bytes, state: reply.state }];
  });
}

function sentText(candidate: Candidate, bodies: ReadonlyMap<string, string>): SentText | undefined {
  const text = bodies.get(candidate.id);
  if (text === undefined) return undefined;
  if (candidate.author === "person") return { author: "person", text };
  return candidate.state === "complete"
    ? { author: "claude", text }
    : { author: "claude", text, cutOff: candidate.state };
}

/** What a reply to one message is made from, or why that message cannot get one. */
export type ReplySource =
  | Readonly<{ status: "unknown-message" | "not-last-message" }>
  | Readonly<{
      status: "ready";
      branch: ReplyAttemptBranch;
      message: string;
      earlier: readonly SentText[];
      sentMessageIds: readonly ConversationMessageId[];
      sentAttemptIds: readonly ReplyAttemptId[];
      olderOmitted: boolean;
    }>;

/** Reads the message to answer and the most recent earlier texts that fit, whole. */
export const readReplySource = Effect.fn("readReplySource")(function* (
  tx: ConversationExecutor,
  input: Readonly<{ projectId: ProjectId; answeredMessageId: ConversationMessageId }>,
): Effect.fn.Return<ReplySource, ConversationStorageFailure> {
  const [answered] = yield* selectRows(
    tx,
    {
      sql: `SELECT m.conversation_id AS conversationId, m.branch_id AS branchId, m.body AS text,
          m.cursor, (SELECT max(cursor) FROM conversation_messages WHERE branch_id = m.branch_id)
            AS lastCursor
        FROM conversation_messages AS m
        JOIN conversations AS c ON c.conversation_id = m.conversation_id
          AND c.project_id = ? AND c.scope_kind = 'project'
        WHERE m.message_id = ?`,
      args: [input.projectId, input.answeredMessageId],
    },
    AnsweredSchema,
  );
  if (answered === undefined) return { status: "unknown-message" };
  if (answered.cursor !== answered.lastCursor) return { status: "not-last-message" };
  const { conversationId, branchId } = answered;
  const messages = yield* selectRows(
    tx,
    {
      sql: `SELECT message_id AS id, length(CAST(body AS BLOB)) AS bytes
        FROM conversation_messages WHERE branch_id = ? AND cursor < ? ORDER BY cursor`,
      args: [branchId, answered.cursor],
    },
    EarlierMessageSchema,
  );
  const attempts = yield* selectRows(
    tx,
    {
      sql: `SELECT attempt_id AS id, answered_message_id AS messageId, state,
          length(CAST(body AS BLOB)) AS bytes
        FROM conversation_reply_attempts
        WHERE branch_id = ? AND state <> 'started' AND answered_message_id <> ?
        ORDER BY answered_message_id, attempt_number`,
      args: [branchId, input.answeredMessageId],
    },
    EarlierAttemptSchema,
  );
  const recent = recentTexts(candidates(messages, attempts));
  const bodies = yield* selectRows(
    tx,
    {
      sql: `SELECT message_id AS id, body AS text FROM conversation_messages
          WHERE message_id IN (SELECT value FROM json_each(?1))
        UNION ALL SELECT attempt_id, body FROM conversation_reply_attempts
          WHERE attempt_id IN (SELECT value FROM json_each(?1))`,
      args: [JSON.stringify(recent.texts.map(({ id }) => id))],
    },
    BodySchema,
  );
  const textById = new Map(bodies.map(({ id, text }) => [id, text]));
  const earlier = recent.texts.flatMap((candidate) => sentText(candidate, textById) ?? []);
  if (earlier.length !== recent.texts.length)
    return yield* new ConversationStorageBroken({ cause: "An earlier text could not be read." });
  return {
    status: "ready",
    branch: { conversationId, branchId },
    message: answered.text,
    earlier,
    sentMessageIds: [
      ...recent.texts.flatMap((text) => (text.author === "person" ? [text.id] : [])),
      input.answeredMessageId,
    ],
    sentAttemptIds: recent.texts.flatMap((text) => (text.author === "claude" ? [text.id] : [])),
    olderOmitted: recent.olderOmitted,
  };
});
