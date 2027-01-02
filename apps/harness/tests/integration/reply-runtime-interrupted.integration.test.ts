import { randomUUID } from "node:crypto";
import { CanonicalProjectActivationResultSchema, decodeStrict } from "@slopstop/protocol";
import { afterEach, expect, it } from "vitest";
import { piece, resultLine } from "./claude-session-lines.js";
import { hold } from "./project-conversation-closure-fixture.js";
import type { ConversationTarget } from "./project-conversation-runtime-fixture.js";
import { conversationWorkHolds } from "./project-storage-upgrade-fixture.js";
import { attemptRows } from "./reply-attempt-fixture.js";
import { clearFaults, running, saved, timeout } from "./reply-runtime-cases.js";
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

/** The three ways a reply is made to stop. */
const interruptions = {
  stop: async (runtime: ReplyRuntime, target: ConversationTarget, attempt: string) => {
    await runtime.stopReply(target, attempt);
    expect(await soon(runtime.ending(target, attempt))).toMatchObject({ end: saved });
  },
  switch: async (runtime: ReplyRuntime, target: ConversationTarget) => {
    const { answer } = await runtime.switchProject(target, projectB);
    expect(answer).toMatchObject({ sourceReleased: true, target: { status: "active" } });
  },
  close: (runtime: ReplyRuntime) => runtime.stop(),
} as const;

/** Every point where the owner waits, and what is stored when it is interrupted there. */
const waits = [
  { wait: "the start is being stored", stored: { state: "stopped", body: "" } },
  { wait: "Claude has not reported", stored: { state: "stopped", body: "" } },
  { wait: "the text arrives", stored: { state: "stopped", body: "Hel" } },
  { wait: "the end is being stored", stored: { state: "complete", body: "Hel" } },
] as const;

/** Brings a new reply to the point `wait`; `open` lets the held write go on. */
async function replyAt(
  runtime: ReplyRuntime,
  target: ConversationTarget,
  wait: (typeof waits)[number]["wait"],
) {
  const message = await runtime.say(target, "Hello");
  const attempt = randomUUID();
  const gate = hold();
  if (wait === "the start is being stored") {
    conversationWorkHolds.push(gate.wait);
    void runtime.start(target, message, attempt);
    await gate.entered;
    return { attempt, open: gate.open };
  }
  await runtime.start(target, message, attempt);
  const session = await runtime.claude.session(0);
  if (wait === "Claude has not reported") return { attempt, open: gate.open };
  session.begin("Hel");
  await runtime.text(target, attempt);
  if (wait === "the end is being stored") {
    conversationWorkHolds.push(gate.wait);
    session.say(resultLine());
    await gate.entered;
  }
  return { attempt, open: gate.open };
}

it.for(
  waits.flatMap((point) =>
    (["stop", "switch", "close"] as const).map((how) => ({ ...point, how })),
  ),
)("B14, B18, B19: $how while $wait", { timeout }, ({ wait, stored, how }) =>
  inReplyRuntime(async (runtime, root) => {
    const target = await runtime.open(projectA);
    const { attempt, open } = await replyAt(runtime, target, wait);
    const interrupted = interruptions[how](runtime, target, attempt);
    // The interruption reaches the owner while the write is still held.
    for (let turn = 0; turn < 10; turn += 1) await new Promise((next) => setImmediate(next));
    open();
    await interrupted;
    expect(attemptRows(root)).toMatchObject([stored]);
    if (wait === "the start is being stored") expect(runtime.claude.sessions).toHaveLength(0);
    await eventually(() => runtime.claude.sessions.every(({ ended }) => ended));
    // The writer was released: the Project opens for writing again.
    if (how !== "close") await runtime.stop();
    await inNextRuntime(root, async (next) => {
      expect((await next.activate(projectA)).payload).toMatchObject({ access: "read-write" });
    });
  }),
);

it.for(["stop", "switch", "close"] as const)(
  "B14, B18, B19: %s while Claude's program is being opened never starts it",
  { timeout },
  (how) =>
    inReplyRuntime(async (runtime, root) => {
      const target = await runtime.open(projectA);
      const message = await runtime.say(target, "Hello");
      const attempt = randomUUID();
      const gate = hold();
      runtime.claude.opening = gate.wait;
      await runtime.start(target, message, attempt);
      await gate.entered;
      // The opening is still held: only the interruption itself can end this.
      const interrupted = interruptions[how](runtime, target, attempt).then(() => "ended");
      const answer = await soon(interrupted);
      gate.open();
      await interrupted;
      expect(answer).toBe("ended");
      expect(attemptRows(root)).toMatchObject([{ state: "stopped", body: "" }]);
      expect(runtime.claude.sessions).toEqual([]);
    }),
);

