import type { HarnessStatus } from "@slopstop/protocol";
import { vi } from "vitest";
import type { SlopStopApi } from "../shared/desktop-api.js";

/** Renderer tests drive the app through a fake preload API, never through Electron. */
export const readyStatus: Extract<HarnessStatus, { state: "ready" }> = {
  state: "ready",
  attempt: 1,
  harnessVersion: "0.0.0",
};

export function exposeApi(api: SlopStopApi): void {
  Object.defineProperty(window, "slopstop", {
    configurable: true,
    value: api,
  });
}

/** Preload methods a test does not exercise; each throws if it is called anyway. */
export const unusedWorkspaceApi = {
  listProjects: async () => ({ status: "listed" as const, projects: [], hiddenCount: 0 }),
  getRegistrationCapability: async () => ({ status: "available" as const }),
  chooseRepository: async () => {
    throw new Error("chooseRepository is not used by this test.");
  },
  registerProject: async () => {
    throw new Error("registerProject is not used by this test.");
  },
  activateProject: async () => {
    throw new Error("Activation unused");
  },
  switchProject: async () => {
    throw new Error("Switch unused");
  },
  upgradeProject: async () => {
    throw new Error("upgradeProject is not used by this test.");
  },
  // Every opened Project reads its conversation; by default it has none yet.
  readConversation: async (request) => ({ status: "read" as const, request, conversation: null }),
  saveConversationMessage: async () => {
    throw new Error("saveConversationMessage is not used by this test.");
  },
  // Every opened Project reads its replies too; by default there are none.
  readReplies: async (request) => ({
    status: "replies" as const,
    request,
    replies: [],
    more: false,
  }),
  startReply: async () => {
    throw new Error("startReply is not used by this test.");
  },
  stopReply: async () => {
    throw new Error("stopReply is not used by this test.");
  },
  saveReply: async () => {
    throw new Error("saveReply is not used by this test.");
  },
  queryWorkspace: async () => {
    throw new Error("queryWorkspace is not used by this test.");
  },
  submitWorkspaceIntent: async () => {
    throw new Error("submitWorkspaceIntent is not used by this test.");
  },
  subscribeWorkspaceNotifications: () => () => undefined,
} satisfies Pick<
  SlopStopApi,
  | "queryWorkspace"
  | "submitWorkspaceIntent"
  | "subscribeWorkspaceNotifications"
  | "listProjects"
  | "activateProject"
  | "switchProject"
  | "upgradeProject"
  | "readConversation"
  | "saveConversationMessage"
  | "startReply"
  | "readReplies"
  | "stopReply"
  | "saveReply"
  | "getRegistrationCapability"
  | "chooseRepository"
  | "registerProject"
>;

/** A ready harness with an empty list; tests override the methods they exercise. */
export function readyApi(overrides: Partial<SlopStopApi> = {}): SlopStopApi {
  return {
    ...unusedWorkspaceApi,
    getHarnessStatus: async () => readyStatus,
    retryHarness: async () => ({ ok: true }),
    subscribeHarnessStatus: () => () => {},
    ...overrides,
  };
}

/**
 * Records, each time `focus` is called on an element from now on, whether a dialog is in the page
 * then. `on` answers what was recorded for the calls on `control`; `stop` restores `focus`.
 */
export function watchFocus() {
  const calls: Array<Readonly<{ element: HTMLElement; dialogInPage: boolean }>> = [];
  const focus = HTMLElement.prototype.focus;
  const spy = vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
    this: HTMLElement,
    options?: FocusOptions,
  ) {
    calls.push({ element: this, dialogInPage: document.querySelector("dialog") !== null });
    focus.call(this, options);
  });
  return {
    on: (control: HTMLElement) =>
      calls.filter((call) => call.element === control).map((call) => call.dialogInPage),
    stop: () => spy.mockRestore(),
  };
}
