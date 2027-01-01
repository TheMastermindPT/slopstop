import {
  decodeStrict,
  HarnessStatusSchema,
  ProjectConversationReadResultSchema,
  ProjectConversationSaveResultSchema,
  ProjectReplyReadResultSchema,
  ProjectReplySaveResultSchema,
  ProjectReplyStartResultSchema,
  ProjectReplyStopResultSchema,
  ProjectUpgradeResultSchema,
  projectConversationDiagnostics,
  projectReplyDiagnostics,
  projectUpgradeDiagnostics,
  RetryHarnessResultSchema,
  WorkspaceIntentResultSchema,
  WorkspaceIntentSchema,
  WorkspaceNotificationSchema,
  WorkspaceQueryResultSchema,
  WorkspaceQuerySchema,
} from "@slopstop/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { desktopIpcChannels } from "../shared/desktop-api.js";

const electronMocks = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(),
  off: vi.fn(),
  on: vi.fn(),
}));

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: electronMocks.exposeInMainWorld },
  ipcRenderer: {
    invoke: electronMocks.invoke,
    off: electronMocks.off,
    on: electronMocks.on,
  },
}));

await import("./preload.js");

type ExposedApi = Readonly<{
  upgradeProject(request: unknown): Promise<unknown>;
  readConversation(request: unknown): Promise<unknown>;
  saveConversationMessage(request: unknown): Promise<unknown>;
  startReply(request: unknown): Promise<unknown>;
  readReplies(request: unknown): Promise<unknown>;
  stopReply(request: unknown): Promise<unknown>;
  saveReply(request: unknown): Promise<unknown>;
  getHarnessStatus(): Promise<unknown>;
  queryWorkspace(query: unknown): Promise<unknown>;
  retryHarness(): Promise<unknown>;
  submitWorkspaceIntent(intent: unknown): Promise<unknown>;
  subscribeHarnessStatus(listener: (status: unknown) => void): () => void;
  subscribeWorkspaceNotifications(listener: (notification: unknown) => void): () => void;
}>;

function exposedApi(): ExposedApi {
  const call = electronMocks.exposeInMainWorld.mock.calls[0];
  if (call?.[0] !== "slopstop") {
    throw new Error("Preload API was not exposed.");
  }
  return call[1] as ExposedApi;
}

const query = decodeStrict(WorkspaceQuerySchema, {
  query: "memory-library.read",
  projectId: "00000000-0000-4000-8000-000000000001",
  cursor: null,
});
const intent = decodeStrict(WorkspaceIntentSchema, {
  intent: "memory.proposal.review",
  projectId: "00000000-0000-4000-8000-000000000001",
  proposalId: "00000000-0000-4000-8000-000000000002",
  decision: "accept",
  expectedProjectionRevision: 0,
});
const queryResult = decodeStrict(WorkspaceQueryResultSchema, {
  status: "unavailable",
  query,
  diagnostic: {
    code: "WORKSPACE_CAPABILITY_UNAVAILABLE",
    message: "Memory producer is unavailable.",
  },
});
const intentResult = decodeStrict(WorkspaceIntentResultSchema, {
  status: "unavailable",
  capability: "memory",
  diagnostic: {
    code: "WORKSPACE_CAPABILITY_UNAVAILABLE",
    message: "Memory producer is unavailable.",
  },
});

beforeEach(() => {
  electronMocks.invoke.mockReset();
  electronMocks.off.mockReset();
  electronMocks.on.mockReset();
});

