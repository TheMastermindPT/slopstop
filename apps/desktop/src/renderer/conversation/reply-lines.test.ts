import { expect, it } from "vitest";
import { askLine, endLine, loadLine, sendReasons } from "./reply-lines.js";
import type { ShownReply } from "./reply-view.js";

const attemptId = "00000000-0000-4000-8000-0000000000a1" as ShownReply["attemptId"];
const messageId = "00000000-0000-4000-8000-0000000000b1" as ShownReply["messageId"];
const reply = (state: ShownReply["state"], text = "Hel"): ShownReply => ({
  attemptId,
  messageId,
  olderOmitted: false,
  text,
  state,
});
const last = { last: true, readOnly: false, stopping: false };
const older = { ...last, last: false };
const unsaved = (retryable: boolean) => ({ code: "WRITER_UNAVAILABLE", retryable });

it("B24: a running reply says so, and then that it stops", () => {
  expect(endLine(reply({ state: "running" }), last)).toEqual({
    look: "working",
    title: "Claude is replying…",
    action: "stop",
  });
  expect(endLine(reply({ state: "running" }), { ...last, stopping: true })).toEqual({
    look: "working",
    title: "Stopping…",
    action: "stopping",
  });
});

it("B8: a complete reply has no line and no button", () => {
  expect(endLine(reply({ state: "complete", unsaved: null }), last)).toBeUndefined();
});

it.for([
  { text: "Hel", title: "Stopped." },
  { text: "", title: "Stopped before any text." },
])("B14: a stopped reply with the text '$text' says: $title", ({ text, title }) => {
  const stopped = reply({ state: "stopped", unsaved: null }, text);
  expect(endLine(stopped, last)).toEqual({ look: "stopped", title, action: "try-again" });
  expect(endLine(stopped, older)).toEqual({ look: "stopped", title });
});

it.for([
  { code: "session-lost", text: "Hel", title: "Claude couldn't finish the reply." },
  { code: "session-lost", text: "", title: "Claude couldn't reply." },
  { code: "interrupted", text: "", title: "This reply was cut off before it ended." },
])("B15, B20: failed with $code and the text '$text' says: $title", ({ code, text, title }) => {
  const failed = reply({ state: "failed", code, unsaved: null }, text);
  expect(endLine(failed, last)).toEqual({ look: "failure", title, code, action: "try-again" });
  // An older failure is quiet, and only the last message can be tried again.
  expect(endLine(failed, older)).toEqual({ look: "quiet", title, code });
  expect(endLine(failed, { ...last, readOnly: true })).toEqual({ look: "failure", title, code });
});

it("B20: an attempt that nothing runs is cut off, or not ended where nobody can know", () => {
  const unfinished = reply({ state: "unfinished" }, "");
  expect(endLine(unfinished, last)).toEqual({
    look: "failure",
    title: "This reply was cut off before it ended.",
    code: "interrupted",
    action: "try-again",
  });
  expect(endLine(unfinished, { ...last, readOnly: true })).toEqual({
    look: "stopped",
    title: "This reply has not ended.",
  });
});

it("B17: an end that is not stored says what the person can do", () => {
  expect(endLine(reply({ state: "complete", unsaved: unsaved(true) }), last)).toEqual({
    look: "broken",
    title: "This reply is not saved. Copy it before you close.",
    code: "WRITER_UNAVAILABLE",
    action: "save-again",
  });
  const cannotBeSaved = {
    look: "broken",
    title: "This reply is not saved. Copy it, then restart Ragnarok.",
    code: "WRITER_UNAVAILABLE",
  };
  expect(endLine(reply({ state: "stopped", unsaved: unsaved(false) }), last)).toEqual(
    cannotBeSaved,
  );
  // A read-only opening cannot store it either, whatever the failure was.
  expect(
    endLine(reply({ state: "stopped", unsaved: unsaved(true) }), { ...last, readOnly: true }),
  ).toEqual(cannotBeSaved);
});

it.for([
  {
    outcome: { kind: "unconfirmed" },
    line: { look: "unknown", title: "Not confirmed.", action: "try-again" },
  },
  {
    outcome: { kind: "busy" },
    line: {
      look: "failure",
      title: "Claude was not asked. The storage is busy.",
      action: "try-again",
    },
  },
  {
    outcome: { kind: "broken", code: "STALE_WRITER" },
    line: { look: "broken", title: "Claude was not asked.", code: "STALE_WRITER" },
  },
] as const)("B6: a start that is $outcome.kind", ({ outcome, line }) => {
  expect(askLine(outcome)).toEqual(line);
});

it("B23: replies that could not be read say so, with a code only when something is broken", () => {
  const title = "Could not load the replies.";
  expect(loadLine(undefined)).toEqual({ look: "failure", title, action: "reload" });
  expect(loadLine("PROJECT_STORAGE_BROKEN")).toEqual({
    look: "broken",
    title,
    code: "PROJECT_STORAGE_BROKEN",
    action: "reload",
  });
});

it("B5, B17, B23: Send says why it is off", () => {
  expect(sendReasons).toEqual({
    "reply-running": "Wait for the reply to end, or stop it.",
    "reply-not-saved": "Save the last reply first.",
    "replies-failed": "The replies could not be loaded.",
  });
});
