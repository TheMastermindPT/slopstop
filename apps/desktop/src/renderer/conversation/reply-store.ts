import {
  type ProjectReplySaveResult,
  type ProjectReplyStartResult,
  ReplyAttemptIdSchema,
} from "@slopstop/protocol";
import { createContext, useContext } from "react";
import type { SlopStopApi } from "../../shared/desktop-api.js";
import {
  createReplyReader,
  failureOf,
  type ReadFailure,
  type ReplyOpening,
  settled,
} from "./reply-reading.js";
import {
  type AskOutcome,
  noReplies,
  type Replies,
  replyBlock,
  type ShownReply,
  withAnswer,
  withSaved,
  withStarted,
} from "./reply-view.js";

const StoreContext = createContext<ReplyStore | null>(null);
export const ReplyStoreProvider = StoreContext.Provider;

/** The workspace's reply store; the region only renders inside the Projects workspace. */
export function useReplyStore(): ReplyStore {
  const store = useContext(StoreContext);
  if (store === null) throw new Error("The replies need the Projects workspace.");
  return store;
}

/** The preload calls that replies need. */
export type ReplyApi = Pick<SlopStopApi, "startReply" | "readReplies" | "stopReply" | "saveReply">;

export type ReplyStore = ReturnType<typeof createReplyStore>;

type Session = { readonly opening: ReplyOpening; replies: Replies };
type AttemptId = ShownReply["attemptId"];

/** At most this often the window draws new text of a running reply. */
const betweenReadsMs = 50;
const later = (next: () => void): void => {
  setTimeout(next, betweenReadsMs);
};

/** What a start that did not start means. A call that got lost may have started one. */
function askOutcome(
  result: Exclude<ProjectReplyStartResult, { status: "started" }> | undefined,
): AskOutcome {
  if (result === undefined || result.status === "uncertain") return { kind: "unconfirmed" };
  if (result.status === "refused") return { kind: "broken", code: result.reason };
  const { code } = result.diagnostic;
  return code === "PROJECT_STORAGE_UNAVAILABLE" ? { kind: "busy" } : { kind: "broken", code };
}

const runningIn = (replies: Replies) =>
  replies.replies.find(({ state }) => state.state === "running");

/** The attempt that a stop is for: the reply that runs, or the one being asked for. */
function toStop(replies: Replies): AttemptId | undefined {
  const { ask } = replies;
  const asked = ask?.outcome.kind === "pending" ? ask.attemptId : undefined;
  return runningIn(replies)?.attemptId ?? asked;
}

const withoutStop = (replies: Replies, attemptId: AttemptId): Replies =>
  replies.stopping === attemptId ? { ...replies, stopping: undefined } : replies;

/** What was read. A start that was not confirmed did happen when its reply is there. */
function withRead(replies: Replies, read: readonly ShownReply[]): Replies {
  const happened = read.some(({ attemptId }) => attemptId === replies.ask?.attemptId);
  const ask = happened ? undefined : replies.ask;
  const next: Replies = { ...replies, load: { kind: "loaded" }, replies: read, ask };
  return { ...next, followed: runningIn(next)?.attemptId ?? replies.followed };
}

/** Another end is stored, or none is known any more: what is stored is the truth. */
const isElsewhere = (answer: ProjectReplySaveResult | undefined) =>
  answer?.status === "replaced" || answer?.status === "unknown-reply";

/**
 * The replies of the Project in view, apart from its messages. It outlives the region, so a
 * running reply goes on while the person looks elsewhere in the window. Only the newest opening
 * counts: an answer of an earlier one changes nothing.
 */
