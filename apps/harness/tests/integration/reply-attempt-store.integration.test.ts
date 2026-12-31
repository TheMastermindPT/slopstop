import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { moveWriterFence } from "./conversation-fence-fixture.js";
import {
  failedWith,
  readOnlyClientOpenHooks,
  reopenConversationProject,
  saveOutcome,
} from "./conversation-writer-fixture.js";
import { projectStorageIntegrationTimeout } from "./project-storage-runtime-fixture.js";
import { writerClientFaults } from "./project-storage-upgrade-fixture.js";
import {
  attemptRows,
  endedAt,
  endOf,
  endRecord,
  insertRawAttempt,
  model,
  type ReplyBench,
  rawEnd,
  rawSql,
  replyBench,
  startedAt,
  withReplyBench,
} from "./reply-attempt-fixture.js";
import { completed, newMessage } from "./runtime-name-fixture.js";

const timeout = projectStorageIntegrationTimeout * 2;
const maximumBytes = 4_194_304;

const attemptsOf = async (bench: ReplyBench) => completed(await bench.read());

/** Starts a reply to message `number` and answers its start. */
async function started(bench: ReplyBench, number: number) {
  const start = bench.startOf(number);
  expect(await bench.start(start)).toMatchObject({ status: "started" });
  return start;
}

it("B8: keeps the start of a reply when the app stops before its end", { timeout }, async () => {
  let projectRoot = "";
  let start: ReturnType<ReplyBench["startOf"]> | undefined;
  await withReplyBench(async (bench) => {
    projectRoot = bench.root;
    start = bench.startOf(1);
    expect(await bench.start(start)).toEqual({ status: "started", attemptNumber: 1 });
  });
  await reopenConversationProject(projectRoot, async (session) => {
    const bench = await replyBench(session, projectRoot);
    expect(await attemptsOf(bench)).toEqual([
      {
        attemptId: start?.attemptId,
        ...bench.branch,
        answeredMessageId: bench.messageId(1),
        attemptNumber: 1,
        modelRequested: model,
        state: "started",
        failureCode: null,
        text: null,
        startRecord: start?.startRecord,
        endRecord: null,
        startedAt,
        endedAt: null,
      },
    ]);
  });
});

/** A text of exactly `bytes` UTF-8 bytes, with accents, emoji and ASCII. */
function textOfBytes(bytes: number): string {
  const unit = "é🎉ação ";
  const size = Buffer.byteLength(unit, "utf8");
  const text = unit.repeat(Math.floor(bytes / size)) + "a".repeat(bytes % size);
  expect(Buffer.byteLength(text, "utf8")).toBe(bytes);
  return text;
}

const keptEnds = [
  { name: "a complete reply of 100,000 bytes", state: "complete", text: textOfBytes(100_000) },
  { name: "a stopped reply without text", state: "stopped", text: "" },
  { name: "a failed reply with text", state: "failed", text: "Hel", code: "session-lost" },
  { name: "a text with a NUL character", state: "complete", text: "before\u0000after" },
  {
    name: "a text cut in the middle of an emoji",
    state: "stopped",
    text: "cut 🎉".slice(0, -1),
    stored: "cut ",
  },
] as const;

it.for(keptEnds)("B9: stores the end exactly: $name", { timeout }, (kept) =>
  withReplyBench(async (bench) => {
    const start = await started(bench, 1);
    const code = "code" in kept ? kept.code : null;
    expect(await bench.end(endOf(start, kept.state, kept.text, code))).toEqual({
      status: "ended",
      state: kept.state,
    });
    expect(await attemptsOf(bench)).toEqual([
      expect.objectContaining({
        attemptId: start.attemptId,
        state: kept.state,
        failureCode: code,
        text: "stored" in kept ? kept.stored : kept.text,
        endRecord,
        endedAt,
      }),
    ]);
  }),
);

const refusedEnds = [
  { name: "complete without text", state: "complete", text: "", reason: "empty-text" },
  { name: "complete with half an emoji", state: "complete", text: "\ud83c", reason: "empty-text" },
  { name: "failed without a code", state: "failed", text: "", reason: "missing-failure-code" },
  {
    name: "failed with a blank code",
    state: "failed",
    text: "",
    code: " ",
    reason: "missing-failure-code",
  },
  {
    name: "stopped with a code",
    state: "stopped",
    text: "Hel",
    code: "session-lost",
    reason: "unexpected-failure-code",
  },
  {
    name: "a text one byte over 4 MiB",
    state: "complete",
    text: `${"é".repeat(maximumBytes / 2)}a`,
    reason: "text-too-large",
  },
] as const;

