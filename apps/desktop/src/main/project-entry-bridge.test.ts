import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { inspect } from "node:util";
import {
  CanonicalProjectActivationRequestSchema,
  CanonicalProjectActivationResultSchema,
  CanonicalProjectSwitchRequestSchema,
  CanonicalProjectSwitchResultSchema,
  createProjectActivateResultEvent,
  createProjectConversationReadResultEvent,
  createProjectConversationSaveResultEvent,
  createProjectListResultEvent,
  createProjectRegistrationResultEvent,
  createProjectReplyReadResultEvent,
  createProjectReplySaveResultEvent,
  createProjectReplyStartResultEvent,
  createProjectReplyStopResultEvent,
  createProjectSwitchResultEvent,
  createProjectUpgradeResultEvent,
  createRequestFailureEvent,
  type DesktopMessage,
  decodeStrict,
  type HarnessFailureCode,
  harnessFailureMessages,
  harnessFailureRows,
  ProjectConversationReadRequestSchema,
  ProjectConversationReadResultSchema,
  ProjectConversationSaveRequestSchema,
  ProjectConversationSaveResultSchema,
  ProjectRegistrationRequestSchema,
  ProjectRegistrationResultSchema,
  ProjectReplyReadRequestSchema,
  ProjectReplyStartRequestSchema,
  ProjectReplyStopRequestSchema,
  ProjectUpgradeRequestSchema,
  type ProjectUpgradeResult,
  ProjectUpgradeResultSchema,
  projectAvailabilityMessages,
  projectConversationDiagnostics,
  projectReplyDiagnostics,
  projectUpgradeDiagnostics,
} from "@slopstop/protocol";
import { expect, it } from "vitest";
import { upgradeResultForRow } from "../shared/upgrade-result-fixtures.js";
import { createHarnessBridges } from "./harness-bridges.js";
import { HarnessSession } from "./harness-session.js";
import {
  flushMicrotasks,
  listReply,
  messageId,
  ScriptedHarnessSession,
  systemFailure,
  undecodableReply,
  watch,
} from "./harness-session-test-peers.js";
import {
  readConversationFailure,
  saveConversationFailure,
} from "./project-conversation-failure.js";
import type { ProjectEntryBridge } from "./project-entry-bridge.js";
import { projectUpgradeFailure } from "./project-upgrade-failure.js";

const now = () => "2026-10-03T12:00:00.000Z";

class Port extends EventEmitter {
  sent: DesktopMessage[] = [];
  postFails = false;
  start() {}
  close() {}
  postMessage(message: DesktopMessage) {
    if (this.postFails) throw new Error("Port closed");
    this.sent.push(message);
  }
  metadata() {
    const command = this.sent.at(-1);
    if (command === undefined) throw new Error("No pending command");
    return { messageId: randomUUID(), sentAt: now(), sequence: 1, causationId: command.messageId };
  }
  failLast(code: HarnessFailureCode, message: string) {
    this.emit("message", {
      data: createRequestFailureEvent(this.metadata(), { code, message, retryable: true }),
    });
  }
}

function setup(createId: () => string = randomUUID) {
  const session = new HarnessSession();
  const port = new Port();
  session.attach(port);
  const { projectEntry: bridge, release } = createHarnessBridges({ session, createId, now });
  return { session, port, bridge, release };
}

it("returns a real list response and does not confuse disconnect with an empty installation", async () => {
  const { session, port, bridge } = setup();
  const listed = bridge.list();
  port.emit("message", {
    data: createProjectListResultEvent(port.metadata(), {
      status: "listed",
      projects: [],
      hiddenCount: 0,
    }),
  });
  expect(await listed).toEqual({ status: "listed", projects: [], hiddenCount: 0 });
  const pending = bridge.list();
  session.detach();
  expect(await pending).toEqual({ status: "broken", code: "PROJECT_LIST_TRANSPORT_FAILED" });
  bridge.stop();
});

it("settles pending work on malformed input and rejects calls after stop", async () => {
  const { port, bridge } = setup();
  const pending = bridge.list();
  port.emit("message", { data: { event: "project.list.result", payload: [] } });
  expect(await pending).toMatchObject({ status: "broken" });
  bridge.stop();
  expect(await bridge.list()).toMatchObject({ status: "broken" });
});

const upgradeRequest = decodeStrict(ProjectUpgradeRequestSchema, { projectId: randomUUID() });
const otherRequest = decodeStrict(ProjectUpgradeRequestSchema, { projectId: randomUUID() });
const rows = projectUpgradeDiagnostics;
const protocolInvalid = {
  status: "broken",
  request: upgradeRequest,
  diagnostic: rows.protocolMessageInvalid,
};
const connectionLost = {
  status: "unavailable",
  request: upgradeRequest,
  diagnostic: rows.connectionLost,
};
const notRequired = { status: "not-required", request: upgradeRequest } as const;

const echoedResults: ReadonlyArray<readonly [string, ProjectUpgradeResult]> = [
  [
    "upgraded",
    decodeStrict(ProjectUpgradeResultSchema, {
      status: "upgraded",
      request: upgradeRequest,
      sourceGenerationId: randomUUID(),
      generationId: randomUUID(),
      upgradeId: randomUUID(),
    }),
  ],
  ["not-required", notRequired],
  ["not-registered", { status: "not-registered", request: upgradeRequest }],
  ...Object.entries(rows).map(
    ([key, row]) => [key, upgradeResultForRow(upgradeRequest, row)] as const,
  ),
];

