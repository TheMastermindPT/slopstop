import type {
  ListedReply,
  ProjectReplyReadRequest,
  ProjectReplyReadResult,
} from "@slopstop/protocol";
import type { SlopStopApi } from "../../shared/desktop-api.js";
import { joined, type ShownReply } from "./reply-view.js";

/** One opening of a Project; its replies belong to it alone. */
export type ReplyOpening = Pick<ProjectReplyReadRequest, "projectId" | "activationId">;

/** Replies that could not be read; `code` is there only when something is broken. */
export type ReadFailure = Readonly<{ failed: true; code: string | undefined }>;

/** A call that did not complete in the desktop is an answer too. */
export const settled = <Value>(call: Promise<Value>): Promise<Value | undefined> =>
  call.catch(() => undefined);

export const failureOf = (result: ProjectReplyReadResult | undefined): ReadFailure => ({
  failed: true,
  code: result?.status === "broken" ? result.diagnostic.code : undefined,
});

/** A reply that has an end, so that its text can be read to the end. */
const hasEnded = ({ state }: ListedReply) =>
  state.state !== "running" && state.state !== "unfinished";

/** Reads the replies of an opening; no partial answer is ever taken for all of them. */
export function createReplyReader(api: Pick<SlopStopApi, "readReplies">) {
  const text = (opening: ReplyOpening, attemptId: ShownReply["attemptId"], position: number) =>
    settled(api.readReplies({ ...opening, kind: "text", attemptId, position }));

  const listed = async (opening: ReplyOpening): Promise<ListedReply[] | ReadFailure> => {
    const replies: ListedReply[] = [];
    while (true) {
      const after = replies.at(-1)?.attemptId ?? null;
      const page = await settled(api.readReplies({ ...opening, kind: "list", after }));
      if (page?.status !== "replies") return failureOf(page);
      replies.push(...page.replies);
      if (!page.more || page.replies.length === 0) return replies;
    }
  };

  /** The whole text of a listed reply; one that runs or was cut off has only what is listed. */
  const whole = async (
    opening: ReplyOpening,
    reply: ListedReply,
  ): Promise<string | ReadFailure> => {
    if (reply.whole || !hasEnded(reply)) return reply.text;
    let known = reply.text;
    while (true) {
      const answer = await text(opening, reply.attemptId, known.length);
      if (answer?.status !== "text") return failureOf(answer);
      const longer = joined(known, answer);
      if (answer.end !== null) return longer;
      // No end and nothing new: asking again would never end.
      if (longer === known) return failureOf(undefined);
      known = longer;
    }
  };

  return {
    /** New text of a running reply, or its end; the answer waits for one of them. */
    text,
    /** Every reply with its text. */
    all: async (opening: ReplyOpening): Promise<ShownReply[] | ReadFailure> => {
      const replies = await listed(opening);
      if ("failed" in replies) return replies;
      const shown: ShownReply[] = [];
      for (const reply of replies) {
        const read = await whole(opening, reply);
        if (typeof read !== "string") return read;
        const { attemptId, olderOmitted, state } = reply;
        const messageId = reply.conversationMessageId;
        shown.push({ attemptId, messageId, olderOmitted, text: read, state });
      }
      return shown;
    },
  };
}
