import type {
  ListedReply,
  ProjectReplyReadResult,
  ProjectReplySaveResult,
} from "@slopstop/protocol";

/** One reply as the window has it. Its text is whole once its state is an end. */
export type ShownReply = Readonly<{
  attemptId: ListedReply["attemptId"];
  messageId: ListedReply["conversationMessageId"];
  olderOmitted: boolean;
  text: string;
  state: ListedReply["state"];
}>;

/** Where the start of a reply stands, until the reply itself can be shown. */
export type AskOutcome =
  | Readonly<{ kind: "pending" }>
  | Readonly<{ kind: "unconfirmed" }>
  | Readonly<{ kind: "busy" }>
  | Readonly<{ kind: "broken"; code: string }>;

type Ask = Readonly<{
  attemptId: ShownReply["attemptId"];
  messageId: ShownReply["messageId"];
  outcome: AskOutcome;
}>;

/** The replies of one opening of a Project. */
export type Replies = Readonly<{
  load:
    | Readonly<{ kind: "loading" }>
    | Readonly<{ kind: "loaded" }>
    /** `code` is there only when something is broken. */
    | Readonly<{ kind: "failed"; code: string | undefined; reloading: boolean }>;
  /** In the order of the conversation. */
  replies: readonly ShownReply[];
  /** The last start, while there is no reply for it. */
  ask: Ask | undefined;
  /** The reply that was asked to stop. */
  stopping: ShownReply["attemptId"] | undefined;
  /** The reply whose end is being stored again. */
  saving: ShownReply["attemptId"] | undefined;
  /** The latest reply that this window saw running: its end is news. */
  followed: ShownReply["attemptId"] | undefined;
}>;

export const noReplies: Replies = {
  load: { kind: "loading" },
  replies: [],
  ask: undefined,
  stopping: undefined,
  saving: undefined,
  followed: undefined,
};

type TextAnswer = Extract<ProjectReplyReadResult, { status: "text" }>;
/** An answer with text of a reply; one whose stored end is another is read again instead. */
export type ReplyText = Readonly<{
  position: number;
  text: string;
  end: Exclude<TextAnswer["end"], Readonly<{ state: "replaced" }>>;
}>;

const withReply = (state: Replies, reply: ShownReply): Replies => ({
  ...state,
  replies: state.replies.map((other) => (other.attemptId === reply.attemptId ? reply : other)),
});

/**
 * The text that `text` and an answer make together. An answer that begins after a hole adds
 * nothing: the next question asks from where the text really ends.
 */
export const joined = (text: string, answer: Readonly<{ position: number; text: string }>) =>
  answer.position > text.length ? text : text + answer.text.slice(text.length - answer.position);

/** What an answer does to a running reply; nothing once the reply ended. */
export function withAnswer(
  state: Replies,
  attemptId: ShownReply["attemptId"],
  answer: ReplyText,
): Replies {
  const reply = state.replies.find((other) => other.attemptId === attemptId);
  if (reply?.state.state !== "running") return state;
  const text = joined(reply.text, answer);
  const reached = text.length === answer.position + answer.text.length;
  if (answer.end === null || !reached) return withReply(state, { ...reply, text });
  const ended = withReply(state, { ...reply, text, state: answer.end });
  return state.stopping === attemptId ? { ...ended, stopping: undefined } : ended;
}

const begun = ({ attemptId, messageId }: Ask, olderOmitted: boolean): ShownReply => ({
  attemptId,
  messageId,
  olderOmitted,
  text: "",
  state: { state: "running" },
});

/** The reply of a start that is stored. */
export function withStarted(
  state: Replies,
  attemptId: ShownReply["attemptId"],
  olderOmitted: boolean,
): Replies {
  const { ask } = state;
  if (ask?.attemptId !== attemptId) return state;
  const replies = [...state.replies, begun(ask, olderOmitted)];
  return { ...state, ask: undefined, replies, followed: attemptId };
}

/** What a try to store an end again leaves; a try that got lost changes nothing of the reply. */
export function withSaved(
  state: Replies,
  attemptId: ShownReply["attemptId"],
  answer: ProjectReplySaveResult | undefined,
): Replies {
  const settled = { ...state, saving: undefined };
  const reply = state.replies.find((other) => other.attemptId === attemptId);
  if (reply === undefined || !("unsaved" in reply.state)) return settled;
  if (answer?.status !== "saved" && answer?.status !== "not-saved") return settled;
  const unsaved = answer.status === "not-saved" ? answer.unsaved : null;
  return withReply(settled, { ...reply, state: { ...reply.state, unsaved } });
}

/** The replies of a message. One that is being asked for stands there already, as running. */
export function shownUnder(state: Replies, messageId: string): readonly ShownReply[] {
  const { ask } = state;
  const replies = state.replies.filter((reply) => reply.messageId === messageId);
  return ask?.messageId === messageId && ask.outcome.kind === "pending"
    ? [...replies, begun(ask, false)]
    : replies;
}

const isUnsaved = ({ state }: ShownReply) => "unsaved" in state && state.unsaved !== null;

/** Why the next message has to wait for the replies; `undefined` when it does not. */
export function replyBlock(state: Replies) {
  if (state.load.kind === "loading") return "replies-loading";
  if (state.load.kind === "failed") return "replies-failed";
  const running = state.replies.some((reply) => reply.state.state === "running");
  if (running || state.ask?.outcome.kind === "pending") return "reply-running";
  return state.replies.some(isUnsaved) ? "reply-not-saved" : undefined;
}
export type ReplyBlock = NonNullable<ReturnType<typeof replyBlock>>;
