import type { ListedReply, ProjectReplyStartRequest, ReplyEnd } from "@slopstop/protocol";
import { vi } from "vitest";
import { gate } from "./conversation-test-harness.js";
import type { ReplyApi } from "./reply-store.js";

/** The id of the message that `readAnswer` gives this cursor. */
export const messageIdAt = (cursor: number) =>
  `55555555-5555-4555-8555-${String(cursor).padStart(12, "0")}` as ListedReply["conversationMessageId"];

/** A stored reply, complete unless `fields` says otherwise. */
export const storedReply = (number: number, fields: Partial<ListedReply> = {}): ListedReply => ({
  attemptId:
    `99999999-9999-4999-8999-${String(number).padStart(12, "0")}` as ListedReply["attemptId"],
  conversationMessageId: messageIdAt(1),
  attemptNumber: number,
  olderOmitted: false,
  text: "Hello",
  whole: true,
  state: { state: "complete", unsaved: null },
  ...fields,
});

/** A reply that failed with a code. */
export const failedWith = (code: string) => ({ state: "failed", code, unsaved: null }) as const;

/**
 * The harness's side of the replies, as the window meets it: what is stored, and one reply that
 * runs until the test ends it. A question for more text waits, as the real one does.
 */
export function fakeReplies(stored: readonly ListedReply[] = [], olderOmitted = false) {
  const replies = [...stored];
  const waiting = new Set<() => void>();
  const find = (attemptId: string) => replies.findIndex((reply) => reply.attemptId === attemptId);
  const change = (index: number, fields: Partial<ListedReply>) => {
    const reply = replies[index];
    if (reply === undefined) throw new Error("No such reply.");
    replies[index] = { ...reply, ...fields };
    for (const wake of waiting) wake();
    waiting.clear();
  };
  const last = () => replies.length - 1;

  const api = {
    readReplies: vi.fn<ReplyApi["readReplies"]>(async (request) => {
      if (request.kind === "list") return { status: "replies", request, replies, more: false };
      const { attemptId, position } = request;
      while (true) {
        const reply = replies[find(attemptId)];
        if (reply === undefined || reply.state.state === "unfinished")
          return { status: "unknown-reply", request };
        const end = reply.state.state === "running" ? null : reply.state;
        const text = reply.text.slice(position);
        if (text !== "" || end !== null)
          return { status: "text", request, attemptId, position, text, end };
        const more = gate<undefined>();
        waiting.add(() => more.open(undefined));
        await more.promise;
      }
    }),
    startReply: vi.fn<ReplyApi["startReply"]>(async (request: ProjectReplyStartRequest) => {
      const { attemptId, conversationMessageId } = request;
      const begun = { text: "", state: { state: "running" } } as const;
      replies.push(
        storedReply(replies.length + 1, {
          attemptId,
          conversationMessageId,
          olderOmitted,
          ...begun,
        }),
      );
      return { status: "started", request, olderOmitted };
    }),
    stopReply: vi.fn<ReplyApi["stopReply"]>(async (request) => ({ status: "accepted", request })),
    saveReply: vi.fn<ReplyApi["saveReply"]>(async (request) => {
      const reply = replies[find(request.attemptId)];
      if (reply !== undefined && "unsaved" in reply.state)
        change(find(request.attemptId), { state: { ...reply.state, unsaved: null } });
      return { status: "saved", request };
    }),
  } satisfies ReplyApi;

  return {
    api,
    /** Adds text to the last reply. */
    says: (text: string) => change(last(), { text: (replies[last()]?.text ?? "") + text }),
    /** Ends the last reply. */
    ends: (end: ReplyEnd) => change(last(), { state: end }),
  };
}
