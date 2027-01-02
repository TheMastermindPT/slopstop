import { randomUUID } from "node:crypto";
import { projectConversationDiagnostics as rows } from "@slopstop/protocol";
import { afterEach, expect, it } from "vitest";
import {
  ConversationStorageBroken,
  ConversationStorageBusy,
} from "../../src/conversation/conversation-errors.js";
import { fakeEmail, piece, resultLine } from "./claude-session-lines.js";
import { attemptRows } from "./reply-attempt-fixture.js";
import {
  clearFaults,
  failWrites,
  loseStartConfirmation,
  loseWriter,
  running,
  saved,
  startWrites,
  timeout,
} from "./reply-runtime-cases.js";
import {
  eventually,
  inNextRuntime,
  inReplyRuntime,
  projectA,
  projectB,
  type ReplyRuntime,
  soon,
} from "./reply-runtime-fixture.js";

afterEach(clearFaults);

it("B2: the text arrives before the end and is the same after a restart", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    const { target, message, attempt, session } = await running(runtime);
    const more = runtime.text(target, attempt, 3);
    // The list's answer gives the read the time to be really waiting when its text comes.
    await runtime.projects();
    session.say(piece("lo"));
    expect(await soon(more)).toMatchObject({ position: 3, text: "lo", end: null });
    session.say(resultLine());
    expect(await runtime.text(target, attempt, 5)).toEqual({
      status: "text",
      request: { ...target, kind: "text", attemptId: attempt, position: 5 },
      attemptId: attempt,
      position: 5,
      text: "",
      end: { state: "complete", ...saved },
    });
    expect(session.systemPrompt).toContain('named "shop"');
    await runtime.stop();
    await inNextRuntime(root, async (next) => {
      const again = await next.open(projectA);
      expect(await next.list(again)).toMatchObject({
        replies: [
          {
            attemptId: attempt,
            conversationMessageId: message,
            text: "Hello",
            whole: true,
            state: { state: "complete" },
          },
        ],
      });
    });
  }),
);

it("B3: other requests are answered while a reply of 1 MiB arrives", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target, attempt, session } = await running(runtime);
    const parts = Array.from(
      { length: 20_000 },
      (_, index) => `é${index % 10}😀 uma resposta longa, pouco a pouco, com acentos. `,
    );
    const reading = runtime.ending(target, attempt);
    for (const part of parts.slice(0, 10_000)) session.say(piece(part));
    // The reply is in its middle: nothing but these two answers lets the test go on.
    expect(await soon(Promise.all([runtime.read(target), runtime.replies(target)]))).toMatchObject([
      { payload: { status: "read" } },
      [{ state: "running" }],
    ]);
    for (const part of parts.slice(10_000)) session.say(piece(part));
    session.say(resultLine());
    const whole = await reading;
    expect(whole).toMatchObject({ end: { state: "complete" } });
    const text = `Hel${parts.join("")}`;
    expect(Buffer.byteLength(text)).toBeGreaterThan(1024 * 1024);
    expect(Reflect.get(whole, "text") === text).toBe(true);
  }),
);

it("B3: the Project list is answered while a reply runs", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target, attempt, session } = await running(runtime);
    // The window waits for more text; only the list's answer lets the test go on.
    const more = runtime.text(target, attempt, 3);
    expect(await soon(runtime.projects())).toMatchObject({
      status: "listed",
      projects: [
        { projectId: projectA, storage: { status: "healthy" } },
        { projectId: projectB, storage: { status: "healthy" } },
      ],
    });
    session.say(piece("lo"), resultLine());
    expect(await more).toMatchObject({ position: 3, text: "lo" });
    expect(await runtime.ending(target, attempt)).toMatchObject({
      text: "Hello",
      end: { state: "complete" },
    });
  }),
);

it("B6: the same start twice, at once and later, starts Claude once", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    const target = await runtime.open(projectA);
    const message = await runtime.say(target, "Hello");
    const attempt = randomUUID();
    const answers = await Promise.all([
      runtime.start(target, message, attempt),
      runtime.start(target, message, attempt),
    ]);
    expect(answers.map(({ status }) => status)).toEqual(["started", "started"]);
    const session = await runtime.claude.session(0);
    session.begin("Hello");
    session.say(resultLine());
    await runtime.ending(target, attempt);
    expect(await runtime.start(target, message, attempt)).toMatchObject({ status: "started" });
    expect(runtime.claude.sessions).toHaveLength(1);
    expect(attemptRows(root)).toHaveLength(1);
  }),
);

