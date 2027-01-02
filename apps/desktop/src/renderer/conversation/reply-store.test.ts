import {
  type ProjectReplyReadRequest,
  type ProjectReplyReadResult,
  type ProjectReplyStartResult,
  projectReplyDiagnostics,
  projectConversationDiagnostics as rows,
} from "@slopstop/protocol";
import { expect, it, vi } from "vitest";
import { gate } from "./conversation-test-harness.js";
import { createReplyStore, type ReplyApi } from "./reply-store.js";
import type { ShownReply } from "./reply-view.js";

const id = (last: string) => `00000000-0000-4000-8000-0000000000${last}`;
type Opening = Parameters<ReturnType<typeof createReplyStore>["open"]>[0];
const opening = { projectId: id("01"), activationId: id("02") } as Opening;
const first = id("a1") as ShownReply["attemptId"];
const second = id("a2") as ShownReply["attemptId"];
const messageId = id("b1") as ShownReply["messageId"];
const complete = { state: "complete", unsaved: null } as const;

type Listed = Extract<ProjectReplyReadResult, { status: "replies" }>["replies"][number];
const listed = (fields: Partial<Listed> = {}): Listed => ({
  attemptId: first,
  conversationMessageId: messageId,
  attemptNumber: 1,
  olderOmitted: false,
  text: "Hello",
  whole: true,
  state: complete,
  ...fields,
});

type Text = Readonly<{
  position: number;
  text: string;
  end?: Extract<ProjectReplyReadResult, { status: "text" }>["end"];
}>;
/** What a read answers: a page, text, or a failure. A promise holds it back. */
type Answer =
  | Readonly<{ replies: readonly Listed[]; more?: boolean }>
  | Text
  | Readonly<{ failure: object }>
  | Promise<Text>;

const answerTo = (request: ProjectReplyReadRequest, answer: Awaited<Answer>) => {
  if ("failure" in answer) return { ...answer.failure, request } as ProjectReplyReadResult;
  if ("replies" in answer)
    return {
      status: "replies",
      request,
      replies: answer.replies,
      more: answer.more ?? false,
    } as const;
  if (request.kind !== "text") throw new Error("Text for a list.");
  return { status: "text", request, attemptId: request.attemptId, end: null, ...answer } as const;
};

/** A store over scripted answers; a read beyond the script never answers. */
function setup(answers: readonly Answer[], others: Partial<ReplyApi> = {}) {
  const left = [...answers];
  const asked: unknown[] = [];
  const api: ReplyApi = {
    readReplies: async (request) => {
      asked.push(request.kind === "list" ? { after: request.after } : request.position);
      const answer = left.shift();
      return answer === undefined ? gate<never>().promise : answerTo(request, await answer);
    },
    startReply: async (request) => ({ status: "started", request, olderOmitted: false }),
    stopReply: async (request) => ({ status: "accepted", request }),
    saveReply: async (request) => ({ status: "saved", request }),
    ...others,
  };
  const store = createReplyStore(api, queueMicrotask);
  store.open(opening);
  return { store, asked, view: () => store.get(opening.activationId) };
}

const loaded = (run: ReturnType<typeof setup>) =>
  vi.waitFor(() => expect(run.view().load.kind).toBe("loaded"));

it("B22: every page and every text is there before the replies are shown", async () => {
  const run = setup([
    { replies: [listed({ text: "Hel", whole: false })], more: true },
    { replies: [listed({ attemptId: second, text: "two" })] },
    { position: 3, text: "l" },
    { position: 4, text: "o", end: complete },
  ]);
  expect(run.view()).toMatchObject({ load: { kind: "loading" }, replies: [] });
  await loaded(run);
  expect(run.view().replies.map(({ text }) => text)).toEqual(["Hello", "two"]);
  expect(run.asked).toEqual([{ after: null }, { after: first }, 3, 4]);
});

it("B2, B4: a running reply grows, and a hole is asked for again", async () => {
  const end = gate<Text>();
  const run = setup([
    { replies: [listed({ text: "", whole: false, state: { state: "running" } })] },
    { position: 0, text: "Hel" },
    { position: 5, text: "!" },
    end.promise,
  ]);
  await vi.waitFor(() => expect(run.asked).toEqual([{ after: null }, 0, 3, 3]));
  expect(run.view().replies).toMatchObject([{ text: "Hel", state: { state: "running" } }]);
  end.open({ position: 3, text: "lo", end: complete });
  await vi.waitFor(() =>
    expect(run.view().replies).toMatchObject([{ text: "Hello", state: complete }]),
  );
  expect(run.asked).toHaveLength(4);
});