it.for(echoedResults)(
  "answers every upgrade reply with one strict result: echoes %s",
  async ([, result]) => {
    const { port, bridge } = setup();
    const answer = bridge.upgrade(upgradeRequest);
    expect(port.sent).toEqual([
      expect.objectContaining({ command: "project.upgrade", payload: upgradeRequest }),
    ]);
    port.emit("message", { data: createProjectUpgradeResultEvent(port.metadata(), result) });
    expect(await answer).toEqual(result);
    bridge.stop();
  },
);

type Fixture = ReturnType<typeof setup>;
type UpgradeFault = readonly [string, object, (fixture: Fixture) => Promise<ProjectUpgradeResult>];

const faults: ReadonlyArray<UpgradeFault> = [
  [
    "a reply for another Project",
    protocolInvalid,
    ({ port, bridge }) => {
      const answer = bridge.upgrade(upgradeRequest);
      port.emit("message", {
        data: createProjectUpgradeResultEvent(port.metadata(), {
          status: "not-required",
          request: otherRequest,
        }),
      });
      return answer;
    },
  ],
  [
    "an activation result for the upgrade",
    protocolInvalid,
    ({ port, bridge }) => {
      const answer = bridge.upgrade(upgradeRequest);
      port.emit("message", {
        data: createProjectActivateResultEvent(port.metadata(), {
          status: "not-registered",
          request: upgradeRequest,
        }),
      });
      return answer;
    },
  ],
  [
    "a session protocol error",
    protocolInvalid,
    ({ port, bridge }) => {
      const answer = bridge.upgrade(upgradeRequest);
      port.emit("message", { data: { event: "project.upgrade.result", payload: [] } });
      return answer;
    },
  ],
  [
    "a lost connection while pending",
    connectionLost,
    ({ session, bridge }) => {
      const answer = bridge.upgrade(upgradeRequest);
      session.detach();
      return answer;
    },
  ],
  [
    "a call after the connection was lost",
    connectionLost,
    ({ session, bridge }) => {
      session.detach();
      return bridge.upgrade(upgradeRequest);
    },
  ],
  [
    "a send that fails",
    connectionLost,
    ({ port, bridge }) => {
      port.postFails = true;
      return bridge.upgrade(upgradeRequest);
    },
  ],
  [
    "a stop while pending",
    connectionLost,
    ({ bridge }) => {
      const answer = bridge.upgrade(upgradeRequest);
      bridge.stop();
      return answer;
    },
  ],
  [
    "a call after stop",
    connectionLost,
    ({ bridge }) => {
      bridge.stop();
      return bridge.upgrade(upgradeRequest);
    },
  ],
];

it.for(faults)(
  "answers every upgrade reply with one strict result: %s",
  async ([, expected, act]) => {
    const fixture = setup();
    expect(await act(fixture)).toEqual(expected);
    fixture.bridge.stop();
  },
);

it("answers every upgrade reply with one strict result: an invalid message id", async () => {
  const { port, bridge } = setup(() => "not-a-uuid");
  expect(await bridge.upgrade(upgradeRequest)).toEqual(protocolInvalid);
  expect(port.sent).toEqual([]);
  bridge.stop();
});

it("answers every upgrade reply with one strict result: a repeated message id", async () => {
  const id = randomUUID();
  const { port, bridge } = setup(() => id);
  const first = bridge.upgrade(upgradeRequest);
  expect(await bridge.upgrade(upgradeRequest)).toEqual(protocolInvalid);
  expect(port.sent).toHaveLength(1);
  port.emit("message", { data: createProjectUpgradeResultEvent(port.metadata(), notRequired) });
  expect(await first).toEqual(notRequired);
  bridge.stop();
});

const harnessRows: ReadonlyArray<readonly [HarnessFailureCode, object]> = [
  ["HARNESS_INTERNAL_FAILURE", rows.harnessInternalFailure],
  ["PROTOCOL_MESSAGE_INVALID", rows.protocolMessageInvalid],
  ["PROTOCOL_VERSION_UNSUPPORTED", rows.protocolVersionUnsupported],
];

it.for(harnessRows)(
  "answers every upgrade reply with one strict result: request.failure %s",
  async ([code, row]) => {
    const { port, bridge } = setup();
    const answer = bridge.upgrade(upgradeRequest);
    port.failLast(code, `Not the protocol message: ${harnessFailureMessages[code]}`);
    expect(await answer).toEqual({ status: "broken", request: upgradeRequest, diagnostic: row });
    bridge.stop();
  },
);

it("answers every upgrade reply with one strict result: an invalid command at send", () => {
  expect(
    projectUpgradeFailure(upgradeRequest, {
      kind: "send",
      code: "HARNESS_SESSION_MESSAGE_INVALID",
    }),
  ).toEqual(protocolInvalid);
});

const entryProject = { projectId: upgradeRequest.projectId };
const otherProject = { projectId: otherRequest.projectId };
const sourceActivation = { projectId: randomUUID(), activationId: randomUUID() };
const coordinatorUnavailable = (retryable: boolean) => ({
  code: "PROJECT_COORDINATOR_UNAVAILABLE",
  message: projectAvailabilityMessages.connectionLost,
  retryable,
});

