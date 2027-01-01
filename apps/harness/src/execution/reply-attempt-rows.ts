import {
  ConversationBranchIdSchema,
  ConversationIdSchema,
  ConversationMessageIdSchema,
  decodeStrict,
  NonBlankTextSchema,
  ReplyAttemptIdSchema,
  Sha256HexSchema,
} from "@slopstop/protocol";
import { Result, Schema } from "effect";
import { canonicalJsonText } from "../canonical-json.js";
import { canonicalWriterUtcInstantSchema } from "../storage/canonical-command-ledger.js";

export { ReplyAttemptIdSchema };

const countSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));

/** What was sent for the reply. The version lets a later shape live in the same column. */
const ReplyStartRecordSchema = Schema.Struct({
  version: Schema.Literal(1),
  sentMessageIds: Schema.Array(ConversationMessageIdSchema),
  sentAttemptIds: Schema.Array(ReplyAttemptIdSchema),
  /** Older messages or replies were left out of what was sent. */
  olderOmitted: Schema.Boolean,
  systemPromptSha256: Sha256HexSchema,
});

/** The facts of the session at its end; null is a fact the session never reported. */
const ReplyEndRecordSchema = Schema.Struct({
  version: Schema.Literal(1),
  cliVersion: Schema.NullOr(NonBlankTextSchema),
  modelAnswered: Schema.NullOr(NonBlankTextSchema),
  usage: Schema.NullOr(
    Schema.Struct({
      inputTokens: countSchema,
      outputTokens: countSchema,
      cacheReadInputTokens: countSchema,
      cacheCreationInputTokens: countSchema,
    }),
  ),
  /** Content the CLI injected, by kind only: never its text, which can hold the account email. */
  injected: Schema.Array(
    Schema.Struct({ kind: NonBlankTextSchema, tokens: Schema.NullOr(countSchema) }),
  ),
});

const endedStates = ["complete", "stopped", "failed"] as const;
const endedStateSchema = Schema.Literals(endedStates);
export type EndedReplyState = (typeof endedStates)[number];

const branchFields = {
  conversationId: ConversationIdSchema,
  branchId: ConversationBranchIdSchema,
};
const ReplyAttemptBranchSchema = Schema.Struct(branchFields);
/** The conversation branch a reply belongs to. */
export type ReplyAttemptBranch = typeof ReplyAttemptBranchSchema.Type;

const startFields = {
  attemptId: ReplyAttemptIdSchema,
  ...branchFields,
  answeredMessageId: ConversationMessageIdSchema,
  modelRequested: NonBlankTextSchema,
  startedAt: canonicalWriterUtcInstantSchema,
};
const ReplyAttemptStartSchema = Schema.Struct({
  ...startFields,
  startRecord: ReplyStartRecordSchema,
});
/** The start of one attempt to answer a stored message. */
export type ReplyAttemptStart = typeof ReplyAttemptStartSchema.Type;

const ReplyAttemptEndSchema = Schema.Struct({
  attemptId: ReplyAttemptIdSchema,
  state: endedStateSchema,
  text: Schema.String,
  failureCode: Schema.NullOr(Schema.String),
  endRecord: ReplyEndRecordSchema,
  endedAt: canonicalWriterUtcInstantSchema,
});
/**
 * How an attempt ended, as its session reports it. State, text and code can contradict each
 * other here; `validReplyEnd` refuses that before anything is stored.
 */
export type ReplyAttemptEnd = typeof ReplyAttemptEndSchema.Type;

const storedFields = {
  ...startFields,
  attemptNumber: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
  startRecord: Schema.fromJsonString(ReplyStartRecordSchema),
};

