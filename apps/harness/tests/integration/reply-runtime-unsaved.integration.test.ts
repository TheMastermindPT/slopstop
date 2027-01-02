import { randomUUID } from "node:crypto";
import { projectConversationDiagnostics as rows } from "@slopstop/protocol";
import { Effect, Exit, Scope } from "effect";
import { afterEach, expect, it } from "vitest";
import { piece, resultLine } from "./claude-session-lines.js";
import { exclusiveLock } from "./conversation-writer-fixture.js";
import { conversationWorkHolds, writerClientFaults } from "./project-storage-upgrade-fixture.js";
import { attemptRows, endRecord, rawSql } from "./reply-attempt-fixture.js";
import {
  clearFaults,
  endWrites,
  failWrites,
  loseConfirmation,
  loseWriter,
  running,
  saved,
  timeout,
} from "./reply-runtime-cases.js";
import {
  inNextRuntime,
  inReplyRuntime,
  projectA,
  projectB,
  type ReplyRuntime,
} from "./reply-runtime-fixture.js";

afterEach(clearFaults);

const busy = { code: "PROJECT_STORAGE_UNAVAILABLE", retryable: true };

/** Ends every reply without a word and stores nothing, as when the process is killed. */
async function killReplies(runtime: ReplyRuntime) {
  await Effect.runPromise(Scope.close(runtime.scope, Exit.void));
}

it("B17: an end that is not stored after 3 tries stays, and can be saved again", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    const { target, message, attempt, session } = await running(runtime);
    failWrites(endWrites, 4);
    session.say(piece("lo"), resultLine());
    expect(await runtime.ending(target, attempt)).toEqual({
      text: "Hello",
      end: { state: "complete", unsaved: busy },
    });
    expect(writerClientFaults).toHaveLength(1);
    expect(await runtime.replies(target)).toEqual([{ text: "", state: "complete", unsaved: busy }]);
    expect(await runtime.start(target, message, randomUUID())).toMatchObject({
      status: "refused",
      reason: "reply-not-saved",
    });
    expect(await runtime.saveReply(target, attempt)).toMatchObject({
      status: "not-saved",
      unsaved: busy,
    });
    expect(attemptRows(root)).toMatchObject([{ state: "started" }]);
    expect(await runtime.saveReply(target, attempt)).toMatchObject({ status: "saved" });
    expect(await runtime.replies(target)).toEqual([{ text: "Hello", state: "complete", ...saved }]);
    expect(attemptRows(root)).toMatchObject([{ state: "complete", body: "Hello" }]);
    // Asked once more, it is still saved.
    expect(await runtime.saveReply(target, attempt)).toMatchObject({ status: "saved" });
  }),
);

it("B17: an end that is stored but never confirmed is not called saved", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    const { target, attempt, session } = await running(runtime);
    // The first try commits without an answer, and the two after it cannot look.
    const cannotLook = async () => failWrites(/conversation_reply_attempts/, 1);
    conversationWorkHolds.push(
      async () => loseConfirmation("committed", true),
      cannotLook,
      cannotLook,
    );
    session.say(resultLine());
    expect(await runtime.ending(target, attempt)).toMatchObject({ end: { unsaved: busy } });
    expect(attemptRows(root)).toMatchObject([{ state: "complete", body: "Hel" }]);
    // A start would be refused for it, so the list must show why, with its way out.
    expect(await runtime.replies(target)).toMatchObject([{ state: "complete", unsaved: busy }]);
    expect(await runtime.saveReply(target, attempt)).toMatchObject({ status: "saved" });
    expect(await runtime.replies(target)).toEqual([{ text: "Hel", state: "complete", ...saved }]);
  }),
);

it("B17: an end kept during a switch is stored when its Project opens again", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target } = await running(runtime);
    failWrites(endWrites, 3);
    const { target: other } = await runtime.switchProject(target, projectB);
    // Only one try while the Project is being left.
    expect(writerClientFaults).toHaveLength(2);
    clearFaults();
    const { target: back } = await runtime.switchProject(other, projectA);
    expect(await runtime.replies(back)).toEqual([{ text: "Hel", state: "stopped", ...saved }]);
  }),
);

it("B17: an end kept for one Project is left alone by another one", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target, attempt } = await running(runtime);
    failWrites(endWrites, 1);
    const { target: other } = await runtime.switchProject(target, projectB);
    const kept = { text: "Hel", end: { state: "stopped", unsaved: busy } };
    expect(await runtime.ending(target, attempt)).toEqual(kept);
    expect(await runtime.saveReply(other, attempt)).toMatchObject({ status: "unknown-reply" });
    expect(await runtime.saveReply(other, randomUUID())).toMatchObject({ status: "unknown-reply" });
    // The other Project can get its replies, and its start does not touch the kept end either.
    const message = await runtime.say(other, "Hello");
    expect(await runtime.start(other, message, randomUUID())).toMatchObject({ status: "started" });
    expect(await runtime.ending(target, attempt)).toEqual(kept);
  }),
);

