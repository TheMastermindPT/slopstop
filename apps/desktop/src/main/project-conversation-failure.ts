import {
  harnessFailureRows,
  type ProjectConversationReadRequest,
  type ProjectConversationReadResult,
  type ProjectConversationSaveRequest,
  type ProjectConversationSaveResult,
  type ProjectReplyStartRequest,
  type ProjectReplyStartResult,
  projectConversationDiagnostics,
  projectReplyDiagnostics,
} from "@slopstop/protocol";
import type { ProjectRequestFault } from "./harness-request-core.js";
import { faultMeaning } from "./request-fault-meaning.js";

const rows = projectConversationDiagnostics;

/**
 * A request that is safe to send again and got no decoded reply: a lost one is `unavailable`, a
 * malformed reply is `broken`. Reads are safe, and so are a stop and a second save of the same end.
 */
export function repeatableFailure<Request>(request: Request, fault: ProjectRequestFault) {
  const meaning = faultMeaning(fault);
  if (meaning.meaning === "harness")
    return { status: "broken", request, diagnostic: harnessFailureRows[meaning.code] } as const;
  if (meaning.meaning === "not-sent" || meaning.meaning === "sent-then-lost")
    return { status: "unavailable", request, diagnostic: rows.connectionLost } as const;
  return { status: "broken", request, diagnostic: rows.protocolMessageInvalid } as const;
}

/** A read that got no decoded reply. */
export function readConversationFailure(
  request: ProjectConversationReadRequest,
  fault: ProjectRequestFault,
): ProjectConversationReadResult {
  return repeatableFailure(request, fault);
}

/**
 * A write that got no decoded reply. Once sent, the harness may have committed it, so a lost
 * connection and a malformed reply are `uncertain`: the kept id lets a later press replay it
 * (G25, G27). A write never sent is `unavailable`.
 */
function writeFailure<Request, Row>(request: Request, fault: ProjectRequestFault, uncertain: Row) {
  const { meaning } = faultMeaning(fault);
  return meaning === "sent-then-lost" || meaning === "malformed-reply"
    ? ({ status: "uncertain", request, diagnostic: uncertain } as const)
    : repeatableFailure(request, fault);
}

/** A save that got no decoded reply; its `saveId` is kept. */
export function saveConversationFailure(
  request: ProjectConversationSaveRequest,
  fault: ProjectRequestFault,
): ProjectConversationSaveResult {
  return writeFailure(request, fault, rows.saveUnconfirmed);
}

/** A start of a reply that got no decoded reply; its `attemptId` is kept. */
export function startReplyFailure(
  request: ProjectReplyStartRequest,
  fault: ProjectRequestFault,
): ProjectReplyStartResult {
  return writeFailure(request, fault, projectReplyDiagnostics.startUnconfirmed);
}