it("B6: an attempt belongs to one message, while it runs and after a restart", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    const { target, message, attempt, session } = await running(runtime);
    const reused = { status: "refused", reason: "attempt-reused" };
    expect(await runtime.start(target, randomUUID(), attempt)).toMatchObject(reused);
    session.say(resultLine());
    await runtime.ending(target, attempt);
    await runtime.stop();
    await inNextRuntime(root, async (next) => {
      const again = await next.open(projectA);
      // The same start once more: it ended already, so nobody is asked.
      expect(await next.start(again, message, attempt)).toMatchObject({ status: "started" });
      const second = await next.say(again, "And now?", 1);
      expect(await next.start(again, second, attempt)).toMatchObject(reused);
      expect(next.claude.sessions).toEqual([]);
      expect(await next.replies(again)).toEqual([{ text: "Hel", state: "complete", ...saved }]);
    });
  }),
);

it("B6: a writer that is closed starts nothing, and the answer says so", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    const target = await runtime.open(projectA);
    const message = await runtime.say(target, "Hello");
    loseWriter();
    expect(await runtime.start(target, message, randomUUID())).not.toMatchObject({
      status: "started",
    });
    expect(await runtime.start(target, message, randomUUID())).toMatchObject({
      status: "writer-unavailable",
      diagnostic: rows.writerUnavailable,
    });
    expect([runtime.claude.sessions, attemptRows(root)]).toEqual([[], []]);
  }),
);

it(
  "B23: replies that cannot be read are never an empty list or an unknown reply",
  { timeout },
  () =>
    inReplyRuntime(async (runtime) => {
      const target = await runtime.open(projectA);
      const unread = { status: "unavailable", diagnostic: rows.storageUnavailable };
      failWrites(/conversation_reply_attempts/, 2);
      expect(await runtime.list(target)).toMatchObject(unread);
      expect(await runtime.text(target, randomUUID())).toMatchObject(unread);
      expect(await runtime.list(target)).toMatchObject({ status: "replies", replies: [] });
      expect(await runtime.text(target, randomUUID())).toMatchObject({ status: "unknown-reply" });
    }),
);

it("B18: requests of a Project that was left are refused with the reason", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target, message, attempt } = await running(runtime);
    await runtime.switchProject(target, projectB);
    const left = { status: "project-mismatch", diagnostic: rows.projectMismatch };
    expect(await runtime.list(target)).toMatchObject(left);
    expect(await runtime.saveReply(target, attempt)).toMatchObject(left);
    expect(await runtime.start(target, message, randomUUID())).toMatchObject(left);
    // A stop is never refused, not even for a reply that nobody knows.
    expect(await runtime.stopReply(target, randomUUID())).toMatchObject({ status: "accepted" });
  }),
);

it.for([
  { name: "the database refuses it", fail: () => failWrites(startWrites, 1) },
  { name: "a check does not find it", fail: () => loseStartConfirmation("commit", false) },
])("B6: a start that is not stored, as $name, starts nothing", { timeout }, ({ fail }) =>
  inReplyRuntime(async (runtime, root) => {
    const target = await runtime.open(projectA);
    const message = await runtime.say(target, "Hello");
    fail();
    expect(await runtime.start(target, message, randomUUID())).toMatchObject({
      status: "unavailable",
      diagnostic: rows.storageUnavailable,
    });
    expect([runtime.claude.sessions, attemptRows(root)]).toEqual([[], []]);
  }),
);

it.for([
  { name: "busy", failure: new ConversationStorageBusy({ cause: "x" }), status: "unavailable" },
  { name: "broken", failure: new ConversationStorageBroken({ cause: "x" }), status: "broken" },
])("B6: a Project name that is $name starts nothing", { timeout }, ({ failure, status }) =>
  inReplyRuntime(async (runtime, root) => {
    const target = await runtime.open(projectA);
    const message = await runtime.say(target, "Hello");
    runtime.claude.nameFailures.push(failure);
    expect(await runtime.start(target, message, randomUUID())).toMatchObject({ status });
    expect([runtime.claude.sessions, attemptRows(root)]).toEqual([[], []]);
  }),
);