/** Activation and switch: request, result schema, reply event and coordinator-unavailable status. */
const entryOperations = {
  activate: {
    request: decodeStrict(CanonicalProjectActivationRequestSchema, entryProject),
    other: decodeStrict(CanonicalProjectActivationRequestSchema, otherProject),
    resultSchema: CanonicalProjectActivationResultSchema,
    event: "project.activate.result",
    unavailable: "unavailable",
    retryable: true,
  },
  switchProject: {
    request: decodeStrict(CanonicalProjectSwitchRequestSchema, {
      from: sourceActivation,
      to: entryProject,
    }),
    other: decodeStrict(CanonicalProjectSwitchRequestSchema, {
      from: sourceActivation,
      to: otherProject,
    }),
    resultSchema: CanonicalProjectSwitchResultSchema,
    event: "project.switch.result",
    unavailable: "coordinator-unavailable",
    retryable: false,
  },
} as const;
type EntryOperation = keyof typeof entryOperations;
const entryOperationNames = ["activate", "switchProject"] as const satisfies EntryOperation[];

function unavailableAnswer(operation: EntryOperation, request: object) {
  const { unavailable, retryable } = entryOperations[operation];
  return { status: unavailable, request, diagnostic: coordinatorUnavailable(retryable) };
}

function entryCall(bridge: ProjectEntryBridge, operation: EntryOperation): Promise<unknown> {
  return operation === "activate"
    ? bridge.activate(entryOperations.activate.request)
    : bridge.switchProject(entryOperations.switchProject.request);
}

/** The reply for another Project, a decodable answer whose echo does not match. */
function foreignEntryReply(port: Port, operation: EntryOperation) {
  const metadata = port.metadata();
  return operation === "activate"
    ? createProjectActivateResultEvent(
        metadata,
        decodeStrict(
          CanonicalProjectActivationResultSchema,
          unavailableAnswer(operation, entryOperations.activate.other),
        ),
      )
    : createProjectSwitchResultEvent(
        metadata,
        decodeStrict(
          CanonicalProjectSwitchResultSchema,
          unavailableAnswer(operation, entryOperations.switchProject.other),
        ),
      );
}

type EntryAct = (fixture: Fixture, operation: EntryOperation) => Promise<unknown>;

const brokenFaults: ReadonlyArray<readonly [string, HarnessFailureCode, EntryAct]> = [
  ...harnessRows.map(
    ([code]) =>
      [
        `request.failure ${code}`,
        code,
        (fixture, operation) => {
          const answer = entryCall(fixture.bridge, operation);
          fixture.port.failLast(code, `Not the protocol message: ${harnessFailureMessages[code]}`);
          return answer;
        },
      ] as const satisfies readonly [string, HarnessFailureCode, EntryAct],
  ),
  [
    "a session protocol error",
    "PROTOCOL_MESSAGE_INVALID",
    (fixture, operation) => {
      const answer = entryCall(fixture.bridge, operation);
      const { event } = entryOperations[operation];
      fixture.port.emit("message", { data: { event, payload: [] } });
      return answer;
    },
  ],
  [
    "a wrong-event reply",
    "PROTOCOL_MESSAGE_INVALID",
    (fixture, operation) => {
      const answer = entryCall(fixture.bridge, operation);
      fixture.port.emit("message", {
        data: createProjectUpgradeResultEvent(fixture.port.metadata(), notRequired),
      });
      return answer;
    },
  ],
  [
    "a reply for another Project",
    "PROTOCOL_MESSAGE_INVALID",
    (fixture, operation) => {
      const answer = entryCall(fixture.bridge, operation);
      fixture.port.emit("message", { data: foreignEntryReply(fixture.port, operation) });
      return answer;
    },
  ],
];

/** The whole broken answer, checked again through the result schema the preload decodes with. */
function expectBroken(answer: unknown, operation: EntryOperation, code: HarnessFailureCode) {
  const { request, resultSchema } = entryOperations[operation];
  expect(answer).toEqual({ status: "broken", request, diagnostic: harnessFailureRows[code] });
  expect(decodeStrict(resultSchema, answer)).toEqual(answer);
}

it.for(
  entryOperationNames.flatMap((operation) =>
    brokenFaults.map(([name, code, act]) => [operation, name, code, act] as const),
  ),
)("answers a broken %s with its harness row: %s", async ([operation, , code, act]) => {
  const fixture = setup();
  expectBroken(await act(fixture, operation), operation, code);
  fixture.bridge.stop();
});

it.for(entryOperationNames)(
  "answers a broken %s with its harness row: an invalid local message id",
  async (operation) => {
    const fixture = setup(() => "not-a-uuid");
    expectBroken(await entryCall(fixture.bridge, operation), operation, "PROTOCOL_MESSAGE_INVALID");
    expect(fixture.port.sent).toEqual([]);
    fixture.bridge.stop();
  },
);