it("B2: an opening that is open already keeps what it has", async () => {
  const run = setup([{ replies: [listed()] }]);
  await loaded(run);
  run.store.open(opening);
  expect(run.view().replies).toHaveLength(1);
  expect(run.asked).toHaveLength(1);
});

it("B1, B2: a saved message is asked about, and its reply is followed", async () => {
  const run = setup([{ replies: [] }, { position: 0, text: "Hello", end: complete }]);
  await loaded(run);
  const asking = run.store.ask(opening, messageId);
  expect(run.view().ask).toMatchObject({ messageId, outcome: { kind: "pending" } });
  await asking;
  await vi.waitFor(() =>
    expect(run.view().replies).toMatchObject([{ messageId, text: "Hello", state: complete }]),
  );
  expect(run.view().ask).toBeUndefined();
});

it("B7: a second press while a reply is asked for asks nothing", async () => {
  const startReply = vi.fn<ReplyApi["startReply"]>(() => gate<never>().promise);
  const run = setup([{ replies: [] }], { startReply });
  await loaded(run);
  void run.store.ask(opening, messageId);
  void run.store.ask(opening, messageId);
  expect(startReply).toHaveBeenCalledTimes(1);
});

const busy = { status: "unavailable", diagnostic: rows.storageUnavailable };
const unconfirmed = { status: "uncertain", diagnostic: projectReplyDiagnostics.startUnconfirmed };

it.for([
  { name: "not confirmed", answer: unconfirmed, outcome: { kind: "unconfirmed" }, same: true },
  { name: "refused by a busy storage", answer: busy, outcome: { kind: "busy" }, same: false },
  {
    name: "sent over a lost connection",
    answer: { status: "unavailable", diagnostic: rows.connectionLost },
    outcome: { kind: "broken", code: rows.connectionLost.code },
    same: false,
  },
  {
    name: "refused by a closed writer",
    answer: { status: "writer-unavailable", diagnostic: rows.writerUnavailable },
    outcome: { kind: "broken", code: "WRITER_UNAVAILABLE" },
    same: false,
  },
  {
    name: "refused for another reply",
    answer: { status: "refused", reason: "reply-running" },
    outcome: { kind: "broken", code: "reply-running" },
    same: false,
  },
  {
    name: "lost in the desktop",
    answer: undefined,
    outcome: { kind: "unconfirmed" },
    same: true,
  },
])(
  "B6: a start that is $name says so and can be tried again",
  async ({ answer, outcome, same }) => {
    const attempts: string[] = [];
    const run = setup([{ replies: [] }], {
      startReply: async (request) => {
        attempts.push(request.attemptId);
        if (attempts.length > 1) return { status: "started", request, olderOmitted: false };
        if (answer === undefined) throw new Error("The call did not complete.");
        return { ...answer, request } as ProjectReplyStartResult;
      },
    });
    await loaded(run);
    await run.store.ask(opening, messageId);
    expect(run.view()).toMatchObject({ ask: { outcome }, replies: [] });
    await run.store.ask(opening, messageId);
    expect(run.view()).toMatchObject({ ask: undefined, replies: [{ text: "" }] });
    // Only a start that may have happened is asked again as the same attempt.
    expect(attempts[0] === attempts[1]).toBe(same);
  },
);

it("B14: a stop before the start is answered is for the reply that is asked for", async () => {
  const started = gate<undefined>();
  const stopReply = vi.fn<ReplyApi["stopReply"]>(async (request) => ({
    status: "accepted",
    request,
  }));
  const run = setup([{ replies: [] }], {
    startReply: async (request) => {
      await started.promise;
      return { status: "started", request, olderOmitted: false };
    },
    stopReply,
  });
  await loaded(run);
  const asking = run.store.ask(opening, messageId);
  await run.store.stop(opening);
  const attemptId = run.view().ask?.attemptId;
  expect(attemptId).toBeDefined();
  expect(stopReply.mock.calls.map(([request]) => request.attemptId)).toEqual([attemptId]);
  started.open(undefined);
  await asking;
  expect(run.view()).toMatchObject({ stopping: attemptId, replies: [{ attemptId }] });
});

it("B14: a stop is sent once and shows until the end comes", async () => {
  const end = gate<Text>();
  const stopReply = vi.fn<ReplyApi["stopReply"]>(async (request) => ({
    status: "accepted",
    request,
  }));
  const run = setup(
    [
      { replies: [listed({ text: "", whole: false, state: { state: "running" } })] },
      { position: 0, text: "Hel" },
      end.promise,
    ],
    { stopReply },
  );
  await vi.waitFor(() => expect(run.view().replies[0]?.text).toBe("Hel"));
  void run.store.stop(opening);
  void run.store.stop(opening);
  expect(run.view().stopping).toBe(first);
  expect(stopReply).toHaveBeenCalledExactlyOnceWith({ ...opening, attemptId: first });
  end.open({ position: 3, text: "", end: { state: "stopped", unsaved: null } });
  await vi.waitFor(() => expect(run.view().stopping).toBeUndefined());
  expect(run.view().replies).toMatchObject([{ text: "Hel", state: { state: "stopped" } }]);
});