it.for([
  { name: "was stored", stage: "committed", stored: 1 },
  { name: "was not stored", stage: "commit", stored: 0 },
] as const)(
  "B6: an uncertain start that $name is tried again as the same attempt",
  { timeout },
  ({ stage, stored }) =>
    inReplyRuntime(async (runtime, root) => {
      const target = await runtime.open(projectA);
      const message = await runtime.say(target, "Hello");
      const attempt = randomUUID();
      loseStartConfirmation(stage);
      expect(await runtime.start(target, message, attempt)).toMatchObject({ status: "uncertain" });
      expect([runtime.claude.sessions.length, attemptRows(root).length]).toEqual([0, stored]);
      // Nothing runs for it, so nobody may be told that it runs or wait for its text.
      expect(await runtime.replies(target)).toEqual(
        stored === 1 ? [{ text: "", state: "unfinished" }] : [],
      );
      expect(await soon(runtime.text(target, attempt))).toMatchObject({ status: "unknown-reply" });
      expect(await runtime.start(target, message, attempt)).toMatchObject({ status: "started" });
      const session = await runtime.claude.session(0);
      session.begin("Hello");
      session.say(resultLine());
      expect(await runtime.ending(target, attempt)).toMatchObject({ text: "Hello" });
      expect(runtime.claude.sessions).toHaveLength(1);
      expect(attemptRows(root)).toMatchObject([{ state: "complete", body: "Hello" }]);
    }),
);

it("B20: an uncertain start that did happen does not stop a new message", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const target = await runtime.open(projectA);
    const first = await runtime.say(target, "Hello");
    loseStartConfirmation("committed");
    expect(await runtime.start(target, first, randomUUID())).toMatchObject({
      status: "uncertain",
    });
    const second = await runtime.say(target, "Hello again", 1);
    expect(await runtime.start(target, second, randomUUID())).toMatchObject({ status: "started" });
    expect(await runtime.replies(target)).toMatchObject([
      { state: "failed", code: "interrupted" },
      { state: "running" },
    ]);
  }),
);

it("B7: only the last message, one reply at a time", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    const target = await runtime.open(projectA);
    await runtime.say(target, "one");
    const second = await runtime.say(target, "two", 1);
    const third = await runtime.say(target, "three", 2);
    expect(await runtime.start(target, second, randomUUID())).toMatchObject({
      status: "refused",
      reason: "not-last-message",
    });
    expect(await runtime.start(target, randomUUID(), randomUUID())).toMatchObject({
      status: "refused",
      reason: "unknown-message",
    });
    expect(attemptRows(root)).toEqual([]);
    await runtime.start(target, third, randomUUID());
    expect(await runtime.start(target, third, randomUUID())).toMatchObject({
      status: "refused",
      reason: "reply-running",
    });
  }),
);

/** A second harness beside the Writer is shown only on Windows, as for the conversation itself. */
const onWindows = it.runIf(process.platform === "win32");

onWindows("B7, B20: read-only, no reply starts and an unfinished one is left", { timeout }, () =>
  inReplyRuntime(async (writer, root) => {
    const { message, attempt } = await running(writer);
    await inNextRuntime(root, async (reader) => {
      const answer = await reader.activate(projectA);
      expect(answer.payload).toMatchObject({ status: "active", access: "read-only" });
      const target = {
        projectId: projectA,
        activationId: String(Reflect.get(Object(answer.payload), "activationId")),
      };
      expect(await reader.start(target, message, randomUUID())).toMatchObject({
        status: "read-only",
      });
      expect(await reader.replies(target)).toEqual([{ text: "", state: "unfinished" }]);
      expect(await reader.saveReply(target, attempt)).toMatchObject({ status: "read-only" });
      expect(await reader.text(target, attempt)).toMatchObject({ status: "unknown-reply" });
    });
    expect(attemptRows(root)).toMatchObject([{ state: "started" }]);
  }),
);

it("B8: a failed reply can be tried again, and both stay", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target, message, attempt, session } = await running(runtime);
    session.close();
    expect(await runtime.ending(target, attempt)).toEqual({
      text: "Hel",
      end: { state: "failed", code: "session-lost", ...saved },
    });
    const again = randomUUID();
    expect(await runtime.start(target, message, again)).toMatchObject({ status: "started" });
    const second = await runtime.claude.session(1);
    // Its own earlier try is not sent with the message.
    expect(second.asked()).toEqual({ earlier: [], message: "Hello" });
    second.begin("Hello");
    second.say(resultLine());
    await runtime.ending(target, again);
    expect(await runtime.replies(target)).toEqual([
      { text: "Hel", state: "failed", code: "session-lost", ...saved },
      { text: "Hello", state: "complete", ...saved },
    ]);
  }),
);