it(
  "B16: a program that starts as the stop comes does not wait for the stored end",
  { timeout },
  () =>
    inReplyRuntime(async (runtime, root) => {
      const target = await runtime.open(projectA);
      const message = await runtime.say(target, "Hello");
      const attempt = randomUUID();
      const [start, store] = [hold(), hold()];
      runtime.claude.starting = start.wait;
      await runtime.start(target, message, attempt);
      await start.entered;
      await runtime.stopReply(target, attempt);
      conversationWorkHolds.push(store.wait);
      start.open();
      await store.entered;
      const [session] = runtime.claude.sessions;
      const ended = [session?.ended, session?.sent];
      store.open();
      expect(ended).toEqual([true, []]);
      expect(await runtime.ending(target, attempt)).toMatchObject({
        text: "",
        end: { state: "stopped" },
      });
      expect(attemptRows(root)).toMatchObject([{ state: "stopped", body: "" }]);
    }),
);

it.for(["never ends", "fails"] as const)(
  "B14, B18: a clean-up that %s does not hold the stored end or the switch",
  { timeout },
  (how) =>
    inReplyRuntime(async (runtime, root) => {
      const target = await runtime.open(projectA);
      const message = await runtime.say(target, "Hello");
      const [start, cleanUp] = [hold(), hold()];
      runtime.claude.starting = start.wait;
      runtime.claude.cleanUp =
        how === "fails" ? () => Promise.reject(new TypeError("Injected.")) : cleanUp.wait;
      await runtime.start(target, message, randomUUID());
      await start.entered;
      const switching = runtime.switchProject(target, projectB);
      // The switch reaches the owner while the program is still being started.
      for (let turn = 0; turn < 10; turn += 1) await new Promise((next) => setImmediate(next));
      start.open();
      const answer = await soon(switching);
      cleanUp.open();
      await switching;
      expect(answer).toMatchObject({ answer: { sourceReleased: true } });
      expect(attemptRows(root)).toMatchObject([{ state: "stopped", body: "" }]);
      if (how === "fails")
        expect(JSON.stringify(runtime.claude.logged)).toContain(
          '{"event":"reply.clean-up-failed","failure":"TypeError"}',
        );
    }),
);

it("B18: a switch waits at most 2 seconds for a Claude that never answers", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target, attempt } = await running(runtime);
    runtime.claude.stubborn = true;
    const asked = performance.now();
    const waiting = runtime.text(target, attempt, 3);
    const switching = runtime.switchProject(target, projectB);
    // A stop that comes during the switch is answered.
    expect(await runtime.stopReply(target, attempt)).toMatchObject({ status: "accepted" });
    const { target: other } = await switching;
    expect(performance.now() - asked).toBeLessThan(3000);
    expect(await waiting).toMatchObject({ text: "", end: { state: "stopped", ...saved } });
    expect(await runtime.text(target, attempt)).toMatchObject({ text: "Hel" });
    const message = await runtime.say(other, "To B");
    expect(await runtime.start(other, message, randomUUID())).toMatchObject({ status: "started" });
    runtime.claude.stubborn = false;
    const { target: back } = await runtime.switchProject(other, projectA);
    expect(await runtime.replies(back)).toEqual([{ text: "Hel", state: "stopped", ...saved }]);
  }),
);

it("B18: a switch that is refused lets the reply go on", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target, attempt, session } = await running(runtime);
    const stale = { ...target, activationId: randomUUID() };
    expect((await runtime.switchTo(stale, projectB)).payload).toMatchObject({
      status: "stale-activation",
    });
    session.say(piece("lo"), resultLine());
    expect(await runtime.ending(target, attempt)).toMatchObject({
      text: "Hello",
      end: { state: "complete" },
    });
  }),
);

it("B18: a switch to a Project that cannot be opened lets the reply go on", { timeout }, () =>
  inReplyRuntime(async (runtime) => {
    const { target, attempt, session } = await running(runtime);
    runtime.claude.refusedTarget = decodeStrict(CanonicalProjectActivationResultSchema, {
      status: "not-registered",
      request: { projectId: projectB },
    });
    const { answer } = await runtime.switchProject(target, projectB);
    expect(answer).toMatchObject({ sourceReleased: false, target: { status: "not-registered" } });
    session.say(piece("lo"), resultLine());
    expect(await runtime.ending(target, attempt)).toMatchObject({
      text: "Hello",
      end: { state: "complete" },
    });
  }),
);

it("B19: closing ends by itself in time, with a Claude that never answers", { timeout }, () =>
  inReplyRuntime(async (runtime, root) => {
    await running(runtime);
    runtime.claude.stubborn = true;
    const asked = performance.now();
    await runtime.stop();
    expect(performance.now() - asked).toBeLessThan(4000);
    await inNextRuntime(root, async (next) => {
      const target = await next.open(projectA);
      expect(await next.replies(target)).toEqual([{ text: "Hel", state: "stopped", ...saved }]);
    });
  }),
);
