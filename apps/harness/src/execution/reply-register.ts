import type {
  ConversationMessageId,
  ListedReply,
  ProjectId,
  ReplyAttemptId,
} from "@slopstop/protocol";
import { Deferred, Effect } from "effect";
import type { ReplyAttemptEnd, ReplyAttemptStart } from "./reply-attempt-rows.js";
import type {
  ReplyRequest,
  ReplyStartAnswer,
  ReplyStorageFailure,
  ReplyTextAnswer,
  ShownEnd,
} from "./reply-contract.js";
import { createReplyText, type ReplyText, textFrom } from "./reply-text.js";

/** What one attempt needs, fixed before its start is stored, so a repeated start is the same one. */
export type PreparedReply = Readonly<{
  start: ReplyAttemptStart;
  systemPrompt: string;
  input: string;
}>;

/** One attempt that this process knows, from before its start is stored until its end is. */
export type ReplyEntry = {
  readonly projectId: ProjectId;
  readonly attemptId: ReplyAttemptId;
  readonly messageId: ConversationMessageId;
  /**
   * `active` until nothing more happens by itself; then `uncertain` (its start was not
   * confirmed), `unsaved` (its end is only here), `settled` (its end is stored) or `gone`.
   */
  phase: "active" | "uncertain" | "unsaved" | "settled" | "gone";
  prepared: PreparedReply | undefined;
  readonly text: ReplyText;
  /** The end as it must be stored, once the reply has one. */
  toStore: ReplyAttemptEnd | undefined;
  end: ShownEnd | null;
  /** Whether its start is stored. */
  readonly answer: Deferred.Deferred<ReplyStartAnswer, ReplyStorageFailure>;
  /** Completes when the reply must stop. */
  readonly stop: Deferred.Deferred<void>;
  /** Completes when its Project is being left. */
  readonly leaving: Deferred.Deferred<void>;
  /** Completes when it is no longer `active`. */
  readonly done: Deferred.Deferred<void>;
  /** Completes at its next change, and is then replaced. */
  changed: Deferred.Deferred<void>;
};

type Refusal = Extract<ReplyStartAnswer, { status: "refused" }>;

const refused = (reason: Refusal["reason"]): Refusal => ({ status: "refused", reason });

function newEntry(
  projectId: ProjectId,
  request: ReplyRequest,
  prepared: PreparedReply | undefined,
): ReplyEntry {
  return {
    projectId,
    attemptId: request.attemptId,
    messageId: request.messageId,
    phase: "active",
    prepared,
    text: createReplyText(),
    toStore: undefined,
    end: null,
    answer: Deferred.makeUnsafe(),
    stop: Deferred.makeUnsafe(),
    leaving: Deferred.makeUnsafe(),
    done: Deferred.makeUnsafe(),
    changed: Deferred.makeUnsafe(),
  };
}

/** What an entry has to say from `position`, or undefined while there is nothing new. */
function newsFrom(entry: ReplyEntry, position: number): ReplyTextAnswer | undefined {
  const whole = entry.text.value();
  const from = Math.min(position, whole.length);
  const text = textFrom(whole, from);
  if (entry.end !== null && from + text.length === whole.length)
    return { position: from, text, end: entry.end };
  return text === "" ? undefined : { position: from, text, end: null };
}

/** Every attempt this process knows. One reply runs at a time. */
export function createReplyRegister() {
  const entries = new Map<ReplyAttemptId, ReplyEntry>();

  const changed = (entry: ReplyEntry) => {
    const waiting = entry.changed;
    entry.changed = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(waiting, Effect.void);
  };

  /** The last stored end stays, for a window that is still asking for its text. */
  const forgetOlder = (settled: ReplyEntry) => {
    for (const other of entries.values())
      if (other.phase === "settled" && other !== settled) entries.delete(other.attemptId);
  };

  const blockedBy = (other: ReplyEntry, projectId: ProjectId): Refusal | undefined => {
    if (other.phase === "active") return refused("reply-running");
    const unsaved = other.phase === "unsaved" && other.projectId === projectId;
    return unsaved ? refused("reply-not-saved") : undefined;
  };

  return {
    get: (attemptId: ReplyAttemptId) => entries.get(attemptId),
    ofProject: (projectId: ProjectId) =>
      [...entries.values()].filter((entry) => entry.projectId === projectId),
    changed,
    /** Nothing more happens to the entry by itself. */
    rest: (entry: ReplyEntry, phase: Exclude<ReplyEntry["phase"], "active">) => {
      entry.phase = phase;
      if (phase === "gone") entries.delete(entry.attemptId);
      if (phase === "settled") forgetOlder(entry);
      changed(entry);
      Deferred.doneUnsafe(entry.done, Effect.void);
    },
    askToStop: (entry: ReplyEntry) => {
      Deferred.doneUnsafe(entry.stop, Effect.void);
    },
    /**
     * The entry of a start: a new one (`fresh`), or the one a repeated start already has. A start
     * that was not confirmed is made again from what it was prepared with.
     */
    begin: (
      projectId: ProjectId,
      request: ReplyRequest,
    ): Refusal | Readonly<{ status: "begun"; entry: ReplyEntry; fresh: boolean }> => {
      const known = entries.get(request.attemptId);
      const same = known?.messageId === request.messageId && known.projectId === projectId;
      if (known !== undefined && !same) return refused("attempt-reused");
      if (known !== undefined && known.phase !== "uncertain")
        return { status: "begun", entry: known, fresh: false };
      for (const other of entries.values()) {
        const blocked = blockedBy(other, projectId);
        if (blocked !== undefined) return blocked;
      }
      const entry = newEntry(projectId, request, known?.prepared);
      entries.set(entry.attemptId, entry);
      return { status: "begun", entry, fresh: true };
    },
    /** Text after a position, or the end, once there is one of them; undefined if it is not here. */
    text: Effect.fn("replyText")(function* (
      projectId: ProjectId,
      attemptId: ReplyAttemptId,
      position: number,
    ): Effect.fn.Return<ReplyTextAnswer | undefined> {
      while (true) {
        const entry = entries.get(attemptId);
        if (entry?.projectId !== projectId || entry.phase === "uncertain") return undefined;
        const news = newsFrom(entry, position);
        if (news !== undefined) return news;
        yield* Deferred.await(entry.changed);
      }
    }),
    /**
     * A stored reply with what this process knows about it: that it runs, or that its end is not
     * confirmed. An end that is only held here holds the next start back, whatever is stored.
     */
    known: (reply: ListedReply): ListedReply => {
      const entry = entries.get(reply.attemptId);
      if (entry === undefined) return reply;
      if (reply.state.state !== "unfinished" && entry.phase !== "unsaved") return reply;
      if (entry.phase === "uncertain" || entry.end?.state === "replaced") return reply;
      return { ...reply, text: "", whole: false, state: entry.end ?? { state: "running" } };
    },
  };
}
export type ReplyRegister = ReturnType<typeof createReplyRegister>;