it.for(entryOperationNames)(
  "answers a broken %s with its harness row: a send refused as an invalid message",
  async (operation) => {
    const session = new ScriptedHarnessSession();
    session.sendResult = { ok: false, error: { code: "HARNESS_SESSION_MESSAGE_INVALID" } };
    const { projectEntry: bridge } = createHarnessBridges({ session, createId: randomUUID, now });
    expectBroken(await entryCall(bridge, operation), operation, "PROTOCOL_MESSAGE_INVALID");
    bridge.stop();
  },
);

const keptFaults: ReadonlyArray<readonly [string, EntryAct]> = [
  [
    "a call after stop",
    (fixture, operation) => {
      fixture.bridge.stop();
      return entryCall(fixture.bridge, operation);
    },
  ],
  [
    "a send that fails",
    (fixture, operation) => {
      fixture.port.postFails = true;
      return entryCall(fixture.bridge, operation);
    },
  ],
  [
    "a lost connection while pending",
    (fixture, operation) => {
      const answer = entryCall(fixture.bridge, operation);
      fixture.session.detach();
      return answer;
    },
  ],
  [
    "a stop while pending",
    (fixture, operation) => {
      const answer = entryCall(fixture.bridge, operation);
      fixture.bridge.stop();
      return answer;
    },
  ],
];

it.for(
  entryOperationNames.flatMap((operation) =>
    keptFaults.map(([name, act]) => [operation, name, act] as const),
  ),
)("keeps a %s unavailable when it was not sent or was lost: %s", async ([operation, , act]) => {
  const fixture = setup();
  const answer = await act(fixture, operation);
  expect(answer).toEqual(unavailableAnswer(operation, entryOperations[operation].request));
  fixture.bridge.stop();
});

it("keeps list and registration transport results unchanged on request.failure", async () => {
  const { port, bridge } = setup();
  const listed = bridge.list();
  port.failLast("HARNESS_INTERNAL_FAILURE", "Harness failed while handling a message.");
  expect(await listed).toEqual({ status: "broken", code: "PROJECT_LIST_TRANSPORT_FAILED" });
  const registered = bridge.register({ step: "select-repository", directory: "C:/repo" });
  port.failLast("HARNESS_INTERNAL_FAILURE", "Harness failed while handling a message.");
  expect(await registered).toEqual({
    status: "broken",
    code: "PROJECT_REGISTRATION_TRANSPORT_FAILED",
  });
  bridge.stop();
});

const conversationRows = projectConversationDiagnostics;
const activation = { projectId: randomUUID(), activationId: randomUUID() };
const readRequest = decodeStrict(ProjectConversationReadRequestSchema, {
  ...activation,
  after: null,
});
const saveRequest = decodeStrict(ProjectConversationSaveRequestSchema, {
  ...activation,
  saveId: randomUUID(),
  expectedRevision: 0,
  text: "Hello",
});

/** Every shared failure a read or a save can answer, as a (status, row) pair. */
const sharedRows = [
  ["inactive", conversationRows.inactive],
  ["project-mismatch", conversationRows.projectMismatch],
  ["stale-activation", conversationRows.staleActivation],
  ["coordinator-unavailable", conversationRows.coordinatorUnavailable],
  ["unavailable", conversationRows.storageUnavailable],
  ["unavailable", conversationRows.connectionLost],
  ["broken", conversationRows.storageBroken],
  ["broken", conversationRows.harnessInternalFailure],
  ["broken", conversationRows.protocolMessageInvalid],
  ["broken", conversationRows.protocolVersionUnsupported],
] as const;
const saveOnlyRows = [
  ["rejected", conversationRows.saveIdReused],
  ["uncertain", conversationRows.saveUnconfirmed],
  ["read-only", conversationRows.readOnly],
  ["writer-unavailable", conversationRows.writerUnavailable],
  ["stale-writer", conversationRows.staleWriter],
] as const;

const savedMessage = {
  conversationMessageId: randomUUID(),
  cursor: 1,
  author: "user",
  text: "Hello",
  savedAt: now(),
} as const;
const readResults = [
  decodeStrict(ProjectConversationReadResultSchema, {
    status: "read",
    request: readRequest,
    conversation: null,
  }),
  decodeStrict(ProjectConversationReadResultSchema, {
    status: "read",
    request: readRequest,
    conversation: {
      conversationId: randomUUID(),
      branchId: randomUUID(),
      revision: 1,
      messages: [savedMessage],
      nextCursor: null,
    },
  }),
  ...sharedRows.map(([status, diagnostic]) =>
    decodeStrict(ProjectConversationReadResultSchema, { status, request: readRequest, diagnostic }),
  ),
];
const saveResults = [
  decodeStrict(ProjectConversationSaveResultSchema, {
    status: "saved",
    request: saveRequest,
    conversationMessageId: randomUUID(),
    cursor: 1,
    revision: 1,
    savedAt: now(),
    replayed: false,
  }),
  decodeStrict(ProjectConversationSaveResultSchema, {
    status: "conflict",
    request: saveRequest,
    currentRevision: 3,
  }),
  ...[...saveOnlyRows, ...sharedRows].map(([status, diagnostic]) =>
    decodeStrict(ProjectConversationSaveResultSchema, { status, request: saveRequest, diagnostic }),
  ),
];

