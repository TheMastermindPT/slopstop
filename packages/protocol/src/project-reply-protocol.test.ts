import { describe, expect, it } from "vitest";
import * as protocol from "./index.js";
import {
  ProjectReplyReadRequestSchema,
  ProjectReplyReadResultSchema,
  ProjectReplySaveRequestSchema,
  ProjectReplySaveResultSchema,
  ProjectReplyStartRequestSchema,
  ProjectReplyStartResultSchema,
  ProjectReplyStopRequestSchema,
  ProjectReplyStopResultSchema,
} from "./project-reply-protocol.js";
import { acceptsStrict } from "./schema-codec.js";

const id = (last: number) => `00000000-0000-4000-8000-0000000000${last}`;
const project = { projectId: id(10), activationId: id(11) };
const attemptId = id(12);
const startRequest = { ...project, attemptId, conversationMessageId: id(13) };
const listRequest = { ...project, kind: "list", after: null };
const textRequest = { ...project, kind: "text", attemptId, position: 3 };
const attemptRequest = { ...project, attemptId };
const maximumText = 256 * 1024;

const reply = {
  attemptId,
  conversationMessageId: id(13),
  attemptNumber: 1,
  olderOmitted: false,
  text: "Hel",
  whole: true,
  state: { state: "running" },
};
const ended = { state: "complete", unsaved: null };

const accepts = [
  ["a start", ProjectReplyStartRequestSchema, startRequest],
  ["a list request", ProjectReplyReadRequestSchema, listRequest],
  [
    "a list request after an attempt",
    ProjectReplyReadRequestSchema,
    { ...listRequest, after: attemptId },
  ],
  ["a text request", ProjectReplyReadRequestSchema, textRequest],
  ["a stop", ProjectReplyStopRequestSchema, attemptRequest],
  ["a save again", ProjectReplySaveRequestSchema, attemptRequest],
  [
    "a started reply",
    ProjectReplyStartResultSchema,
    { status: "started", request: startRequest, olderOmitted: true },
  ],
  ...[
    "not-last-message",
    "reply-running",
    "reply-not-saved",
    "unknown-message",
    "attempt-reused",
  ].map(
    (reason) =>
      [
        `a start refused: ${reason}`,
        ProjectReplyStartResultSchema,
        { status: "refused", request: startRequest, reason },
      ] as const,
  ),
  [
    "a start that was not confirmed",
    ProjectReplyStartResultSchema,
    {
      status: "uncertain",
      request: startRequest,
      diagnostic: protocol.projectReplyDiagnostics.startUnconfirmed,
    },
  ],
  ...[
    { state: "running" },
    { state: "unfinished" },
    ended,
    { state: "stopped", unsaved: null },
    { state: "failed", code: "session-lost", unsaved: null },
    { state: "failed", code: "session-lost", unsaved: { code: "X", retryable: true } },
  ].map(
    (state) =>
      [
        `a listed reply: ${JSON.stringify(state)}`,
        ProjectReplyReadResultSchema,
        { status: "replies", request: listRequest, replies: [{ ...reply, state }], more: false },
      ] as const,
  ),
  ...[null, ended, { state: "replaced" }].map(
    (end) =>
      [
        `text with the end ${JSON.stringify(end)}`,
        ProjectReplyReadResultSchema,
        { status: "text", request: textRequest, attemptId, position: 3, text: "lo", end },
      ] as const,
  ),
  [
    "text of the largest size",
    ProjectReplyReadResultSchema,
    {
      status: "text",
      request: textRequest,
      attemptId,
      position: 3,
      text: "é".repeat(maximumText / 2),
      end: null,
    },
  ],
  [
    "an unknown reply",
    ProjectReplyReadResultSchema,
    { status: "unknown-reply", request: textRequest },
  ],
  [
    "an accepted stop",
    ProjectReplyStopResultSchema,
    { status: "accepted", request: attemptRequest },
  ],
  ["a saved end", ProjectReplySaveResultSchema, { status: "saved", request: attemptRequest }],
  ["a replaced end", ProjectReplySaveResultSchema, { status: "replaced", request: attemptRequest }],
  [
    "an end that is still not saved",
    ProjectReplySaveResultSchema,
    {
      status: "not-saved",
      request: attemptRequest,
      unsaved: { code: "PROJECT_STORAGE_UNAVAILABLE", retryable: true },
    },
  ],
] as const;