describe("preload workspace API", () => {
  it("validates harness status methods and subscriptions", async () => {
    const status = decodeStrict(HarnessStatusSchema, {
      state: "ready",
      attempt: 1,
      harnessVersion: "0.0.0",
    });
    const retry = decodeStrict(RetryHarnessResultSchema, { ok: true });
    electronMocks.invoke.mockImplementation((channel) => {
      if (channel === desktopIpcChannels.getHarnessStatus) {
        return Promise.resolve(status);
      }
      if (channel === desktopIpcChannels.retryHarness) {
        return Promise.resolve(retry);
      }
      throw new Error(`Unexpected channel: ${String(channel)}`);
    });
    const api = exposedApi();

    await expect(api.getHarnessStatus()).resolves.toEqual(status);
    await expect(api.retryHarness()).resolves.toEqual(retry);
    expect(electronMocks.invoke).toHaveBeenNthCalledWith(1, desktopIpcChannels.getHarnessStatus);
    expect(electronMocks.invoke).toHaveBeenNthCalledWith(2, desktopIpcChannels.retryHarness);

    const listener = vi.fn();
    const unsubscribe = api.subscribeHarnessStatus(listener);
    const receive = electronMocks.on.mock.calls[0]?.[1];
    expect(electronMocks.on).toHaveBeenCalledExactlyOnceWith(
      desktopIpcChannels.harnessStatusChanged,
      receive,
    );
    Reflect.apply(receive, undefined, [{}, status]);
    expect(listener).toHaveBeenCalledExactlyOnceWith(status);
    expect(() => Reflect.apply(receive, undefined, [{}, { state: "ready" }])).toThrow();
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    expect(electronMocks.off).toHaveBeenCalledExactlyOnceWith(
      desktopIpcChannels.harnessStatusChanged,
      receive,
    );
  });

  it("validates workspace requests and results at preload", async () => {
    electronMocks.invoke.mockImplementation((channel) => {
      if (channel === desktopIpcChannels.queryWorkspace) {
        return Promise.resolve(queryResult);
      }
      if (channel === desktopIpcChannels.submitWorkspaceIntent) {
        return Promise.resolve(intentResult);
      }
      throw new Error(`Unexpected channel: ${String(channel)}`);
    });
    const api = exposedApi();

    await expect(api.queryWorkspace(query)).resolves.toEqual(queryResult);
    await expect(api.submitWorkspaceIntent(intent)).resolves.toEqual(intentResult);
    expect(electronMocks.invoke).toHaveBeenNthCalledWith(
      1,
      desktopIpcChannels.queryWorkspace,
      query,
    );
    expect(electronMocks.invoke).toHaveBeenNthCalledWith(
      2,
      desktopIpcChannels.submitWorkspaceIntent,
      intent,
    );

    await expect(api.queryWorkspace({ ...query, extra: true })).rejects.toThrow();
    await expect(api.submitWorkspaceIntent({ ...intent, extra: true })).rejects.toThrow();
    expect(electronMocks.invoke).toHaveBeenCalledTimes(2);

    electronMocks.invoke.mockResolvedValueOnce({ status: "ready", query });
    await expect(api.queryWorkspace(query)).rejects.toThrow();
  });

  it("validates and unsubscribes workspace notifications", () => {
    const api = exposedApi();
    const listener = vi.fn();
    const unsubscribe = api.subscribeWorkspaceNotifications(listener);
    const firstReceive = electronMocks.on.mock.calls[0]?.[1];
    const notification = decodeStrict(WorkspaceNotificationSchema, {
      capability: "memory",
      scope: {
        kind: "project",
        projectId: "00000000-0000-4000-8000-000000000001",
      },
      revision: 1,
    });

    expect(electronMocks.on).toHaveBeenCalledExactlyOnceWith(
      desktopIpcChannels.workspaceNotification,
      firstReceive,
    );
    Reflect.apply(firstReceive, undefined, [{}, notification]);
    expect(listener).toHaveBeenCalledExactlyOnceWith(notification);
    expect(() =>
      Reflect.apply(firstReceive, undefined, [{}, { ...notification, revision: -1 }]),
    ).toThrow();
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    expect(electronMocks.off).toHaveBeenCalledExactlyOnceWith(
      desktopIpcChannels.workspaceNotification,
      firstReceive,
    );
    api.subscribeWorkspaceNotifications(vi.fn());
    expect(electronMocks.on.mock.calls[1]?.[1]).not.toBe(firstReceive);
  });
});