it.for(readResults.map((result) => [result.status, result] as const))(
  "passes a %s read result through unchanged",
  async ([, result]) => {
    const { port, bridge } = setup();
    const answer = bridge.readConversation(readRequest);
    expect(port.sent).toEqual([
      expect.objectContaining({ command: "project.conversation.read", payload: readRequest }),
    ]);
    port.emit("message", {
      data: createProjectConversationReadResultEvent(port.metadata(), result),
    });
    expect(await answer).toEqual(result);
    bridge.stop();
  },
);

it.for(saveResults.map((result) => [result.status, result] as const))(
  "passes a %s save result through unchanged",
  async ([, result]) => {
    const { port, bridge } = setup();
    const answer = bridge.saveConversationMessage(saveRequest);
    expect(port.sent).toEqual([
      expect.objectContaining({ command: "project.conversation.save", payload: saveRequest }),
    ]);
    port.emit("message", {
      data: createProjectConversationSaveResultEvent(port.metadata(), result),
    });
    expect(await answer).toEqual(result);
    bridge.stop();
  },
);

type Operation = "read" | "save";
type ConversationCall = (fixture: Fixture) => Promise<unknown>;
const conversationCalls: Readonly<Record<Operation, ConversationCall>> = {
  read: ({ bridge }) => bridge.readConversation(readRequest),
  save: ({ bridge }) => bridge.saveConversationMessage(saveRequest),
};
const conversationRequests = { read: readRequest, save: saveRequest } as const;
const operations = ["read", "save"] as const;

/** A decodable reply for the right command, but echoing another activation. */
function foreignReply(fixture: Fixture, operation: Operation) {
  const activationId = randomUUID();
  return operation === "read"
    ? createProjectConversationReadResultEvent(fixture.port.metadata(), {
        status: "read",
        request: decodeStrict(ProjectConversationReadRequestSchema, {
          ...readRequest,
          activationId,
        }),
        conversation: null,
      })
    : createProjectConversationSaveResultEvent(fixture.port.metadata(), {
        status: "conflict",
        request: decodeStrict(ProjectConversationSaveRequestSchema, {
          ...saveRequest,
          activationId,
        }),
        currentRevision: 0,
      });
}

/** One fault, acted on a fixture around the operation's call. */
type ConversationFault = readonly [
  string,
  Readonly<Record<Operation, object>>,
  (fixture: Fixture, operation: Operation) => Promise<unknown>,
];
const lost = { status: "unavailable", diagnostic: conversationRows.connectionLost };
const invalid = { status: "broken", diagnostic: conversationRows.protocolMessageInvalid };
const unconfirmed = { status: "uncertain", diagnostic: conversationRows.saveUnconfirmed };

const conversationFaults: ReadonlyArray<ConversationFault> = [
  [
    "a reply with the wrong event",
    { read: invalid, save: invalid },
    (fixture, operation) => {
      const answer = conversationCalls[operation](fixture);
      fixture.port.emit("message", {
        data: createProjectUpgradeResultEvent(fixture.port.metadata(), notRequired),
      });
      return answer;
    },
  ],
  [
    "a reply for another activation",
    { read: invalid, save: invalid },
    (fixture, operation) => {
      const answer = conversationCalls[operation](fixture);
      fixture.port.emit("message", { data: foreignReply(fixture, operation) });
      return answer;
    },
  ],
  [
    "a malformed reply while pending",
    { read: invalid, save: unconfirmed },
    (fixture, operation) => {
      const answer = conversationCalls[operation](fixture);
      fixture.port.emit("message", { data: { event: "project.conversation.read.result" } });
      return answer;
    },
  ],
  [
    "a lost connection while pending",
    { read: lost, save: unconfirmed },
    (fixture, operation) => {
      const answer = conversationCalls[operation](fixture);
      fixture.session.detach();
      return answer;
    },
  ],
  [
    "a stop while pending",
    { read: lost, save: unconfirmed },
    (fixture, operation) => {
      const answer = conversationCalls[operation](fixture);
      fixture.bridge.stop();
      return answer;
    },
  ],
  [
    "a call after stop",
    { read: lost, save: lost },
    (fixture, operation) => {
      fixture.bridge.stop();
      return conversationCalls[operation](fixture);
    },
  ],
  [
    "a call after the connection was lost",
    { read: lost, save: lost },
    (fixture, operation) => {
      fixture.session.detach();
      return conversationCalls[operation](fixture);
    },
  ],
  [
    "a send that fails",
    { read: lost, save: lost },
    (fixture, operation) => {
      fixture.port.postFails = true;
      return conversationCalls[operation](fixture);
    },
  ],
];

it.for(
  conversationFaults.flatMap(([label, expected, act]) =>
    operations.map((operation) => [operation, label, expected, act] as const),
  ),
)("answers a conversation %s with one strict result: %s", async ([operation, , expected, act]) => {
  const fixture = setup();
  expect(await act(fixture, operation)).toEqual({
    ...expected[operation],
    request: conversationRequests[operation],
  });
  fixture.bridge.stop();
});

it.for(
  harnessRows.flatMap(([code, row]) =>
    operations.map((operation) => [operation, code, row] as const),
  ),
)("answers a conversation %s request.failure %s as broken", async ([operation, code, row]) => {
  const fixture = setup();
  const answer = conversationCalls[operation](fixture);
  fixture.port.failLast(code, `Not the protocol message: ${harnessFailureMessages[code]}`);
  expect(await answer).toEqual({
    status: "broken",
    request: conversationRequests[operation],
    diagnostic: row,
  });
  fixture.bridge.stop();
});