/** The three shapes of a stored attempt, with `text` as what an ended one holds of its text. */
function attemptSchema<Text extends Schema.Top>(text: Text) {
  const endedFields = {
    text,
    endRecord: Schema.fromJsonString(ReplyEndRecordSchema),
    endedAt: canonicalWriterUtcInstantSchema,
  };
  return Schema.Union([
    Schema.Struct({
      ...storedFields,
      state: Schema.Literal("started"),
      failureCode: Schema.Null,
      text: Schema.Null,
      endRecord: Schema.Null,
      endedAt: Schema.Null,
    }),
    Schema.Struct({
      ...storedFields,
      state: Schema.Literals(["complete", "stopped"]),
      failureCode: Schema.Null,
      ...endedFields,
    }),
    Schema.Struct({
      ...storedFields,
      state: Schema.Literal("failed"),
      failureCode: NonBlankTextSchema,
      ...endedFields,
    }),
  ]);
}

/** One stored attempt, decoded strictly from its row: a row that does not decode is broken. */
export const ReplyAttemptSchema = attemptSchema(Schema.String);
export type ReplyAttempt = typeof ReplyAttemptSchema.Type;

/** The same row in a page of replies: an ended one whose text did not fit has null in its place. */
export const PagedReplyAttemptSchema = attemptSchema(Schema.NullOr(Schema.String));
export type PagedReplyAttempt = typeof PagedReplyAttemptSchema.Type;

/** What a repeated start is compared with, its record as stored text. */
export const StoredStartRowSchema = Schema.Struct({
  ...branchFields,
  answeredMessageId: ConversationMessageIdSchema,
  modelRequested: Schema.String,
  startRecord: Schema.String,
  attemptNumber: storedFields.attemptNumber,
  state: Schema.Literals(["started", ...endedStates]),
});

/** An attempt's state, and whether its stored end is exactly the given one. */
export const StoredEndRowSchema = Schema.Struct({
  state: Schema.Literals(["started", ...endedStates]),
  sameEnd: Schema.Literals([0, 1]),
});

export const TotalRowSchema = Schema.Struct({ total: countSchema });

/** The start as its row stores it. A start that does not decode is the caller's defect. */
export function storedReplyStart(input: ReplyAttemptStart) {
  const start = decodeStrict(ReplyAttemptStartSchema, input);
  return { ...start, startRecord: canonicalJsonText(start.startRecord) };
}
export type StoredReplyStart = ReturnType<typeof storedReplyStart>;

/** The largest reply text, in UTF-8 bytes: a safety bound, repeated by the table's own check. */
export const maximumReplyBytes = 4 * 1024 * 1024;

export type ReplyEndRefusal =
  | "empty-text"
  | "missing-failure-code"
  | "unexpected-failure-code"
  | "text-too-large";

function endRefusal(end: Pick<ReplyAttemptEnd, "state" | "text" | "failureCode">) {
  const failed = end.state === "failed";
  if (failed && (end.failureCode ?? "").trim() === "") return "missing-failure-code";
  if (!failed && end.failureCode !== null) return "unexpected-failure-code";
  if (end.state === "complete" && end.text === "") return "empty-text";
  if (Buffer.byteLength(end.text, "utf8") > maximumReplyBytes) return "text-too-large";
  return undefined;
}

/**
 * The end as its row stores it, or why it makes no sense. Half an emoji, left by a cut in the
 * stream, cannot be stored as UTF-8 and is dropped first.
 */
export function storedReplyEnd(input: ReplyAttemptEnd) {
  const end = decodeStrict(ReplyAttemptEndSchema, input);
  const stored = {
    ...end,
    text: end.text.replace(/\p{Surrogate}/gu, ""),
    failureCode: end.failureCode ?? "",
    endRecord: canonicalJsonText(end.endRecord),
  };
  const refusal: ReplyEndRefusal | undefined = endRefusal({
    state: end.state,
    text: stored.text,
    failureCode: end.failureCode,
  });
  return refusal === undefined ? Result.succeed(stored) : Result.fail(refusal);
}
export type StoredReplyEnd = Result.Result.Success<ReturnType<typeof storedReplyEnd>>;