const refuses = [
  ["a start with a path", ProjectReplyStartRequestSchema, { ...startRequest, path: "C:\\x" }],
  ["a text request at -1", ProjectReplyReadRequestSchema, { ...textRequest, position: -1 }],
  [
    "a list request with a position",
    ProjectReplyReadRequestSchema,
    { ...listRequest, position: 0 },
  ],
  [
    "an end that says it failed without a code",
    ProjectReplyReadResultSchema,
    {
      status: "text",
      request: textRequest,
      attemptId,
      position: 3,
      text: "",
      end: { state: "failed", unsaved: null },
    },
  ],
  [
    "a text over the largest size in bytes",
    ProjectReplyReadResultSchema,
    {
      status: "text",
      request: textRequest,
      attemptId,
      position: 3,
      text: "é".repeat(maximumText / 2 + 1),
      end: null,
    },
  ],
  [
    "a list that is too large only together",
    ProjectReplyReadResultSchema,
    {
      status: "replies",
      request: listRequest,
      replies: [
        { ...reply, text: "a".repeat(maximumText) },
        { ...reply, text: "b" },
      ],
      more: false,
    },
  ],
] as const;

describe("B22: the reply requests and answers, limited in size", () => {
  it.for(accepts)("accepts %s", ([, schema, value]) => {
    expect(acceptsStrict(schema, value)).toBe(true);
  });
  it.for(refuses)("refuses %s", ([, schema, value]) => {
    expect(acceptsStrict(schema, value)).toBe(false);
  });
});

it("B6: every shared failure of a conversation is an answer to a start", () => {
  const rows = protocol.projectConversationDiagnostics;
  for (const [status, diagnostic] of [
    ["inactive", rows.inactive],
    ["project-mismatch", rows.projectMismatch],
    ["stale-activation", rows.staleActivation],
    ["coordinator-unavailable", rows.coordinatorUnavailable],
    ["unavailable", rows.storageUnavailable],
    ["unavailable", rows.connectionLost],
    ["broken", rows.storageBroken],
    ["read-only", rows.readOnly],
    ["writer-unavailable", rows.writerUnavailable],
    ["stale-writer", rows.staleWriter],
  ] as const)
    expect(
      acceptsStrict(ProjectReplyStartResultSchema, { status, request: startRequest, diagnostic }),
    ).toBe(true);
});

it("B2: each reply message travels in its envelope, and its answer is a result event", () => {
  const command = { messageId: id(20), sentAt: "2027-01-01T12:00:00.000Z" };
  const event = { ...command, sequence: 1, causationId: id(20) };
  const messages = [
    [
      protocol.createProjectReplyStartCommand(command, startRequest as never),
      protocol.createProjectReplyStartResultEvent(
        event as never,
        {
          status: "refused",
          request: startRequest,
          reason: "reply-running",
        } as never,
      ),
    ],
    [
      protocol.createProjectReplyReadCommand(command, textRequest as never),
      protocol.createProjectReplyReadResultEvent(
        event as never,
        {
          status: "unknown-reply",
          request: textRequest,
        } as never,
      ),
    ],
    [
      protocol.createProjectReplyStopCommand(command, attemptRequest as never),
      protocol.createProjectReplyStopResultEvent(
        event as never,
        {
          status: "accepted",
          request: attemptRequest,
        } as never,
      ),
    ],
    [
      protocol.createProjectReplySaveCommand(command, attemptRequest as never),
      protocol.createProjectReplySaveResultEvent(
        event as never,
        {
          status: "saved",
          request: attemptRequest,
        } as never,
      ),
    ],
  ] as const;
  expect(
    messages.map(([sent, answer]) => [Reflect.get(sent, "command"), Reflect.get(answer, "event")]),
  ).toEqual(
    ["start", "read", "stop", "save"].map((name) => [
      `project.reply.${name}`,
      `project.reply.${name}.result`,
    ]),
  );
  for (const [sent, answer] of messages) {
    expect(protocol.parseDesktopMessage(sent)).toMatchObject({ ok: true });
    expect(protocol.parseHarnessMessage(answer)).toMatchObject({ ok: true });
  }
});

it("the reply messages are version 12 of the protocol; version 11 is not supported", () => {
  expect(protocol.protocolVersion).toBe(12);
});
