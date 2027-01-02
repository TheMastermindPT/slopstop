import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { decodeStrict, type ListedReply } from "@slopstop/protocol";
import { Effect, Result } from "effect";
import { expect, it } from "vitest";
import {
  ReplyAttemptIdSchema,
  type ReplyAttemptStart,
} from "../../src/execution/reply-attempt-rows.js";
import { startReplyAttempt } from "../../src/execution/reply-attempt-store.js";
import {
  readReplyPage,
  readReplySource,
  readStoredReply,
  readUnfinishedReplies,
} from "../../src/execution/reply-reads.js";
import { generationPaths } from "./project-storage-open-fixture.js";
import {
  createRequest,
  projectStorageIntegrationTimeout as timeout,
} from "./project-storage-runtime-fixture.js";
import {
  endedAt,
  endOf,
  endRecord,
  insertRawAttempt,
  model,
  type ReplyBench,
  rawSql,
  startedAt,
  withReplyBench,
} from "./reply-attempt-fixture.js";

const projectId = createRequest.projectId;
const attemptIdOf = (value: string) => decodeStrict(ReplyAttemptIdSchema, value);

type Work = Parameters<
  ReturnType<ReplyBench["session"]["control"]["currentWriter"]>["conversationRead"]
>[0];

/** The result of one read in the writer's slot. */
async function read<Value, Failure>(
  bench: ReplyBench,
  work: (tx: Parameters<Work>[0]) => Effect.Effect<Value, Failure>,
) {
  const answer = await bench.session.control.currentWriter().conversationRead(work);
  if (answer.status !== "completed") throw new Error("The read did not run.");
  return answer.result;
}

async function succeeded<Value, Failure>(
  bench: ReplyBench,
  work: (tx: Parameters<Work>[0]) => Effect.Effect<Value, Failure>,
): Promise<Value> {
  const result = await read(bench, work);
  if (Result.isFailure(result)) throw new Error(`Read failed: ${JSON.stringify(result.failure)}`);
  return result.success;
}

/** Starts and ends one attempt for message `number`; answers its id. */
async function ended(
  bench: ReplyBench,
  number: number,
  ...end: [state: "complete" | "stopped" | "failed", text: string, code?: string]
) {
  const start = bench.startOf(number);
  expect(await bench.start(start)).toMatchObject({ status: "started" });
  await bench.end(endOf(start, ...end));
  return start.attemptId;
}

const sourceOf = (bench: ReplyBench, number: number) =>
  succeeded(bench, (tx) =>
    readReplySource(tx, { projectId, answeredMessageId: bench.messageId(number) }),
  );

it("B10: the earlier texts go in order, each as what it is", { timeout }, () =>
  withReplyBench(async (bench) => {
    await ended(bench, 1, "failed", "Hel", "session-lost");
    const complete = await ended(bench, 1, "complete", "Hello");
    const stopped = await ended(bench, 2, "stopped", "Yes, b");
    await ended(bench, 3, "stopped", "an earlier try of the same message");
    expect(await sourceOf(bench, 3)).toEqual({
      status: "ready",
      branch: bench.branch,
      message: "three",
      earlier: [
        { author: "person", text: "one" },
        { author: "claude", text: "Hello" },
        { author: "person", text: "two" },
        { author: "claude", text: "Yes, b", cutOff: "stopped" },
      ],
      sentMessageIds: [1, 2, 3].map(bench.messageId),
      sentAttemptIds: [complete, stopped],
      olderOmitted: false,
    });
  }),
);

it("B10: without a complete attempt only the latest one with text goes", { timeout }, () =>
  withReplyBench(async (bench) => {
    await ended(bench, 2, "failed", "Hel", "session-lost");
    const latest = await ended(bench, 2, "stopped", "Hello wor");
    await ended(bench, 2, "failed", "", "cli-not-found");
    expect(await sourceOf(bench, 3)).toMatchObject({
      earlier: [
        { author: "person", text: "one" },
        { author: "person", text: "two" },
        { author: "claude", text: "Hello wor", cutOff: "stopped" },
      ],
      sentAttemptIds: [latest],
    });
  }),
);