it.for(operations)(
  "answers a conversation %s with an invalid or a repeated message id as broken",
  async (operation) => {
    const expected = { ...invalid, request: conversationRequests[operation] };
    const invalidId = setup(() => "not-a-uuid");
    expect(await conversationCalls[operation](invalidId)).toEqual(expected);
    invalidId.bridge.stop();
    const id = randomUUID();
    const repeated = setup(() => id);
    void conversationCalls[operation](repeated);
    expect(await conversationCalls[operation](repeated)).toEqual(expected);
    repeated.bridge.stop();
  },
);

it("maps a send refused as an invalid message to broken for both operations", () => {
  const fault = { kind: "send", code: "HARNESS_SESSION_MESSAGE_INVALID" } as const;
  expect(readConversationFailure(readRequest, fault)).toEqual({ ...invalid, request: readRequest });
  expect(saveConversationFailure(saveRequest, fault)).toEqual({ ...invalid, request: saveRequest });
});

const replyAttempt = { ...readRequest, attemptId: randomUUID() };
const attemptRequest = {
  projectId: replyAttempt.projectId,
  activationId: replyAttempt.activationId,
  attemptId: replyAttempt.attemptId,
};
const startRequest = decodeStrict(ProjectReplyStartRequestSchema, {
  ...attemptRequest,
  conversationMessageId: randomUUID(),
});
const textRequest = decodeStrict(ProjectReplyReadRequestSchema, {
  ...attemptRequest,
  kind: "text",
  position: 3,
});
const stopRequest = decodeStrict(ProjectReplyStopRequestSchema, attemptRequest);
const startUnconfirmed = {
  status: "uncertain",
  diagnostic: projectReplyDiagnostics.startUnconfirmed,
};

/** Each reply request: its command, one answer of the harness, and what a lost one answers. */
const replyRows = [
  {
    name: "start",
    request: startRequest,
    call: ({ bridge }: Fixture) => bridge.startReply(startRequest),
    answer: (port: Port) =>
      createProjectReplyStartResultEvent(port.metadata(), {
        status: "started",
        request: startRequest,
        olderOmitted: true,
      }),
    result: { status: "started", request: startRequest, olderOmitted: true },
    lostPending: startUnconfirmed,
    malformed: startUnconfirmed,
  },
  {
    name: "read",
    request: textRequest,
    call: ({ bridge }: Fixture) => bridge.readReplies(textRequest),
    answer: (port: Port) =>
      createProjectReplyReadResultEvent(port.metadata(), {
        status: "unknown-reply",
        request: textRequest,
      }),
    result: { status: "unknown-reply", request: textRequest },
    lostPending: lost,
    malformed: invalid,
  },
  {
    name: "stop",
    request: stopRequest,
    call: ({ bridge }: Fixture) => bridge.stopReply(stopRequest),
    answer: (port: Port) =>
      createProjectReplyStopResultEvent(port.metadata(), {
        status: "accepted",
        request: stopRequest,
      }),
    result: { status: "accepted", request: stopRequest },
    lostPending: lost,
    malformed: invalid,
  },
  {
    name: "save",
    request: stopRequest,
    call: ({ bridge }: Fixture) => bridge.saveReply(stopRequest),
    answer: (port: Port) =>
      createProjectReplySaveResultEvent(port.metadata(), {
        status: "saved",
        request: stopRequest,
      }),
    result: { status: "saved", request: stopRequest },
    lostPending: lost,
    malformed: invalid,
  },
] as const;

it.each(replyRows)(
  "B21: a reply $name passes its answer and never waits for a lost one",
  async (row) => {
    const answered = setup();
    const passed = row.call(answered);
    expect(answered.port.sent).toEqual([
      expect.objectContaining({ command: `project.reply.${row.name}`, payload: row.request }),
    ]);
    answered.port.emit("message", { data: row.answer(answered.port) });
    expect(await passed).toEqual(row.result);
    answered.bridge.stop();

    const dropped = setup();
    const pending = row.call(dropped);
    dropped.session.detach();
    expect(await pending).toEqual({ ...row.lostPending, request: row.request });
    // Nothing was sent after the connection was lost, so nothing is uncertain.
    expect(await row.call(dropped)).toEqual({ ...lost, request: row.request });

    const garbled = setup();
    const unreadable = row.call(garbled);
    garbled.port.emit("message", { data: { event: `project.reply.${row.name}.result` } });
    expect(await unreadable).toEqual({ ...row.malformed, request: row.request });

    const failed = setup();
    const internal = row.call(failed);
    failed.port.failLast("HARNESS_INTERNAL_FAILURE", "private");
    expect(await internal).toEqual({
      status: "broken",
      request: row.request,
      diagnostic: harnessFailureRows.HARNESS_INTERNAL_FAILURE,
    });
  },
);

/** A project-entry bridge over the scripted session (s7 rows). */
function scripted() {
  const session = new ScriptedHarnessSession();
  let next = 100;
  const { projectEntry: bridge, release } = createHarnessBridges({
    session,
    createId: () => messageId(next++),
    now,
  });
  return { session, bridge, release };
}