it("B10: refuses an end that does not make sense and stores nothing", { timeout }, () =>
  withReplyBench(async (bench) => {
    const start = await started(bench, 1);
    const before = attemptRows(bench.root);
    for (const refused of refusedEnds) {
      const code = "code" in refused ? refused.code : null;
      expect
        .soft(await bench.end(endOf(start, refused.state, refused.text, code)), refused.name)
        .toEqual({ status: "refused", reason: refused.reason });
    }
    expect(attemptRows(bench.root)).toEqual(before);
    expect(before).toMatchObject([{ state: "started" }]);

    const largest = "é".repeat(maximumBytes / 2);
    expect(await bench.end(endOf(start, "complete", largest))).toEqual({
      status: "ended",
      state: "complete",
    });
    const [stored] = await attemptsOf(bench);
    expect(stored?.text === largest).toBe(true);
  }),
);

const refusedRows = [
  { name: "failed without a code", row: { ...rawEnd, state: "failed" }, rule: "failure_shape" },
  {
    name: "stopped with a code",
    row: { ...rawEnd, state: "stopped", failure_code: "session-lost" },
    rule: "failure_shape",
  },
  { name: "complete without text", row: { ...rawEnd, state: "complete" }, rule: "complete_text" },
  { name: "started with an end time", row: { ended_at: endedAt }, rule: "end_shape" },
  { name: "stopped without an end time", row: { state: "stopped" }, rule: "end_shape" },
  {
    name: "a text over 4 MiB",
    row: { ...rawEnd, state: "stopped", body: `${"é".repeat(maximumBytes / 2)}a` },
    rule: "body_size",
  },
  { name: "a state outside the set", row: { ...rawEnd, state: "lost" }, rule: "state" },
  { name: "attempt number 0", row: { attempt_number: 0 }, rule: "number_positive_safe" },
  { name: "a blank model", row: { model_requested: " " }, rule: "model_nonempty" },
  { name: "an attempt id that is no UUID", row: { attempt_id: "one" }, rule: "id_uuid" },
  { name: "a blank start record", row: { start_record: "" }, rule: "start_record_nonempty" },
  {
    name: "a blank end record",
    row: { ...rawEnd, state: "stopped", end_record: "" },
    rule: "end_record_nonempty",
  },
] as const;

it("B10: the database itself refuses an end that does not make sense", { timeout }, () =>
  withReplyBench(async (bench) => {
    for (const { name, row, rule } of refusedRows)
      expect
        .soft(() => insertRawAttempt(bench, row), name)
        .toThrow(`CHECK constraint failed: conversation_reply_attempts_${rule}`);
    expect(attemptRows(bench.root)).toEqual([]);
  }),
);

it("B11: a second end changes nothing and names the stored one", { timeout }, () =>
  withReplyBench(async (bench) => {
    const start = await started(bench, 1);
    await bench.end(endOf(start, "stopped", "Hel"));
    expect(await bench.end(endOf(start, "complete", "Hello"))).toEqual({
      status: "already-ended",
      state: "stopped",
    });
    expect(await attemptsOf(bench)).toMatchObject([{ state: "stopped", text: "Hel" }]);
    expect(await bench.end(endOf(bench.startOf(1), "stopped", ""))).toEqual({
      status: "unknown-attempt",
    });
  }),
);

it("B12: a branch has one unfinished reply, and a new try once it ended", { timeout }, () =>
  withReplyBench(async (bench) => {
    const first = await started(bench, 1);
    const unfinished = { status: "unfinished-reply" };
    expect(await bench.start(bench.startOf(1))).toEqual(unfinished);
    expect(await bench.start(bench.startOf(2))).toEqual(unfinished);
    expect(() => insertRawAttempt(bench, { answered_message_id: bench.messageId(2) })).toThrow(
      "UNIQUE constraint failed: conversation_reply_attempts.branch_id",
    );

    await bench.end(endOf(first, "failed", "", "interrupted"));
    const [ended] = await attemptsOf(bench);
    const second = bench.startOf(1);
    expect(await bench.start(second)).toEqual({ status: "started", attemptNumber: 2 });
    expect((await attemptsOf(bench))[0]).toEqual(ended);
    await bench.end(endOf(second, "stopped", ""));
    expect(await bench.start(bench.startOf(2))).toEqual({ status: "started", attemptNumber: 1 });
    expect(
      (await attemptsOf(bench)).map(({ answeredMessageId, attemptNumber }) => [
        answeredMessageId,
        attemptNumber,
      ]),
    ).toEqual([
      [bench.messageId(1), 1],
      [bench.messageId(1), 2],
      [bench.messageId(2), 1],
    ]);
  }),
);