it(
  "B9: texts up to exactly the limit go whole; one byte more leaves the oldest out",
  { timeout },
  () =>
    withReplyBench(async (bench) => {
      // "one" and "two" are 3 bytes each; the reply between them fills the rest.
      const filling = "é".repeat((131_072 - 6) / 2);
      await ended(bench, 1, "complete", filling);
      expect(await sourceOf(bench, 3)).toMatchObject({
        olderOmitted: false,
        earlier: [{ text: "one" }, { text: filling }, { text: "two" }],
      });
      await ended(bench, 2, "failed", "x", "session-lost");
      expect(await sourceOf(bench, 3)).toMatchObject({
        olderOmitted: true,
        earlier: [{ text: filling }, { text: "two" }, { text: "x", cutOff: "failed" }],
        sentMessageIds: [bench.messageId(2), bench.messageId(3)],
      });
    }),
);

it(
  "B9: a reply of 200,000 bytes just before the message leaves only the message",
  { timeout },
  () =>
    withReplyBench(async (bench) => {
      await ended(bench, 2, "complete", "a".repeat(200_000));
      expect(await sourceOf(bench, 3)).toMatchObject({
        message: "three",
        earlier: [],
        sentMessageIds: [bench.messageId(3)],
        sentAttemptIds: [],
        olderOmitted: true,
      });
    }),
);

it("B7: only the last message can get a reply", { timeout }, () =>
  withReplyBench(async (bench) => {
    expect(await sourceOf(bench, 2)).toEqual({ status: "not-last-message" });
    expect(
      await succeeded(bench, (tx) =>
        readReplySource(tx, {
          projectId,
          answeredMessageId: randomUUID() as ReplyAttemptStart["answeredMessageId"],
        }),
      ),
    ).toEqual({ status: "unknown-message" });
    const late = await Effect.runPromise(
      startReplyAttempt({
        writer: bench.session.control.currentWriter(),
        canonicalDatabasePath: generationPaths(bench.root).canonical,
        attempt: bench.startOf(2),
        onlyLastMessage: true,
      }),
    );
    expect(late).toEqual({ status: "not-last-message" });
    expect(await succeeded(bench, (tx) => readReplyPage(tx, { projectId, after: null }))).toEqual({
      replies: [],
      more: false,
    });
  }),
);

it("B17: the same end stored again counts as this end", { timeout }, () =>
  withReplyBench(async (bench) => {
    const start = bench.startOf(3);
    await bench.start(start);
    const end = endOf(start, "stopped", "Hel");
    await bench.end(end);
    expect(await bench.end(end)).toEqual({ status: "ended", state: "stopped" });
    expect(await bench.end({ ...end, text: "Hello" })).toEqual({
      status: "already-ended",
      state: "stopped",
    });
  }),
);

it("B20: the unfinished replies of a Project are found", { timeout }, () =>
  withReplyBench(async (bench) => {
    await ended(bench, 1, "complete", "Hello");
    const start = bench.startOf(3);
    await bench.start(start);
    expect(await succeeded(bench, (tx) => readUnfinishedReplies(tx, projectId))).toEqual([
      start.attemptId,
    ]);
  }),
);

/** 297 more messages and `texts` as complete replies, inserted raw in one transaction. */
function fillConversation(bench: ReplyBench, texts: readonly string[]) {
  const database = new DatabaseSync(generationPaths(bench.root).canonical);
  const { conversationId, branchId } = bench.branch;
  const ids: string[] = [1, 2, 3].map(bench.messageId);
  try {
    database.exec("BEGIN");
    const message = database.prepare(
      `INSERT INTO conversation_messages (message_id, conversation_id, branch_id, cursor, author,
        body, save_id, save_fingerprint, saved_at) VALUES (?, ?, ?, ?, 'user', 'm', ?, ?, ?)`,
    );
    for (let cursor = 4; cursor <= 300; cursor += 1) {
      const id = randomUUID();
      ids.push(id);
      message.run(id, conversationId, branchId, cursor, randomUUID(), "f".repeat(64), startedAt);
    }
    const attempt = database.prepare(
      `INSERT INTO conversation_reply_attempts (attempt_id, conversation_id, branch_id,
        answered_message_id, attempt_number, model_requested, state, body, start_record,
        end_record, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, 'stopped', ?, ?, ?, ?, ?)`,
    );
    const { startRecord } = bench.startOf(1);
    for (const [index, text] of texts.entries())
      attempt.run(
        randomUUID(),
        conversationId,
        branchId,
        ids[Math.min(index, 299)] ?? "",
        index < 300 ? 1 : 2,
        model,
        text,
        JSON.stringify(startRecord),
        JSON.stringify(endRecord),
        startedAt,
        endedAt,
      );
    database.exec("COMMIT");
  } finally {
    database.close();
  }
}