/** A finished reply to "Hello", which says "Hel" and then `text`, and the message after it. */
async function answered(runtime: ReplyRuntime, text: string) {
  const { target, attempt, session } = await running(runtime);
  session.say(piece(text), resultLine());
  await runtime.ending(target, attempt);
  const message = await runtime.say(target, "And now?", 1);
  return { target, message, attempt };
}

it("B10: Claude gets the earlier message and its reply, in order", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target, message } = await answered(runtime, "p");
    const attempt = randomUUID();
    expect(await runtime.start(target, message, attempt)).toMatchObject({ olderOmitted: false });
    expect((await runtime.claude.session(1)).asked()).toEqual({
      earlier: [
        { author: "person", text: "Hello" },
        { author: "claude", text: "Help" },
      ],
      message: "And now?",
    });
  }),
);

it("B9: what is left out is said at once, and after a restart", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    const { target, message } = await answered(runtime, "x".repeat(128 * 1024));
    expect(await runtime.start(target, message, randomUUID())).toMatchObject({
      status: "started",
      olderOmitted: true,
    });
    expect((await runtime.claude.session(1)).asked()).toEqual({ earlier: [], message: "And now?" });
    await runtime.stop();
    await inNextRuntime(root, async (next) => {
      const { replies } = await next.list(await next.open(projectA));
      expect(replies).toMatchObject([{ olderOmitted: false }, { olderOmitted: true }]);
    });
  }),
);

it("B22: a long stored reply is read in parts, and ends with the last one", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    // The first answer's limit of 256 KiB falls inside an emoji.
    const long = `l${"😀".repeat(100_000)}o`;
    const { attempt } = await answered(runtime, long);
    await runtime.stop();
    await inNextRuntime(root, async (next) => {
      const target = await next.open(projectA);
      const first = await next.text(target, attempt);
      expect(first).toMatchObject({ status: "text", position: 0, end: null });
      // No half character: writing it as bytes and reading it back changes nothing.
      const text = String(first["text"]);
      expect(Buffer.from(text, "utf8").toString("utf8") === text).toBe(true);
      const whole = await next.ending(target, attempt);
      expect(whole).toMatchObject({ end: { state: "complete", ...saved } });
      expect(Reflect.get(whole, "text") === `Hel${long}`).toBe(true);
    });
  }),
);

it("B13: a program that is not there is a failed reply, with its code", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    runtime.claude.unavailable = "cli-not-found";
    const target = await runtime.open(projectA);
    const message = await runtime.say(target, "Hello");
    const attempt = randomUUID();
    await runtime.start(target, message, attempt);
    expect(await runtime.ending(target, attempt)).toEqual({
      text: "",
      end: { state: "failed", code: "cli-not-found", ...saved },
    });
  }),
);

it("B14: a second stop, and one after the end, change nothing", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target, attempt, session } = await running(runtime);
    await Promise.all([runtime.stopReply(target, attempt), runtime.stopReply(target, attempt)]);
    expect(await runtime.ending(target, attempt)).toEqual({
      text: "Hel",
      end: { state: "stopped", ...saved },
    });
    expect(await runtime.stopReply(target, attempt)).toMatchObject({ status: "accepted" });
    expect(session.sent.filter((line) => line.includes("interrupt"))).toHaveLength(1);
    expect(await runtime.replies(target)).toEqual([{ text: "Hel", state: "stopped", ...saved }]);
    await eventually(() => session.ended);
  }),
);

it("B26: no log line and no record holds what was said or the account", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    const { target, attempt, session } = await running(runtime);
    session.say({ ...piece(" secret"), account: fakeEmail });
    session.close();
    await runtime.ending(target, attempt);
    const logged = JSON.stringify(runtime.claude.logged);
    expect(logged).toContain("session-lost");
    // As the path stands in JSON, where each backslash is written twice.
    const folder = JSON.stringify(root).slice(1, -1);
    expect(JSON.stringify([{ path: `${root}\\x` }])).toContain(folder);
    for (const secret of [fakeEmail, "Hello", "secret", folder])
      expect(logged).not.toContain(secret);
    const [row] = attemptRows(root);
    expect(JSON.stringify([row?.["start_record"], row?.["end_record"]])).not.toContain(fakeEmail);
    expect(JSON.parse(String(row?.["end_record"]))).toMatchObject({
      injected: [
        { kind: "identity-line" },
        { kind: "billing-line" },
        { kind: "account-email" },
        { kind: "environment-block" },
      ],
    });
  }),
);