const activation = {
  projectId: "00000000-0000-4000-8000-000000000010",
  activationId: "00000000-0000-4000-8000-000000000011",
};
const upgradeRequest = { projectId: activation.projectId };
const readRequest = { ...activation, after: null };
const saveRequest = {
  ...activation,
  saveId: "00000000-0000-4000-8000-000000000012",
  expectedRevision: 0,
  text: "Hello",
};
const attemptRequest = { ...activation, attemptId: "00000000-0000-4000-8000-000000000013" };
const startRequest = {
  ...attemptRequest,
  conversationMessageId: "00000000-0000-4000-8000-000000000014",
};
const textRequest = { ...attemptRequest, kind: "text", position: 0 };

/**
 * A strict preload method: a valid request reaches `invoke` once on its channel; an extra key on
 * the request rejects before `invoke`; an extra key on the result, or a diagnostic row that does
 * not belong to the result's status, rejects.
 */
type StrictMethod = readonly [
  (
    | "upgradeProject"
    | "readConversation"
    | "saveConversationMessage"
    | "startReply"
    | "readReplies"
    | "stopReply"
    | "saveReply"
  ),
  string,
  object,
  object,
  object,
];

const strictMethods: ReadonlyArray<StrictMethod> = [
  [
    "upgradeProject",
    desktopIpcChannels.upgradeProject,
    upgradeRequest,
    decodeStrict(ProjectUpgradeResultSchema, {
      status: "failed",
      request: upgradeRequest,
      diagnostic: projectUpgradeDiagnostics.verificationFailed,
    }),
    { diagnostic: projectUpgradeDiagnostics.storageUnavailable },
  ],
  [
    "readConversation",
    desktopIpcChannels.readConversation,
    readRequest,
    decodeStrict(ProjectConversationReadResultSchema, {
      status: "unavailable",
      request: readRequest,
      diagnostic: projectConversationDiagnostics.storageUnavailable,
    }),
    { diagnostic: projectConversationDiagnostics.storageBroken },
  ],
  [
    "saveConversationMessage",
    desktopIpcChannels.saveConversationMessage,
    saveRequest,
    decodeStrict(ProjectConversationSaveResultSchema, {
      status: "read-only",
      request: saveRequest,
      diagnostic: projectConversationDiagnostics.readOnly,
    }),
    { diagnostic: projectConversationDiagnostics.writerUnavailable },
  ],
  [
    "startReply",
    desktopIpcChannels.startReply,
    startRequest,
    decodeStrict(ProjectReplyStartResultSchema, {
      status: "uncertain",
      request: startRequest,
      diagnostic: projectReplyDiagnostics.startUnconfirmed,
    }),
    { diagnostic: projectConversationDiagnostics.saveUnconfirmed },
  ],
  [
    "readReplies",
    desktopIpcChannels.readReplies,
    textRequest,
    decodeStrict(ProjectReplyReadResultSchema, {
      status: "unavailable",
      request: textRequest,
      diagnostic: projectConversationDiagnostics.storageUnavailable,
    }),
    { diagnostic: projectConversationDiagnostics.storageBroken },
  ],
  [
    "stopReply",
    desktopIpcChannels.stopReply,
    attemptRequest,
    decodeStrict(ProjectReplyStopResultSchema, { status: "accepted", request: attemptRequest }),
    { status: "stopped" },
  ],
  [
    "saveReply",
    desktopIpcChannels.saveReply,
    attemptRequest,
    decodeStrict(ProjectReplySaveResultSchema, { status: "saved", request: attemptRequest }),
    { status: "not-saved" },
  ],
];

describe("preload Project API", () => {
  it.for(strictMethods)(
    "%s is a strict preload method",
    async ([method, channel, request, result, wrongRow]) => {
      const call = exposedApi()[method];
      electronMocks.invoke.mockResolvedValueOnce(result);
      await expect(call(request)).resolves.toEqual(result);
      expect(electronMocks.invoke).toHaveBeenCalledExactlyOnceWith(channel, request);

      await expect(call({ ...request, extra: true })).rejects.toThrow();
      expect(electronMocks.invoke).toHaveBeenCalledTimes(1);

      electronMocks.invoke.mockResolvedValueOnce({ ...result, extra: true });
      await expect(call(request)).rejects.toThrow();
      electronMocks.invoke.mockResolvedValueOnce({ ...result, ...wrongRow });
      await expect(call(request)).rejects.toThrow();
    },
  );
});