it("B22: 301 attempts, three of them with 4 MiB, in answers of limited size", { timeout }, () =>
  withReplyBench(async (bench) => {
    const large = `${"é".repeat(2 * 1024 * 1024 - 2)}😀`;
    const texts = Array.from({ length: 301 }, (_, index) =>
      [5, 150, 300].includes(index) ? large : `reply ${index}`,
    );
    fillConversation(bench, texts);
    const seen: ListedReply[] = [];
    let after: ListedReply["attemptId"] | null = null;
    const pageAfter = (place: typeof after) =>
      succeeded(bench, (tx) => readReplyPage(tx, { projectId, after: place }));
    for (let more = true; more; ) {
      const page: Awaited<ReturnType<typeof pageAfter>> = await pageAfter(after);
      const bytes = page.replies.reduce((sum, { text }) => sum + Buffer.byteLength(text), 0);
      expect(bytes).toBeLessThanOrEqual(262_144);
      seen.push(...page.replies);
      after = page.replies.at(-1)?.attemptId ?? null;
      more = page.more;
    }
    expect(seen).toHaveLength(301);
    expect(seen.slice(0, 5).map(({ text, whole }) => [text, whole])).toEqual(
      texts.slice(0, 5).map((text) => [text, true]),
    );
    for (const index of [5, 150, 300]) {
      expect(seen[index]).toMatchObject({ text: "", whole: false });
      const stored = await succeeded(bench, (tx) =>
        readStoredReply(tx, { projectId, attemptId: attemptIdOf(seen[index]?.attemptId ?? "") }),
      );
      expect(stored?.text === large).toBe(true);
    }
  }),
);

it("B22: a page that is exactly full is the last one", { timeout }, () =>
  withReplyBench(async (bench) => {
    fillConversation(
      bench,
      Array.from({ length: 100 }, (_, index) => `reply ${index}`),
    );
    const page = await succeeded(bench, (tx) => readReplyPage(tx, { projectId, after: null }));
    expect([page.replies.length, page.more]).toEqual([100, false]);
  }),
);

it("B22: a page says how each reply ended, in the order of the conversation", { timeout }, () =>
  withReplyBench(async (bench) => {
    const second = await ended(bench, 3, "failed", "Hel", "session-lost");
    const first = await ended(bench, 1, "complete", "Hello");
    const running = bench.startOf(3);
    await bench.start({ ...running, startRecord: { ...running.startRecord, olderOmitted: true } });
    const reply = { olderOmitted: false, whole: true };
    expect(await succeeded(bench, (tx) => readReplyPage(tx, { projectId, after: null }))).toEqual({
      replies: [
        {
          ...reply,
          attemptId: first,
          conversationMessageId: bench.messageId(1),
          attemptNumber: 1,
          text: "Hello",
          state: { state: "complete", unsaved: null },
        },
        {
          ...reply,
          attemptId: second,
          conversationMessageId: bench.messageId(3),
          attemptNumber: 1,
          text: "Hel",
          state: { state: "failed", code: "session-lost", unsaved: null },
        },
        {
          attemptId: running.attemptId,
          conversationMessageId: bench.messageId(3),
          attemptNumber: 2,
          olderOmitted: true,
          text: "",
          whole: true,
          state: { state: "unfinished" },
        },
      ],
      more: false,
    });
  }),
);

it.for([
  {
    name: "a damaged record",
    damage: "UPDATE conversation_reply_attempts SET start_record = '{}'",
  },
  {
    name: "a damaged time",
    damage: "UPDATE conversation_reply_attempts SET started_at = 'yesterday'",
  },
])("B23: $name makes the page broken, never shorter", { timeout }, ({ damage }) =>
  withReplyBench(async (bench) => {
    await ended(bench, 1, "complete", "Hello");
    rawSql(bench.root, damage);
    expect(await read(bench, (tx) => readReplyPage(tx, { projectId, after: null }))).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "ConversationStorageBroken" },
    });
  }),
);

it("B23: a page after an attempt that is not there is broken, not the end", { timeout }, () =>
  withReplyBench(async (bench) => {
    insertRawAttempt(bench, { start_record: JSON.stringify(bench.startOf(1).startRecord) });
    const after = attemptIdOf(randomUUID());
    expect(await read(bench, (tx) => readReplyPage(tx, { projectId, after }))).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "ConversationStorageBroken" },
    });
  }),
);