it("B17: still locked at the switch, the next opening stores the end", { timeout: 60_000 }, () =>
  inReplyRuntime(async (runtime, root) => {
    const { target, attempt } = await running(runtime);
    const lock = exclusiveLock(root);
    try {
      const { answer } = await runtime.switchProject(target, projectB);
      expect(answer).toMatchObject({ status: "release-failed" });
      expect(await runtime.ending(target, attempt)).toEqual({
        text: "Hel",
        end: { state: "stopped", unsaved: busy },
      });
    } finally {
      lock.release();
    }
    const { target: other } = await runtime.switchProject(target, projectB);
    const { target: back } = await runtime.switchProject(other, projectA);
    expect(await runtime.replies(back)).toEqual([{ text: "Hel", state: "stopped", ...saved }]);
  }),
);

it.for([
  { name: "a check finds it", unseen: false, tries: "first" },
  { name: "a later try finds it", unseen: true, tries: "second" },
])("B17: an uncertain end counts as saved when $name", { timeout }, ({ unseen }) =>
  inReplyRuntime(async (runtime, root) => {
    const { target, attempt, session } = await running(runtime);
    loseConfirmation("committed", unseen);
    session.say(resultLine());
    expect(await runtime.ending(target, attempt)).toEqual({
      text: "Hel",
      end: { state: "complete", ...saved },
    });
    expect(attemptRows(root)).toMatchObject([{ state: "complete", body: "Hel" }]);
  }),
);

it("B17: when another end is stored, the window is sent to that one", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    const { target, attempt, session } = await running(runtime);
    failWrites(endWrites, 3);
    session.say(resultLine());
    await runtime.ending(target, attempt);
    rawSql(
      root,
      `UPDATE conversation_reply_attempts SET state = 'stopped', body = 'other',
        end_record = ?, ended_at = started_at WHERE attempt_id = ?`,
      JSON.stringify(endRecord),
      attempt,
    );
    expect(await runtime.saveReply(target, attempt)).toMatchObject({ status: "replaced" });
    expect(await runtime.replies(target)).toEqual([{ text: "other", state: "stopped", ...saved }]);
    expect(await runtime.text(target, attempt)).toMatchObject({ end: { state: "replaced" } });
    expect(await runtime.saveReply(target, attempt)).toMatchObject({ status: "replaced" });
  }),
);

it("B17: an end that the storage cannot take is called broken, and can be saved", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target, attempt, session } = await running(runtime);
    for (let tries = 0; tries < 3; tries += 1)
      writerClientFaults.push({ match: endWrites, error: new Error("Injected.") });
    session.say(resultLine());
    expect(await runtime.ending(target, attempt)).toEqual({
      text: "Hel",
      end: { state: "complete", unsaved: { code: rows.storageBroken.code, retryable: true } },
    });
    expect(await runtime.saveReply(target, attempt)).toMatchObject({ status: "saved" });
  }),
);

it("B17: a writer that is closed cannot save the end in this opening", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target, attempt, session } = await running(runtime);
    loseWriter();
    session.say(resultLine());
    expect(await runtime.ending(target, attempt)).toMatchObject({
      text: "Hel",
      end: { state: "complete", unsaved: { code: "WRITER_UNAVAILABLE", retryable: false } },
    });
  }),
);

it("B20: a harness that is gone leaves a reply that the next opening closes", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    const { target, message } = await running(runtime);
    await killReplies(runtime);
    expect(await runtime.replies(target)).toEqual([{ text: "", state: "unfinished" }]);
    await runtime.stop();
    await inNextRuntime(root, async (next) => {
      const again = await next.open(projectA);
      expect(await next.replies(again)).toEqual([
        { text: "", state: "failed", code: "interrupted", ...saved },
      ]);
      expect(await next.start(again, message, randomUUID())).toMatchObject({ status: "started" });
    });
  }),
);

it("B20: what the opening could not close, the next start closes first", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    const { message } = await running(runtime);
    await killReplies(runtime);
    await runtime.stop();
    await inNextRuntime(root, async (next) => {
      failWrites(endWrites, 2);
      const target = await next.open(projectA);
      expect(await next.replies(target)).toEqual([{ text: "", state: "unfinished" }]);
      expect(await next.start(target, message, randomUUID())).toMatchObject({
        status: "unavailable",
        diagnostic: rows.storageUnavailable,
      });
      expect(await next.start(target, message, randomUUID())).toMatchObject({ status: "started" });
      expect(await next.replies(target)).toMatchObject([
        { state: "failed", code: "interrupted" },
        { state: "running" },
      ]);
    });
  }),
);