it("B14: a stop that did not reach the harness can be pressed again", async () => {
  const run = setup(
    [{ replies: [listed({ text: "", whole: false, state: { state: "running" } })] }],
    { stopReply: async (request) => ({ ...busy, request }) as never },
  );
  await loaded(run);
  await run.store.stop(opening);
  expect(run.view().stopping).toBeUndefined();
});

const unsaved = { code: "PROJECT_STORAGE_UNAVAILABLE", retryable: true };
const held = listed({ state: { state: "complete", unsaved } });

it.for([
  { name: "saved", answer: { status: "saved" }, state: complete },
  {
    name: "still not saved",
    answer: { status: "not-saved", unsaved: { ...unsaved, retryable: false } },
    state: { state: "complete", unsaved: { ...unsaved, retryable: false } },
  },
  { name: "not possible", answer: busy, state: held.state },
  { name: "lost", answer: undefined, state: held.state },
])("B17: save again that is $name", async ({ answer, state }) => {
  const run = setup([{ replies: [held] }], {
    saveReply: async (request) => {
      if (answer === undefined) throw new Error("The call did not complete.");
      return { ...answer, request } as never;
    },
  });
  await loaded(run);
  const saving = run.store.saveAgain(opening, first);
  expect(run.view().saving).toBe(first);
  await saving;
  expect(run.view()).toMatchObject({ saving: undefined, replies: [{ text: "Hello", state }] });
});

it("B17: when another end is stored, the stored one is shown", async () => {
  const stored = listed({ text: "other", state: { state: "stopped", unsaved: null } });
  const run = setup([{ replies: [held] }, { replies: [stored] }], {
    saveReply: async (request) => ({ status: "replaced", request }),
  });
  await loaded(run);
  await run.store.saveAgain(opening, first);
  await vi.waitFor(() => expect(run.view().replies).toMatchObject([{ text: "other" }]));
});

it("B17: a running reply whose stored end is another is read again", async () => {
  const run = setup([
    { replies: [listed({ text: "", whole: false, state: { state: "running" } })] },
    { position: 0, text: "Hel", end: { state: "replaced" } },
    { replies: [listed({ text: "other" })] },
  ]);
  await vi.waitFor(() => expect(run.view().replies).toMatchObject([{ text: "other" }]));
});

it.for([
  { name: "busy", failure: busy, code: undefined },
  {
    name: "broken",
    failure: { status: "broken", diagnostic: rows.storageBroken },
    code: rows.storageBroken.code,
  },
])("B23: replies that are $name are not no replies, and Reload reads them", async (row) => {
  const run = setup([{ failure: row.failure }, { replies: [listed()] }]);
  await vi.waitFor(() =>
    expect(run.view()).toEqual({
      load: { kind: "failed", code: row.code, reloading: false },
      replies: [],
      ask: undefined,
      stopping: undefined,
      saving: undefined,
      followed: undefined,
    }),
  );
  const reloading = run.store.reload(opening);
  expect(run.view().load).toMatchObject({ kind: "failed", reloading: true });
  await reloading;
  expect(run.view()).toMatchObject({ load: { kind: "loaded" }, replies: [{ text: "Hello" }] });
});

it("B21: a new connection forgets the replies, and a late answer changes nothing", async () => {
  const late = gate<Text>();
  const run = setup([
    { replies: [listed({ text: "", whole: false, state: { state: "running" } })] },
    late.promise,
  ]);
  await loaded(run);
  run.store.newConnection();
  expect(run.view()).toMatchObject({ load: { kind: "loading" }, replies: [] });
  late.open({ position: 0, text: "Hel" });
  await Promise.resolve();
  expect(run.view().replies).toEqual([]);
  expect(run.asked).toHaveLength(2);
});

it("B4: a late answer of an earlier opening never reaches the next one", async () => {
  const late = gate<Text>();
  const run = setup([
    { replies: [listed({ text: "", whole: false, state: { state: "running" } })] },
    late.promise,
    { replies: [] },
  ]);
  await loaded(run);
  const next = { ...opening, activationId: id("03") } as Opening;
  run.store.open(next);
  late.open({ position: 0, text: "Hel" });
  await vi.waitFor(() => expect(run.store.get(next.activationId).load.kind).toBe("loaded"));
  expect(run.store.get(next.activationId).replies).toEqual([]);
  expect(run.view().replies).toEqual([]);
});
