import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { decodeStrict } from "@slopstop/protocol";
import { Effect } from "effect";
import type { CanonicalProjectWriter } from "../../src/canonical-project-writer.js";
import {
  type ReplyAttemptBranch,
  type ReplyAttemptEnd,
  ReplyAttemptIdSchema,
  type ReplyAttemptStart,
} from "../../src/execution/reply-attempt-rows.js";
import {
  endReplyAttempt,
  readReplyAttempts,
  startReplyAttempt,
} from "../../src/execution/reply-attempt-store.js";
import {
  type ConversationSession,
  inConversationProject,
  openReadOnlyClient,
  readConversation,
  saveOutcome,
} from "./conversation-writer-fixture.js";
import { generationPaths } from "./project-storage-open-fixture.js";
import { orderedRows } from "./project-storage-upgrade-fixture.js";
import { newMessage } from "./runtime-name-fixture.js";

export const model = "claude-opus-5-6";
export const startedAt = "2027-01-02T10:00:00.000Z";
export const endedAt = "2027-01-02T10:00:09.000Z";

const attemptId = () => decodeStrict(ReplyAttemptIdSchema, randomUUID());

/** What one reply test works with: the stored messages and the attempts over them. */
export type ReplyBench = Readonly<{
  root: string;
  session: ConversationSession;
  branch: ReplyAttemptBranch;
  /** The stored message `number` (1, 2, 3). */
  messageId(number: number): ReplyAttemptStart["answeredMessageId"];
  /** The start of a reply to message `number`, with a new attempt id. */
  startOf(number: number, changes?: Partial<ReplyAttemptStart>): ReplyAttemptStart;
  start(
    start: ReplyAttemptStart,
    writer?: CanonicalProjectWriter,
  ): Promise<Effect.Success<ReturnType<typeof startReplyAttempt>>>;
  end(
    end: ReplyAttemptEnd,
    writer?: CanonicalProjectWriter,
  ): Promise<Effect.Success<ReturnType<typeof endReplyAttempt>>>;
  read(): ReturnType<typeof readAttempts>;
}>;

export const endRecord: ReplyAttemptEnd["endRecord"] = {
  version: 1,
  cliVersion: "2.1.356",
  modelAnswered: model,
  usage: {
    inputTokens: 12,
    outputTokens: 34,
    cacheReadInputTokens: 5,
    cacheCreationInputTokens: 0,
  },
  injected: [{ kind: "environment", tokens: 210 }],
};

/** An end with the fixed record and time. */
export function endOf(
  start: Pick<ReplyAttemptStart, "attemptId">,
  state: ReplyAttemptEnd["state"],
  text: string,
  failureCode: string | null = null,
): ReplyAttemptEnd {
  return { attemptId: start.attemptId, state, text, failureCode, endRecord, endedAt };
}

function readAttempts(writer: CanonicalProjectWriter, branch: ReplyAttemptBranch) {
  return writer.conversationRead((tx) => readReplyAttempts(tx, branch));
}

/** The reply operations over an open Conversation session whose messages are stored. */
export async function replyBench(session: ConversationSession, root: string): Promise<ReplyBench> {
  const conversation = await readConversation(session);
  if (conversation === null) throw new Error("The fixture has no conversation.");
  const { conversationId, branchId, messages } = conversation;
  const branch = { conversationId, branchId } as ReplyAttemptBranch;
  const messageId = (number: number) => {
    const message = messages[number - 1];
    if (message === undefined) throw new Error(`No stored message ${number}.`);
    return message.messageId;
  };
  const access = (writer = session.control.currentWriter()) => ({
    writer,
    canonicalDatabasePath: generationPaths(root).canonical,
    openReadOnlyClient,
  });
  return {
    root,
    session,
    branch,
    messageId,
    startOf: (number, changes = {}) => ({
      ...branch,
      attemptId: attemptId(),
      answeredMessageId: messageId(number),
      modelRequested: model,
      startRecord: {
        version: 1,
        sentMessageIds: messages.slice(0, number).map((message) => message.messageId),
        sentAttemptIds: [],
        olderOmitted: false,
        systemPromptSha256: "e".repeat(64),
      },
      startedAt,
      ...changes,
    }),
    start: (start, writer) =>
      Effect.runPromise(startReplyAttempt({ ...access(writer), attempt: start })),
    end: (end, writer) => Effect.runPromise(endReplyAttempt({ ...access(writer), end })),
    read: () => readAttempts(session.control.currentWriter(), branch),
  };
}

/** Runs `body` on a new Project with three stored messages. */
export function withReplyBench(body: (bench: ReplyBench) => Promise<void>): Promise<void> {
  return inConversationProject(
    async (session, root) => {
      for (const [revision, text] of ["one", "two", "three"].entries())
        await saveOutcome(session, newMessage(revision, text));
      await body(await replyBench(session, root));
    },
    { pinCanonical: false },
  );
}

/** Every stored attempt row, raw. */
export function attemptRows(root: string) {
  return orderedRows({
    databasePath: generationPaths(root).canonical,
    table: "conversation_reply_attempts",
  }) as Record<string, unknown>[];
}

/** Runs raw SQL on the Project database with its foreign keys enforced. */
export function rawSql(root: string, sql: string, ...args: (string | number | null)[]): void {
  const database = new DatabaseSync(generationPaths(root).canonical);
  try {
    database.exec("PRAGMA foreign_keys = ON");
    database.prepare(sql).run(...args);
  } finally {
    database.close();
  }
}

/** Inserts one raw attempt row; `changes` replaces columns of a valid `started` row. */
export function insertRawAttempt(
  bench: ReplyBench,
  changes: Readonly<Record<string, string | number | null>> = {},
): void {
  const row = {
    attempt_id: randomUUID(),
    conversation_id: bench.branch.conversationId,
    branch_id: bench.branch.branchId,
    answered_message_id: bench.messageId(1),
    attempt_number: 1,
    model_requested: model,
    state: "started",
    failure_code: null,
    body: null,
    start_record: "{}",
    end_record: null,
    started_at: startedAt,
    ended_at: null,
    ...changes,
  };
  const columns = Object.keys(row);
  rawSql(
    bench.root,
    `INSERT INTO conversation_reply_attempts (${columns.join(", ")})
      VALUES (${columns.map(() => "?").join(", ")})`,
    ...Object.values(row),
  );
}

/** The columns of a raw row that ended. */
export const rawEnd = { body: "", end_record: "{}", ended_at: endedAt } as const;
