import { expect, it } from "vitest";
import {
  type Replies,
  replyBlock,
  type ShownReply,
  shownUnder,
  withAnswer,
  withStarted,
} from "./reply-view.js";

const attemptId = "00000000-0000-4000-8000-0000000000a1" as ShownReply["attemptId"];
const other = "00000000-0000-4000-8000-0000000000a2" as ShownReply["attemptId"];
const messageId = "00000000-0000-4000-8000-0000000000b1" as ShownReply["messageId"];
const complete = { state: "complete", unsaved: null } as const;

const reply = (fields: Partial<ShownReply> = {}): ShownReply => ({
  attemptId,
  messageId,
  olderOmitted: false,
  text: "Hel",
  state: { state: "running" },
  ...fields,
});
const replies = (fields: Partial<Replies> = {}): Replies => ({
  load: { kind: "loaded" },
  replies: [reply()],
  ask: undefined,
  stopping: undefined,
  saving: undefined,
  followed: undefined,
  ...fields,
});
const after = (answer: Parameters<typeof withAnswer>[2], id = attemptId, state = replies()) =>
  withAnswer(state, id, answer).replies[0];

it.for([
  { name: "the same text again", answer: { position: 0, text: "Hel", end: null }, text: "Hel" },
  { name: "text that overlaps", answer: { position: 2, text: "llo", end: null }, text: "Hello" },
  { name: "the next text", answer: { position: 3, text: "lo", end: null }, text: "Hello" },
  { name: "older text", answer: { position: 0, text: "H", end: null }, text: "Hel" },
  { name: "text after a hole", answer: { position: 5, text: "!", end: null }, text: "Hel" },
])("B4: $name leaves no letter twice and no hole", ({ answer, text }) => {
  expect(after(answer)).toEqual(reply({ text }));
});

it("B4: an end after a hole is not the end, and the reply stays running", () => {
  expect(after({ position: 5, text: "!", end: complete })).toEqual(reply());
});

it("B4: an answer for another attempt changes nothing", () => {
  const state = replies();
  expect(withAnswer(state, other, { position: 3, text: "lo", end: null })).toBe(state);
});

it("B4: text after the end changes nothing", () => {
  const ended = withAnswer(replies(), attemptId, { position: 3, text: "lo", end: complete });
  expect(ended.replies).toEqual([reply({ text: "Hello", state: complete })]);
  expect(withAnswer(ended, attemptId, { position: 5, text: "!", end: null })).toBe(ended);
});

it("B14: the end of a reply ends its stop too", () => {
  const stopping = replies({ stopping: attemptId });
  const stopped = { state: "stopped", unsaved: null } as const;
  expect(
    withAnswer(stopping, attemptId, { position: 3, text: "", end: stopped }).stopping,
  ).toBeUndefined();
});

const unsavedEnd = {
  state: "complete",
  unsaved: { code: "PROJECT_STORAGE_UNAVAILABLE", retryable: true },
} as const;

it.for([
  { name: "a reply runs", state: replies(), block: "reply-running" },
  {
    name: "a reply is asked for",
    state: replies({ replies: [], ask: { attemptId, messageId, outcome: { kind: "pending" } } }),
    block: "reply-running",
  },
  {
    name: "an end is not stored",
    state: replies({ replies: [reply({ state: unsavedEnd })] }),
    block: "reply-not-saved",
  },
  {
    name: "the replies could not be read",
    state: replies({ load: { kind: "failed", code: undefined, reloading: false }, replies: [] }),
    block: "replies-failed",
  },
  {
    name: "the replies are being read",
    state: replies({ load: { kind: "loading" }, replies: [] }),
    block: "replies-loading",
  },
  {
    name: "every reply ended",
    state: replies({ replies: [reply({ state: complete })] }),
    block: undefined,
  },
  {
    name: "a reply was cut off",
    state: replies({ replies: [reply({ state: { state: "unfinished" } })] }),
    block: undefined,
  },
  {
    name: "a start is not confirmed",
    state: replies({
      replies: [],
      ask: { attemptId, messageId, outcome: { kind: "unconfirmed" } },
    }),
    block: undefined,
  },
])("B5, B17, B23: when $name, Send is $block", ({ state, block }) => {
  expect(replyBlock(state)).toBe(block);
});

it("B8: a second attempt stands after the first, under the same message", () => {
  const failed = reply({ state: { state: "failed", code: "session-lost", unsaved: null } });
  const asked = replies({
    replies: [failed],
    ask: { attemptId: other, messageId, outcome: { kind: "pending" } },
  });
  const started = withStarted(asked, other, true);
  expect(started.ask).toBeUndefined();
  expect(shownUnder(started, messageId)).toEqual([
    failed,
    reply({ attemptId: other, text: "", olderOmitted: true }),
  ]);
  expect(shownUnder(started, "another message")).toEqual([]);
});

it("B6: a start that is answered twice shows one reply", () => {
  const asked = replies({
    replies: [],
    ask: { attemptId, messageId, outcome: { kind: "pending" } },
  });
  const started = withStarted(asked, attemptId, false);
  expect(withStarted(started, attemptId, false)).toBe(started);
});