const s7Activation = { projectId: randomUUID(), activationId: randomUUID() };
const s7Read = decodeStrict(ProjectConversationReadRequestSchema, { ...s7Activation, after: null });
const s7Save = decodeStrict(ProjectConversationSaveRequestSchema, {
  ...s7Activation,
  saveId: randomUUID(),
  expectedRevision: 0,
  text: "Hello",
});
const s7Upgrade = decodeStrict(ProjectUpgradeRequestSchema, { projectId: s7Activation.projectId });
const s7Activate = decodeStrict(CanonicalProjectActivationRequestSchema, {
  projectId: s7Activation.projectId,
});
const s7Switch = decodeStrict(CanonicalProjectSwitchRequestSchema, {
  from: s7Activation,
  to: { projectId: s7Activation.projectId },
});
const readLost = {
  status: "unavailable",
  request: s7Read,
  diagnostic: projectConversationDiagnostics.connectionLost,
};
const readInvalid = {
  status: "broken",
  request: s7Read,
  diagnostic: projectConversationDiagnostics.protocolMessageInvalid,
};
const saveUncertain = {
  status: "uncertain",
  request: s7Save,
  diagnostic: projectConversationDiagnostics.saveUnconfirmed,
};
const listBroken = { status: "broken", code: "PROJECT_LIST_TRANSPORT_FAILED" };

it("answers its own envelope when send throws", async () => {
  const { session, bridge } = scripted();
  session.sendError = new Error("private send failure");
  await expect(bridge.list()).resolves.toEqual(listBroken);
  await expect(bridge.readConversation(s7Read)).resolves.toEqual(readLost);
});

it.each([{ case: "uncorrelated result" }, { case: "system failure" }] as const)(
  "fails all pending work as protocol on $case",
  async ({ case: failure }) => {
    const { session, bridge } = scripted();
    const read = watch(bridge.readConversation(s7Read));
    const save = watch(bridge.saveConversationMessage(s7Save));
    const list = watch(bridge.list());
    session.message(
      failure === "system failure"
        ? systemFailure("Harness failed pending work.")
        : listReply(null),
    );
    await flushMicrotasks();
    expect([read.settled, save.settled, list.settled]).toEqual([true, true, true]);
    expect(read.value).toEqual(readInvalid);
    expect(save.value).toEqual(saveUncertain);
    expect(list.value).toEqual(listBroken);
  },
);

it.each([
  {
    operation: "read",
    start: (bridge: ReturnType<typeof scripted>["bridge"]) => bridge.readConversation(s7Read),
    event: "project.conversation.read.result",
    expected: readInvalid,
  },
  {
    operation: "save",
    start: (bridge: ReturnType<typeof scripted>["bridge"]) =>
      bridge.saveConversationMessage(s7Save),
    event: "project.conversation.save.result",
    expected: saveUncertain,
  },
  {
    operation: "list",
    start: (bridge: ReturnType<typeof scripted>["bridge"]) => bridge.list(),
    event: "project.list.result",
    expected: listBroken,
  },
] as const)("settles an undecodable reply as protocol: $operation", async (row) => {
  const { session, bridge } = scripted();
  const target = row.start(bridge);
  const targetId = session.lastId();
  const other = bridge.list();
  const otherId = session.lastId();
  expect(() => session.message(undecodableReply(row.event, targetId))).not.toThrow();
  await expect(target).resolves.toEqual(row.expected);
  session.message(listReply(otherId));
  await expect(other).resolves.toEqual({ status: "listed", projects: [], hiddenCount: 0 });
});

it("settles pending work even when session unsubscribe throws", async () => {
  const { session, bridge, release } = scripted();
  session.failUnsubscribe = 1;
  const read = watch(bridge.readConversation(s7Read));
  const list = watch(bridge.list());
  expect(() => release()).toThrow(session.unsubscribeError as Error);
  await flushMicrotasks();
  expect([read.settled, list.settled]).toEqual([true, true]);
  expect(read.value).toEqual(readLost);
  expect(list.value).toEqual({ status: "unavailable", code: "PROJECT_LIST_UNAVAILABLE" });
  expect(() => release()).not.toThrow();
  expect(session.unsubscribeCalls).toBe(1);
});

