import type {
  ConversationMessageId,
  ListedReply,
  ProjectId,
  ReplyAttemptId,
  ReplyEnd,
  UnsavedReplyEnd,
} from "@slopstop/protocol";
import { Data, Effect, type Scope } from "effect";
import type { CanonicalProjectWriter } from "../canonical-project-writer.js";
import type { ConversationStorageFailure } from "../conversation/conversation-errors.js";
import type { LocalLibsqlClient } from "../storage/local-libsql-worker-client.js";
import type { ClaudeProcess, ClaudeUnavailable } from "./claude-cli-process.js";

/** The opening of a Project, for writing, that a reply belongs to. */
export type ReplyActivation = Readonly<{
  projectId: ProjectId;
  canonicalDatabasePath: string;
  writer: Pick<CanonicalProjectWriter, "conversation" | "conversationRead">;
}>;

/** This opening of the Project cannot write any more. */
export class ReplyWriterGone extends Data.TaggedError("ReplyWriterGone")<{
  readonly status: "writer-unavailable" | "stale-writer";
}> {}

export type ReplyStorageFailure = ConversationStorageFailure | ReplyWriterGone;

export type ReplyOwnerDependencies = Readonly<{
  /** Starts Claude's program; the scope ends it. */
  openSession(systemPrompt: string): Effect.Effect<ClaudeProcess, ClaudeUnavailable, Scope.Scope>;
  /** The Project's name, or null for a Project without a repository. */
  projectName(projectId: ProjectId): Effect.Effect<string | null, ConversationStorageFailure>;
  /** Where replies run; closing it ends them. */
  scope: Scope.Scope;
  now(): string;
  /** Takes codes only: never text, a path or anything of the person. */
  log: Readonly<{ info(fields: Readonly<Record<string, unknown>>, message?: string): void }>;
  /** Opens the read-only client that checks an unconfirmed write (default: the generation pool). */
  openReadOnlyClient?: (databasePath: string) => LocalLibsqlClient;
}>;

export type ReplyRequest = Readonly<{
  attemptId: ReplyAttemptId;
  messageId: ConversationMessageId;
}>;

export type ReplyStartAnswer =
  | Readonly<{ status: "started"; olderOmitted: boolean }>
  | Readonly<{ status: "uncertain" }>
  | Readonly<{
      status: "refused";
      reason:
        | "not-last-message"
        | "reply-running"
        | "reply-not-saved"
        | "unknown-message"
        | "attempt-reused";
    }>;

/** How a reply ended for the window; `replaced` says that another end is stored. */
export type ShownEnd = ReplyEnd | Readonly<{ state: "replaced" }>;

export type ReplyTextAnswer = Readonly<{ position: number; text: string; end: ShownEnd | null }>;

export type ReplySaveAnswer =
  | Readonly<{ status: "saved" | "replaced" | "unknown-reply" }>
  | Readonly<{ status: "not-saved"; unsaved: UnsavedReplyEnd }>;

/** The one owner of running replies and of ends that are not stored yet, for the whole process. */
export type ReplyOwner = Readonly<{
  /**
   * Asks for one reply. It is known to the owner before this returns, so a release that comes
   * next finds it; the answer says whether its start is stored.
   */
  start(
    activation: ReplyActivation,
    request: ReplyRequest,
  ): Effect.Effect<ReplyStartAnswer, ReplyStorageFailure>;
  /** Text after a position, or the end, once there is one of them; undefined if it is not here. */
  text(
    projectId: ProjectId,
    attemptId: ReplyAttemptId,
    position: number,
  ): Effect.Effect<ReplyTextAnswer | undefined>;
  /** Stored replies with what this process knows about the unfinished ones. */
  known(replies: readonly ListedReply[]): readonly ListedReply[];
  stop(attemptId: ReplyAttemptId): void;
  /** Stores again an end that could not be stored. */
  save(activation: ReplyActivation, attemptId: ReplyAttemptId): Effect.Effect<ReplySaveAnswer>;
  /** Ends what an earlier run or an earlier opening left unfinished; a failure waits for a start. */
  opened(activation: ReplyActivation): Effect.Effect<void>;
  /** Stops the Project's reply and waits until its end is stored or kept here. */
  leave(projectId: ProjectId): Effect.Effect<void>;
}>;

/** The owner where no Claude can run: nothing starts, and nothing is ever held. */
export const noReplies: ReplyOwner = {
  start: () => Effect.fail(new ReplyWriterGone({ status: "writer-unavailable" })),
  text: () => Effect.succeed(undefined),
  known: (replies) => replies,
  stop: () => undefined,
  save: () => Effect.succeed({ status: "unknown-reply" }),
  opened: () => Effect.void,
  leave: () => Effect.void,
};
