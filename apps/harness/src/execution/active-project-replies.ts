import {
  decodeStrict,
  type ProjectReplyReadRequest,
  type ProjectReplyReadResult,
  ProjectReplyReadResultSchema,
  type ProjectReplySaveRequest,
  type ProjectReplySaveResult,
  ProjectReplySaveResultSchema,
  type ProjectReplyStartRequest,
  type ProjectReplyStartResult,
  ProjectReplyStartResultSchema,
  type ProjectReplyStopRequest,
  type ProjectReplyStopResult,
  ProjectReplyStopResultSchema,
  projectConversationDiagnostics,
  projectReplyDiagnostics,
} from "@slopstop/protocol";
import { Effect, Result } from "effect";
import { refusalRows, storageFailure } from "../active-project-conversation.js";
import type { ActiveWorkAdmission } from "../active-work-admission.js";
import type { ConversationStorageFailure } from "../conversation/conversation-errors.js";
import type { ConversationExecutor } from "../conversation/conversation-rows.js";
import { withReadOnlyClient } from "../conversation/conversation-store.js";
import type { LocalLibsqlClient } from "../storage/local-libsql-worker-client.js";
import type { ReplyActivation, ReplyOwner, ReplyStorageFailure } from "./reply-contract.js";
import { readReplyPage, readStoredReply } from "./reply-reads.js";
import { textFrom } from "./reply-text.js";

/** The opening of a Project that reply requests run against. */
export type ReplyTarget = Readonly<{ canonicalDatabasePath: string }> &
  (Readonly<{ access: "read-only" }> | (Readonly<{ access: "read-write" }> & ReplyActivation));

type Admission = ActiveWorkAdmission<ReplyTarget>;

export type ReplyPorts = Readonly<{
  replies: ReplyOwner;
  /** Opens a read-only client (default: the generation pool). */
  openReadOnlyClient?: (databasePath: string) => LocalLibsqlClient;
}>;

const rows = projectConversationDiagnostics;

/** The refusal of admission as a result's fields. */
const refused = (refusal: keyof typeof refusalRows) => ({
  status: refusal,
  diagnostic: refusalRows[refusal],
});

function startFailure(failure: ReplyStorageFailure) {
  if (failure._tag !== "ReplyWriterGone") return storageFailure(failure);
  return failure.status === "stale-writer"
    ? { status: "stale-writer", diagnostic: rows.staleWriter }
    : { status: "writer-unavailable", diagnostic: rows.writerUnavailable };
}

/** Starts a reply for admitted work, or answers why not. */
export const startReply = Effect.fn("startReply")(function* (
  admission: Admission,
  request: ProjectReplyStartRequest,
  ports: ReplyPorts,
) {
  const answer = (fields: object): ProjectReplyStartResult =>
    decodeStrict(ProjectReplyStartResultSchema, { ...fields, request });
  if (admission.status === "refused") return answer(refused(admission.refusal));
  const target = admission.activation;
  if (target.access === "read-only") return answer(refused("read-only"));
  const started = yield* Effect.result(
    ports.replies.start(target, {
      attemptId: request.attemptId,
      messageId: request.conversationMessageId,
    }),
  );
  if (Result.isFailure(started)) return answer(startFailure(started.failure));
  return started.success.status === "uncertain"
    ? answer({ status: "uncertain", diagnostic: projectReplyDiagnostics.startUnconfirmed })
    : answer(started.success);
});

/** A read through the writer's slot, or a client of its own where the slot takes no reads. */
const readReplies = Effect.fn("readReplies")(function* <Value>(
  target: ReplyTarget,
  ports: ReplyPorts,
  program: (tx: ConversationExecutor) => Effect.Effect<Value, ConversationStorageFailure>,
) {
  if (target.access === "read-write") {
    const outcome = yield* Effect.promise(() => target.writer.conversationRead(program));
    if (outcome.status === "completed") return outcome.result;
  }
  return yield* Effect.result(
    withReadOnlyClient(
      {
        canonicalDatabasePath: target.canonicalDatabasePath,
        ...(ports.openReadOnlyClient === undefined
          ? {}
          : { openReadOnlyClient: ports.openReadOnlyClient }),
      },
      program,
    ),
  );
});

/** Reads stored replies for admitted work: one page of them, or the text of one that ended. */
export const readStoredReplies = Effect.fn("readStoredReplies")(function* (
  admission: Admission,
  request: ProjectReplyReadRequest,
  ports: ReplyPorts,
) {
  const answer = (fields: object): ProjectReplyReadResult =>
    decodeStrict(ProjectReplyReadResultSchema, { ...fields, request });
  if (admission.status === "refused") return answer(refused(admission.refusal));
  const target = admission.activation;
  const { projectId } = request;
  if (request.kind === "list") {
    const page = yield* readReplies(target, ports, (tx) =>
      readReplyPage(tx, { projectId, after: request.after }),
    );
    if (Result.isFailure(page)) return answer(storageFailure(page.failure));
    const { replies, more } = page.success;
    return answer({ status: "replies", replies: ports.replies.known(replies), more });
  }
  const { attemptId } = request;
  const stored = yield* readReplies(target, ports, (tx) =>
    readStoredReply(tx, { projectId, attemptId }),
  );
  if (Result.isFailure(stored)) return answer(storageFailure(stored.failure));
  const reply = stored.success;
  // A reply that is stored as started and runs nowhere has no text and no end to give.
  if (reply === undefined || reply.state === "started") return answer({ status: "unknown-reply" });
  const position = Math.min(request.position, reply.text.length);
  const text = textFrom(reply.text, position);
  const end =
    reply.state === "failed"
      ? { state: reply.state, code: reply.failureCode, unsaved: null }
      : { state: reply.state, unsaved: null };
  return answer({
    status: "text",
    attemptId,
    position,
    text,
    end: position + text.length === reply.text.length ? end : null,
  });
});

/** The text of a reply this process still holds; undefined sends the request to the storage. */
export const readHeldReply = Effect.fn("readHeldReply")(function* (
  request: ProjectReplyReadRequest,
  replies: ReplyOwner,
) {
  if (request.kind === "list") return undefined;
  const { projectId, attemptId } = request;
  const held = yield* replies.text(projectId, attemptId, request.position);
  if (held === undefined) return undefined;
  return decodeStrict(ProjectReplyReadResultSchema, {
    status: "text",
    request,
    attemptId,
    ...held,
  });
});

/** Asks a reply to stop. It is never refused: the reply may be ending because of a switch. */
export function stopReply(
  request: ProjectReplyStopRequest,
  replies: ReplyOwner,
): ProjectReplyStopResult {
  replies.stop(request.attemptId);
  return decodeStrict(ProjectReplyStopResultSchema, { status: "accepted", request });
}

/** Stores again the end of a reply for admitted work, or answers why not. */
export const saveReply = Effect.fn("saveReply")(function* (
  admission: Admission,
  request: ProjectReplySaveRequest,
  ports: ReplyPorts,
) {
  const answer = (fields: object): ProjectReplySaveResult =>
    decodeStrict(ProjectReplySaveResultSchema, { ...fields, request });
  if (admission.status === "refused") return answer(refused(admission.refusal));
  const target = admission.activation;
  if (target.access === "read-only") return answer(refused("read-only"));
  return answer(yield* ports.replies.save(target, request.attemptId));
});