/** Stores one message on a second branch of the conversation, forked from message 1. */
function messageOnAnotherBranch(bench: ReplyBench) {
  const [branchId, messageId] = [randomUUID(), randomUUID()];
  const { conversationId, branchId: rootBranch } = bench.branch;
  rawSql(
    bench.root,
    "INSERT INTO conversation_branches VALUES (?, ?, ?, ?, ?)",
    branchId,
    conversationId,
    rootBranch,
    bench.messageId(1),
    startedAt,
  );
  rawSql(
    bench.root,
    "INSERT INTO conversation_messages VALUES (?, ?, ?, 1, 'user', 'elsewhere', ?, ?, ?)",
    messageId,
    conversationId,
    branchId,
    randomUUID(),
    "f".repeat(64),
    startedAt,
  );
  return { branchId, messageId: messageId as ReturnType<ReplyBench["messageId"]> };
}

it(
  "B12: an unfinished reply on another branch neither blocks this one nor shows in it",
  {
    timeout,
  },
  () =>
    withReplyBench(async (bench) => {
      const elsewhere = messageOnAnotherBranch(bench);
      insertRawAttempt(bench, {
        branch_id: elsewhere.branchId,
        answered_message_id: elsewhere.messageId,
      });
      const start = bench.startOf(1);
      expect(await bench.start(start)).toEqual({ status: "started", attemptNumber: 1 });
      expect((await attemptsOf(bench)).map((attempt) => attempt.attemptId)).toEqual([
        start.attemptId,
      ]);
      expect(attemptRows(bench.root)).toHaveLength(2);
    }),
);

it("B13: a reply answers only a stored message of its own branch", { timeout }, () =>
  withReplyBench(async (bench) => {
    const { messageId: elsewhere } = messageOnAnotherBranch(bench);
    const missing = randomUUID() as ReturnType<ReplyBench["messageId"]>;
    for (const answeredMessageId of [missing, elsewhere])
      expect(await bench.start(bench.startOf(1, { answeredMessageId }))).toEqual({
        status: "unknown-message",
      });
    expect(() => insertRawAttempt(bench, { answered_message_id: elsewhere })).toThrow(
      "FOREIGN KEY constraint failed",
    );
    expect(attemptRows(bench.root)).toEqual([]);
  }),
);

it("B14: storing a reply never changes the revision of the messages", { timeout }, () =>
  withReplyBench(async (bench) => {
    await bench.end(endOf(await started(bench, 3), "complete", "Done."));
    const four = newMessage(3, "four");
    const saved = await saveOutcome(bench.session, four);
    expect(saved).toMatchObject({ status: "saved", revision: 4, replayed: false });

    await bench.end(endOf(await started(bench, 1), "complete", "Again."));
    expect(await saveOutcome(bench.session, four)).toEqual({ ...saved, replayed: true });
  }),
);

const unreadable = [
  { name: "a start record of an unknown version", column: "start_record", value: '{"version":99}' },
  { name: "an end record of an unknown version", column: "end_record", value: '{"version":99}' },
  { name: "a start record that is not JSON", column: "start_record", value: "not json" },
] as const;

it.for(unreadable)("B15: reports broken storage for $name", { timeout }, ({ column, value }) =>
  withReplyBench(async (bench) => {
    const attempts = [];
    for (const number of [1, 2, 3]) {
      const start = await started(bench, number);
      await bench.end(endOf(start, "complete", `reply ${number}`));
      attempts.push(start);
    }
    expect(await attemptsOf(bench)).toHaveLength(3);
    rawSql(
      bench.root,
      `UPDATE conversation_reply_attempts SET ${column} = ? WHERE attempt_id = ?`,
      value,
      attempts[1]?.attemptId ?? "",
    );
    expect(await bench.read()).toMatchObject(failedWith("ConversationStorageBroken"));
  }),
);

it("B16: a writer that lost its place stores no start and no end", { timeout }, () =>
  withReplyBench(async (bench) => {
    const start = await started(bench, 1);
    const before = attemptRows(bench.root);
    const restore = moveWriterFence(bench.root);
    try {
      expect(await bench.start(bench.startOf(2))).toEqual({ status: "stale-writer" });
      expect(await bench.end(endOf(start, "stopped", "Hel"))).toEqual({ status: "stale-writer" });
      expect(attemptRows(bench.root)).toEqual(before);
    } finally {
      restore();
    }
  }),
);

it("B16: a writer closed by a Project switch answers unavailable", { timeout }, () =>
  withReplyBench(async (bench) => {
    const start = await started(bench, 1);
    const before = attemptRows(bench.root);
    const closed = bench.session.control.currentWriter();
    expect(await bench.session.control.switchToSelf()).toMatchObject({
      status: "target-result",
      sourceReleased: true,
    });
    const unavailable = { status: "writer-unavailable" };
    expect(await bench.start(bench.startOf(2), closed)).toEqual(unavailable);
    expect(await bench.end(endOf(start, "stopped", "Hel"), closed)).toEqual(unavailable);
    expect(attemptRows(bench.root)).toEqual(before);
  }),
);