it.each([
  {
    operation: "list",
    start: (bridge: ReturnType<typeof scripted>["bridge"]) => bridge.list(),
    expected: { status: "unavailable", code: "PROJECT_LIST_UNAVAILABLE" },
  },
  {
    operation: "registration",
    start: (bridge: ReturnType<typeof scripted>["bridge"]) =>
      bridge.register({ step: "prepare-git" }),
    expected: { status: "unavailable", code: "PROJECT_REGISTRATION_UNAVAILABLE" },
  },
  {
    operation: "read",
    start: (bridge: ReturnType<typeof scripted>["bridge"]) => bridge.readConversation(s7Read),
    expected: readLost,
  },
  {
    operation: "upgrade",
    start: (bridge: ReturnType<typeof scripted>["bridge"]) => bridge.upgrade(s7Upgrade),
    expected: {
      status: "unavailable",
      request: s7Upgrade,
      diagnostic: projectUpgradeDiagnostics.connectionLost,
    },
  },
  {
    operation: "activate",
    start: (bridge: ReturnType<typeof scripted>["bridge"]) => bridge.activate(s7Activate),
    expected: {
      status: "unavailable",
      request: s7Activate,
      diagnostic: {
        code: "PROJECT_COORDINATOR_UNAVAILABLE",
        message: projectAvailabilityMessages.connectionLost,
        retryable: true,
      },
    },
  },
  {
    operation: "switch",
    start: (bridge: ReturnType<typeof scripted>["bridge"]) => bridge.switchProject(s7Switch),
    expected: {
      status: "coordinator-unavailable",
      request: s7Switch,
      diagnostic: {
        code: "PROJECT_COORDINATOR_UNAVAILABLE",
        message: projectAvailabilityMessages.connectionLost,
        retryable: false,
      },
    },
  },
  {
    operation: "save",
    start: (bridge: ReturnType<typeof scripted>["bridge"]) =>
      bridge.saveConversationMessage(s7Save),
    expected: saveUncertain,
  },
] as const)("answers the closing envelope for work in flight at stop: $operation", async (row) => {
  const { bridge } = scripted();
  const pending = row.start(bridge);
  bridge.stop();
  await expect(pending).resolves.toEqual(row.expected);
});

const replyProject = decodeStrict(CanonicalProjectActivationRequestSchema, {
  projectId: randomUUID(),
});
const replySwitch = decodeStrict(CanonicalProjectSwitchRequestSchema, {
  from: { projectId: randomUUID(), activationId: randomUUID() },
  to: replyProject,
});
const replyActivated = decodeStrict(CanonicalProjectActivationResultSchema, {
  status: "not-registered",
  request: replyProject,
});
const replyRegistered = decodeStrict(ProjectRegistrationResultSchema, { status: "trust-recorded" });
const replySwitched = decodeStrict(CanonicalProjectSwitchResultSchema, {
  status: "target-result",
  request: replySwitch,
  target: replyActivated,
});
type ReplyMetadata = ReturnType<Port["metadata"]>;

it.each([
  {
    operation: "register",
    start: (bridge: ReturnType<typeof setup>["bridge"]) =>
      bridge.register({ step: "select-repository", directory: "C:/repo" }),
    result: replyRegistered,
    reply: (metadata: ReplyMetadata) =>
      createProjectRegistrationResultEvent(metadata, replyRegistered),
  },
  {
    operation: "activate",
    start: (bridge: ReturnType<typeof setup>["bridge"]) => bridge.activate(replyProject),
    result: replyActivated,
    reply: (metadata: ReplyMetadata) => createProjectActivateResultEvent(metadata, replyActivated),
  },
  {
    operation: "switch",
    start: (bridge: ReturnType<typeof setup>["bridge"]) => bridge.switchProject(replySwitch),
    result: replySwitched,
    reply: (metadata: ReplyMetadata) => createProjectSwitchResultEvent(metadata, replySwitched),
  },
] as const)("answers its own decoded reply: $operation", async (row) => {
  const { port, bridge } = setup();
  const pending = row.start(bridge);
  port.emit("message", { data: row.reply(port.metadata()) });
  await expect(pending).resolves.toEqual(row.result);
  bridge.stop();
});

/** A path-shaped marker: an invalid request must reject without quoting it. */
const invalidMarker = "C:/Users/someone/private-invalid-marker";

function withMarker<Request extends object>(request: Request, field: keyof Request): Request {
  const invalid = { ...request };
  Reflect.set(invalid, field, invalidMarker);
  return invalid;
}

const s7Register = decodeStrict(ProjectRegistrationRequestSchema, {
  step: "select-repository",
  directory: "C:/repo",
});
const invalidEntryCalls = {
  activate: (bridge: ProjectEntryBridge) => bridge.activate(withMarker(s7Activate, "projectId")),
  switchProject: (bridge: ProjectEntryBridge) => bridge.switchProject(withMarker(s7Switch, "to")),
  upgrade: (bridge: ProjectEntryBridge) => bridge.upgrade(withMarker(s7Upgrade, "projectId")),
  readConversation: (bridge: ProjectEntryBridge) =>
    bridge.readConversation(withMarker(s7Read, "projectId")),
  saveConversationMessage: (bridge: ProjectEntryBridge) =>
    bridge.saveConversationMessage(withMarker(s7Save, "saveId")),
  register: (bridge: ProjectEntryBridge) => bridge.register(withMarker(s7Register, "step")),
} as const;

const invalidEntryOperations = [
  "activate",
  "switchProject",
  "upgrade",
  "readConversation",
  "saveConversationMessage",
  "register",
] as const;

it.each(
  invalidEntryOperations.flatMap((operation) =>
    (["running", "stopped"] as const).map((state) => [operation, state] as const),
  ),
)("rejects an invalid %s request without throwing or sending: %s", async (operation, state) => {
  const { port, bridge } = setup();
  if (state === "stopped") bridge.stop();
  let pending: Promise<unknown> | undefined;
  expect(() => {
    pending = invalidEntryCalls[operation](bridge);
  }).not.toThrow();
  await expect(pending).rejects.toThrow(new Error("Invalid project-entry request."));
  expect(inspect(await pending?.catch((error: unknown) => error))).not.toContain(invalidMarker);
  expect(port.sent).toEqual([]);
});
