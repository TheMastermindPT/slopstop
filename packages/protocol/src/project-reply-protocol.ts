import { Schema } from "effect";
import { ProjectActivationIdSchema } from "./canonical-project-protocol.js";
import { LowercaseDomainIdentityTextSchema, ProjectIdSchema } from "./domain-identity-schema.js";
import {
  conversationFailure,
  projectConversationDiagnostics as rows,
  sharedConversationFailures,
  utf8ByteLength,
} from "./project-conversation-protocol.js";
import { NonBlankTextSchema } from "./schema-codec.js";
import { ConversationMessageIdSchema } from "./workspace-protocol.js";

/** The diagnostics that only a reply has; the others are the conversation's own. */
export const projectReplyDiagnostics = {
  startUnconfirmed: {
    code: "REPLY_START_UNCONFIRMED",
    message: "The start of the reply could not be confirmed. Try again to check it.",
    retryable: true,
  },
} as const;

/** The window's identity of one attempt to get a reply; the same start repeats it. */
export const ReplyAttemptIdSchema = LowercaseDomainIdentityTextSchema.pipe(
  Schema.brand("ReplyAttemptId"),
);
export type ReplyAttemptId = typeof ReplyAttemptIdSchema.Type;

/** The most reply text one answer carries, in UTF-8 bytes. */
export const maximumReplyAnswerBytes = 256 * 1024;

const CountSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const AttemptNumberSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1));
const AnswerTextSchema = Schema.String.check(
  Schema.makeFilter(
    (text: string) =>
      utf8ByteLength(text) <= maximumReplyAnswerBytes || "Too much reply text for one answer.",
  ),
);

const openProject = { projectId: ProjectIdSchema, activationId: ProjectActivationIdSchema };

export const ProjectReplyStartRequestSchema = Schema.Struct({
  ...openProject,
  attemptId: ReplyAttemptIdSchema,
  conversationMessageId: ConversationMessageIdSchema,
});
export type ProjectReplyStartRequest = typeof ProjectReplyStartRequestSchema.Type;

/**
 * `list` reads the replies of the conversation, page by page after an attempt; `text` reads one
 * reply from a position, and waits while there is nothing new to say about it.
 */
export const ProjectReplyReadRequestSchema = Schema.Union([
  Schema.Struct({
    ...openProject,
    kind: Schema.Literal("list"),
    after: Schema.NullOr(ReplyAttemptIdSchema),
  }),
  Schema.Struct({
    ...openProject,
    kind: Schema.Literal("text"),
    attemptId: ReplyAttemptIdSchema,
    position: CountSchema,
  }),
]);
export type ProjectReplyReadRequest = typeof ProjectReplyReadRequestSchema.Type;

const AttemptRequestSchema = Schema.Struct({ ...openProject, attemptId: ReplyAttemptIdSchema });
export const ProjectReplyStopRequestSchema = AttemptRequestSchema;
export type ProjectReplyStopRequest = typeof ProjectReplyStopRequestSchema.Type;
/** Stores again the end of a reply that could not be stored. */
export const ProjectReplySaveRequestSchema = AttemptRequestSchema;
export type ProjectReplySaveRequest = typeof ProjectReplySaveRequestSchema.Type;

/** Why an end is not stored; `retryable` says whether this opening of the Project can still do it. */
const UnsavedEndSchema = Schema.Struct({ code: NonBlankTextSchema, retryable: Schema.Boolean });
export type UnsavedReplyEnd = typeof UnsavedEndSchema.Type;

const endSchemas = [
  Schema.Struct({
    state: Schema.Literals(["complete", "stopped"]),
    unsaved: Schema.NullOr(UnsavedEndSchema),
  }),
  Schema.Struct({
    state: Schema.Literal("failed"),
    code: NonBlankTextSchema,
    unsaved: Schema.NullOr(UnsavedEndSchema),
  }),
] as const;
const ReplyEndSchema = Schema.Union(endSchemas);
/** How a reply ended, and whether that is stored. */
export type ReplyEnd = typeof ReplyEndSchema.Type;

const ReplyStateSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal("running") }),
  // Stored as started, and no process of this harness runs it.
  Schema.Struct({ state: Schema.Literal("unfinished") }),
  ...endSchemas,
]);
export type ReplyState = typeof ReplyStateSchema.Type;