export function createReplyStore(api: ReplyApi, schedule: (next: () => void) => void = later) {
  const reader = createReplyReader(api);
  const listeners = new Set<() => void>();
  let session: Session | undefined;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const change = (of: Session, next: (replies: Replies) => Replies) => {
    if (session !== of) return;
    of.replies = next(of.replies);
    notify();
  };

  const sessionOf = (opening: ReplyOpening) =>
    session?.opening.activationId === opening.activationId ? session : undefined;

  const fail = (of: Session, { code }: ReadFailure) =>
    change(of, (replies) => ({ ...replies, load: { kind: "failed", code, reloading: false } }));

  const load = async (of: Session): Promise<void> => {
    const read = await reader.all(of.opening);
    if ("failed" in read) return fail(of, read);
    change(of, (replies) => withRead(replies, read));
    void follow(of);
  };

  /** Asks for more of the running reply, and again after each answer, until it ends. */
  const follow = async (of: Session): Promise<void> => {
    const running = runningIn(of.replies);
    if (session !== of || running === undefined) return;
    const { attemptId } = running;
    const answer = await reader.text(of.opening, attemptId, running.text.length);
    // Nothing runs it any more: the stored replies say how it ended.
    if (answer?.status === "unknown-reply") return load(of);
    if (answer?.status !== "text") return fail(of, failureOf(answer));
    const { position, text, end } = answer;
    if (end?.state === "replaced") return load(of);
    change(of, (replies) => withAnswer(replies, attemptId, { position, text, end }));
    schedule(() => void follow(of));
  };

  return {
    get: (activationId: ReplyOpening["activationId"]): Replies =>
      session?.opening.activationId === activationId ? session.replies : noReplies,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Reads the replies of a new opening; one that is open already keeps what it has. */
    open(opening: ReplyOpening) {
      if (sessionOf(opening) !== undefined) return;
      const { projectId, activationId } = opening;
      session = { opening: { projectId, activationId }, replies: noReplies };
      notify();
      void load(session);
    },
    /** The harness is another one: nothing of the earlier one is running or known. */
    newConnection() {
      session = undefined;
      notify();
    },
    async reload(opening: ReplyOpening) {
      const current = sessionOf(opening);
      const failed = current?.replies.load;
      if (current === undefined || failed?.kind !== "failed") return;
      if (failed.reloading) return;
      change(current, (replies) => ({ ...replies, load: { ...failed, reloading: true } }));
      await load(current);
    },
    /**
     * Asks Claude to answer a message. A start that was not confirmed is asked again as the same
     * attempt, so it can never start two.
     */
    async ask(opening: ReplyOpening, messageId: ShownReply["messageId"]) {
      const current = sessionOf(opening);
      if (current === undefined || replyBlock(current.replies) !== undefined) return;
      const before = current.replies.ask;
      const repeats = before?.messageId === messageId && before.outcome.kind === "unconfirmed";
      const attemptId = repeats ? before.attemptId : ReplyAttemptIdSchema.make(crypto.randomUUID());
      const asked = (outcome: AskOutcome) => ({ attemptId, messageId, outcome });
      change(current, (replies) => ({ ...replies, ask: asked({ kind: "pending" }) }));
      const answer = await settled(
        api.startReply({ ...current.opening, attemptId, conversationMessageId: messageId }),
      );
      if (answer?.status === "started") {
        change(current, (replies) => withStarted(replies, attemptId, answer.olderOmitted));
        void follow(current);
        return;
      }
      change(current, (replies) => ({
        ...withoutStop(replies, attemptId),
        ask: asked(askOutcome(answer)),
      }));
    },
    /** Stops the reply that runs or is being asked for. */
    async stop(opening: ReplyOpening) {
      const current = sessionOf(opening);
      if (current === undefined) return;
      const attemptId = toStop(current.replies);
      if (attemptId === undefined || current.replies.stopping === attemptId) return;
      change(current, (replies) => ({ ...replies, stopping: attemptId }));
      const answer = await settled(api.stopReply({ ...current.opening, attemptId }));
      if (answer?.status !== "accepted")
        change(current, (replies) => withoutStop(replies, attemptId));
    },
    /** Stores again an end that could not be stored. */
    async saveAgain(opening: ReplyOpening, attemptId: AttemptId) {
      const current = sessionOf(opening);
      if (current === undefined || current.replies.saving !== undefined) return;
      change(current, (replies) => ({ ...replies, saving: attemptId }));
      const answer = await settled(api.saveReply({ ...current.opening, attemptId }));
      change(current, (replies) => withSaved(replies, attemptId, answer));
      if (isElsewhere(answer)) await load(current);
    },
  };
}
