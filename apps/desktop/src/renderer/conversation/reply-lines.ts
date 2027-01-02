import {
  type AskOutcome,
  type Replies,
  type ReplyBlock,
  type ShownReply,
  shownUnder,
} from "./reply-view.js";

/**
 * What stands under a reply: how it looks, its words, its code and its one button. `quiet` is a
 * failure of an older message; `stopping` is the Stop button after its press.
 */
export type ReplyLine = Readonly<{
  look: "working" | "stopped" | "failure" | "quiet" | "broken" | "unknown" | "no-reply";
  title: string;
  code?: string;
  action?: "stop" | "stopping" | "try-again" | "ask" | "save-again" | "reload";
}>;

type Place = Readonly<{
  /** The reply is the last one of the last message: only that one can be tried again. */
  last: boolean;
  readOnly: boolean;
  stopping: boolean;
}>;

const running = { look: "working", title: "Claude is replying…", action: "stop" } as const;
const cutOff = "This reply was cut off before it ended.";

/** Try again, where it can work. */
const again = ({ last, readOnly }: Place) =>
  last && !readOnly ? ({ action: "try-again" } as const) : {};

function failedLine(code: string, text: string, place: Place): ReplyLine {
  const words = text === "" ? "Claude couldn't reply." : "Claude couldn't finish the reply.";
  return {
    look: place.last ? "failure" : "quiet",
    title: code === "interrupted" ? cutOff : words,
    code,
    ...again(place),
  };
}

/** An end that is not stored; `canSave` says whether this opening can still store it. */
function unsavedLine(code: string, canSave: boolean): ReplyLine {
  return canSave
    ? {
        look: "broken",
        title: "This reply is not saved. Copy it before you close.",
        code,
        action: "save-again",
      }
    : { look: "broken", title: "This reply is not saved. Copy it, then restart Ragnarok.", code };
}

/** The line under a reply; a complete one that is stored has none. */
export function endLine({ state, text }: ShownReply, place: Place): ReplyLine | undefined {
  switch (state.state) {
    case "running":
      return place.stopping ? { ...running, title: "Stopping…", action: "stopping" } : running;
    case "unfinished":
      // Another harness may be running it: a read-only window cannot know.
      return place.readOnly
        ? { look: "stopped", title: "This reply has not ended." }
        : failedLine("interrupted", text, place);
    default:
      break;
  }
  if (state.unsaved !== null) {
    const { code, retryable } = state.unsaved;
    return unsavedLine(code, retryable && !place.readOnly);
  }
  if (state.state === "failed") return failedLine(state.code, text, place);
  if (state.state === "complete") return undefined;
  const title = text === "" ? "Stopped before any text." : "Stopped.";
  return { look: "stopped", title, ...again(place) };
}

/** The line of a start that gave no reply. */
export function askLine(outcome: Exclude<AskOutcome, { kind: "pending" }>): ReplyLine {
  switch (outcome.kind) {
    case "unconfirmed":
      return { look: "unknown", title: "Not confirmed.", action: "try-again" };
    case "busy":
      return {
        look: "failure",
        title: "Claude was not asked. The storage is busy.",
        action: "try-again",
      };
    case "broken":
      return { look: "broken", title: "Claude was not asked.", code: outcome.code };
  }
}

/** The last message has no reply; in a read-only Project nothing can ask for one. */
const noReplyLine = (readOnly: boolean): ReplyLine => ({
  look: "no-reply",
  title: "No reply yet.",
  ...(readOnly ? {} : ({ action: "ask" } as const)),
});

/** Replies that could not be read; a code only when something is broken. */
export const loadLine = (code: string | undefined): ReplyLine => ({
  look: code === undefined ? "failure" : "broken",
  title: "Could not load the replies.",
  ...(code === undefined ? {} : { code }),
  action: "reload",
});

/**
 * The line after the last message and its replies: replies that could not be read, a start that
 * gave no reply, or no reply at all. `lastMessageId` is not given while there is no message.
 */
export function tailLine(
  state: Replies,
  lastMessageId: string | undefined,
  readOnly: boolean,
): ReplyLine | undefined {
  const { load, ask } = state;
  if (load.kind === "failed") return loadLine(load.code);
  if (load.kind === "loading" || lastMessageId === undefined) return undefined;
  if (ask?.messageId === lastMessageId)
    return ask.outcome.kind === "pending" ? undefined : askLine(ask.outcome);
  return shownUnder(state, lastMessageId).length === 0 ? noReplyLine(readOnly) : undefined;
}

/**
 * What a screen reader hears of the reply that this window follows: that Claude is replying, and
 * how it ended. A failure and a broken line are alerts of their own, so they say nothing here.
 */
export function spokenLine(state: Replies): string | undefined {
  const { ask } = state;
  if (ask !== undefined && ask.outcome.kind !== "pending") return polite(askLine(ask.outcome));
  const id = ask?.attemptId ?? state.followed;
  const reply = (ask === undefined ? state.replies : shownUnder(state, ask.messageId)).find(
    ({ attemptId }) => attemptId === id,
  );
  if (reply === undefined) return undefined;
  const line = endLine(reply, { last: true, readOnly: false, stopping: state.stopping === id });
  return line === undefined ? "Claude finished the reply." : polite(line);
}

const polite = ({ look, title }: ReplyLine) =>
  look === "failure" || look === "broken" ? undefined : title;

/** Why Send is off; while the replies load, nothing is said. */
export const sendReasons = {
  "reply-running": "Wait for the reply to end, or stop it.",
  "reply-not-saved": "Save the last reply first.",
  "replies-failed": "The replies could not be loaded.",
} as const satisfies Record<Exclude<ReplyBlock, "replies-loading">, string>;