const ListedReplySchema = Schema.Struct({
  attemptId: ReplyAttemptIdSchema,
  conversationMessageId: ConversationMessageIdSchema,
  attemptNumber: AttemptNumberSchema,
  /** Older texts were left out of what was sent for it. */
  olderOmitted: Schema.Boolean,
  /** The beginning of its text, all of it when `whole`. */
  text: Schema.String,
  whole: Schema.Boolean,
  state: ReplyStateSchema,
});
export type ListedReply = typeof ListedReplySchema.Type;

const ListedRepliesSchema = Schema.Array(ListedReplySchema).check(
  Schema.makeFilter(
    (replies: readonly ListedReply[]) =>
      replies.reduce((bytes, { text }) => bytes + utf8ByteLength(text), 0) <=
        maximumReplyAnswerBytes || "Too much reply text for one answer.",
  ),
);

export const ProjectReplyStartResultSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("started"),
    request: ProjectReplyStartRequestSchema,
    olderOmitted: Schema.Boolean,
  }),
  Schema.Struct({
    status: Schema.Literal("refused"),
    request: ProjectReplyStartRequestSchema,
    reason: Schema.Literals([
      "not-last-message",
      "reply-running",
      "reply-not-saved",
      "unknown-message",
      "attempt-reused",
    ]),
  }),
  conversationFailure("uncertain", ProjectReplyStartRequestSchema, [
    projectReplyDiagnostics.startUnconfirmed,
  ]),
  conversationFailure("read-only", ProjectReplyStartRequestSchema, [rows.readOnly]),
  conversationFailure("writer-unavailable", ProjectReplyStartRequestSchema, [
    rows.writerUnavailable,
  ]),
  conversationFailure("stale-writer", ProjectReplyStartRequestSchema, [rows.staleWriter]),
  ...sharedConversationFailures(ProjectReplyStartRequestSchema),
]);
export type ProjectReplyStartResult = typeof ProjectReplyStartResultSchema.Type;

export const ProjectReplyReadResultSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("replies"),
    request: ProjectReplyReadRequestSchema,
    replies: ListedRepliesSchema,
    /** There are more replies after the last one here. */
    more: Schema.Boolean,
  }),
  Schema.Struct({
    status: Schema.Literal("text"),
    request: ProjectReplyReadRequestSchema,
    attemptId: ReplyAttemptIdSchema,
    /** Where `text` begins in the reply, in UTF-16 units. */
    position: CountSchema,
    text: AnswerTextSchema,
    /** Present once `text` reaches the end; `replaced` says that another end is stored. */
    end: Schema.NullOr(
      Schema.Union([...endSchemas, Schema.Struct({ state: Schema.Literal("replaced") })]),
    ),
  }),
  Schema.Struct({
    status: Schema.Literal("unknown-reply"),
    request: ProjectReplyReadRequestSchema,
  }),
  ...sharedConversationFailures(ProjectReplyReadRequestSchema),
]);
export type ProjectReplyReadResult = typeof ProjectReplyReadResultSchema.Type;

/** A stop of a reply that already ended, or that nobody knows, is accepted and changes nothing. */
export const ProjectReplyStopResultSchema = Schema.Union([
  Schema.Struct({ status: Schema.Literal("accepted"), request: ProjectReplyStopRequestSchema }),
  ...sharedConversationFailures(ProjectReplyStopRequestSchema),
]);
export type ProjectReplyStopResult = typeof ProjectReplyStopResultSchema.Type;

export const ProjectReplySaveResultSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literals(["saved", "replaced", "unknown-reply"]),
    request: ProjectReplySaveRequestSchema,
  }),
  Schema.Struct({
    status: Schema.Literal("not-saved"),
    request: ProjectReplySaveRequestSchema,
    unsaved: UnsavedEndSchema,
  }),
  conversationFailure("read-only", ProjectReplySaveRequestSchema, [rows.readOnly]),
  ...sharedConversationFailures(ProjectReplySaveRequestSchema),
]);
export type ProjectReplySaveResult = typeof ProjectReplySaveResultSchema.Type;