/** Makes the next write's confirmation fail at `stage`: after the commit, or instead of it. */
function loseConfirmation(stage: "commit" | "close"): void {
  writerClientFaults.push({
    match: new RegExp(`^${stage}$`),
    error: new Error(`Injected ${stage} failure.`),
  });
}

function failTheCheck(): void {
  readOnlyClientOpenHooks.push(() => {
    throw new Error("Injected read-only open failure.");
  });
}

it("B17: answers a stored start whose confirmation was lost as started", { timeout }, () =>
  withReplyBench(async (bench) => {
    loseConfirmation("close");
    expect(await bench.start(bench.startOf(1))).toEqual({ status: "started", attemptNumber: 1 });
    expect(attemptRows(bench.root)).toHaveLength(1);
  }),
);

it(
  "B17: answers a lost start as not stored, and as uncertain when it cannot check",
  {
    timeout,
  },
  () =>
    withReplyBench(async (bench) => {
      loseConfirmation("commit");
      expect(await bench.start(bench.startOf(1))).toEqual({ status: "not-stored" });
      loseConfirmation("commit");
      failTheCheck();
      expect(await bench.start(bench.startOf(1))).toMatchObject({ status: "uncertain" });
      expect(attemptRows(bench.root)).toEqual([]);
    }),
);

it("B17: answers a stored end whose confirmation was lost as ended", { timeout }, () =>
  withReplyBench(async (bench) => {
    const start = await started(bench, 1);
    loseConfirmation("close");
    expect(await bench.end(endOf(start, "failed", "Hel", "session-lost"))).toEqual({
      status: "ended",
      state: "failed",
    });
    expect(attemptRows(bench.root)).toMatchObject([{ state: "failed", body: "Hel" }]);
  }),
);

it.for(["start", "end"] as const)(
  "B17: a lost confirmation of a second %s names the end that is stored",
  { timeout },
  (second) =>
    withReplyBench(async (bench) => {
      const start = await started(bench, 1);
      await bench.end(endOf(start, "stopped", "Hel"));
      const before = attemptRows(bench.root);
      loseConfirmation("close");
      expect(
        second === "start"
          ? await bench.start(start)
          : await bench.end(endOf(start, "complete", "Hello")),
      ).toEqual({ status: "already-ended", state: "stopped" });
      expect(attemptRows(bench.root)).toEqual(before);
    }),
);

it(
  "PT-B2: a lost confirmation of an end names an attempt that does not exist as unknown",
  { timeout },
  () =>
    withReplyBench(async (bench) => {
      loseConfirmation("close");
      expect(await bench.end(endOf(bench.startOf(1), "stopped", "Hel"))).toEqual({
        status: "unknown-attempt",
      });
      expect(attemptRows(bench.root)).toEqual([]);
    }),
);

it(
  "B17: answers a lost end as not stored, and as uncertain when it cannot check",
  {
    timeout,
  },
  () =>
    withReplyBench(async (bench) => {
      const start = await started(bench, 1);
      loseConfirmation("commit");
      expect(await bench.end(endOf(start, "stopped", "Hel"))).toEqual({ status: "not-stored" });
      loseConfirmation("commit");
      failTheCheck();
      expect(await bench.end(endOf(start, "stopped", "Hel"))).toMatchObject({
        status: "uncertain",
      });
      expect(attemptRows(bench.root)).toMatchObject([{ state: "started" }]);
    }),
);

it(
  "B18: a repeated start makes no second attempt and shows that the first ended",
  {
    timeout,
  },
  () =>
    withReplyBench(async (bench) => {
      const start = await started(bench, 1);
      expect(await bench.start(start)).toEqual({ status: "started", attemptNumber: 1 });
      expect(attemptRows(bench.root)).toHaveLength(1);

      const reused = [
        { ...start, conversationId: randomUUID() as typeof start.conversationId },
        { ...start, branchId: randomUUID() as typeof start.branchId },
        { ...start, answeredMessageId: bench.messageId(2) },
        { ...start, modelRequested: "claude-opus-5-5" },
        { ...start, startRecord: { ...start.startRecord, olderOmitted: true } },
      ];
      const before = attemptRows(bench.root);
      for (const again of reused)
        expect(await bench.start(again)).toEqual({ status: "attempt-id-reused" });
      expect(attemptRows(bench.root)).toEqual(before);

      await bench.end(endOf(start, "failed", "", "interrupted"));
      const ended = attemptRows(bench.root);
      expect(await bench.start(start)).toEqual({ status: "already-ended", state: "failed" });
      for (const again of reused)
        expect(await bench.start(again)).toEqual({ status: "attempt-id-reused" });
      expect(attemptRows(bench.root)).toEqual(ended);
      expect(before).toHaveLength(1);
    }),
);
