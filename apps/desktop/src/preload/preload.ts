import {
  CanonicalProjectActivationRequestSchema,
  CanonicalProjectActivationResultSchema,
  CanonicalProjectSwitchRequestSchema,
  CanonicalProjectSwitchResultSchema,
  decodeStrict,
  HarnessStatusSchema,
  ProjectConversationReadRequestSchema,
  ProjectConversationReadResultSchema,
  ProjectConversationSaveRequestSchema,
  ProjectConversationSaveResultSchema,
  ProjectListResultSchema,
  ProjectRegistrationResultSchema,
  ProjectReplyReadRequestSchema,
  ProjectReplyReadResultSchema,
  ProjectReplySaveRequestSchema,
  ProjectReplySaveResultSchema,
  ProjectReplyStartRequestSchema,
  ProjectReplyStartResultSchema,
  ProjectReplyStopRequestSchema,
  ProjectReplyStopResultSchema,
  ProjectUpgradeRequestSchema,
  ProjectUpgradeResultSchema,
  RegistrationCapabilitySchema,
  RendererRegistrationRequestSchema,
  RepositoryChoiceResultSchema,
  RetryHarnessResultSchema,
  WorkspaceIntentResultSchema,
  WorkspaceIntentSchema,
  WorkspaceNotificationSchema,
  WorkspaceQueryResultSchema,
  WorkspaceQuerySchema,
} from "@slopstop/protocol";
import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";
import { desktopIpcChannels, type SlopStopApi } from "../shared/desktop-api.js";

const api: SlopStopApi = {
  listProjects: async () =>
    decodeStrict(
      ProjectListResultSchema,
      await ipcRenderer.invoke(desktopIpcChannels.listProjects, {}),
    ),
  activateProject: async (request) =>
    decodeStrict(
      CanonicalProjectActivationResultSchema,
      await ipcRenderer.invoke(
        desktopIpcChannels.activateProject,
        decodeStrict(CanonicalProjectActivationRequestSchema, request),
      ),
    ),
  switchProject: async (request) =>
    decodeStrict(
      CanonicalProjectSwitchResultSchema,
      await ipcRenderer.invoke(
        desktopIpcChannels.switchProject,
        decodeStrict(CanonicalProjectSwitchRequestSchema, request),
      ),
    ),
  upgradeProject: async (request) =>
    decodeStrict(
      ProjectUpgradeResultSchema,
      await ipcRenderer.invoke(
        desktopIpcChannels.upgradeProject,
        decodeStrict(ProjectUpgradeRequestSchema, request),
      ),
    ),
  readConversation: async (request) =>
    decodeStrict(
      ProjectConversationReadResultSchema,
      await ipcRenderer.invoke(
        desktopIpcChannels.readConversation,
        decodeStrict(ProjectConversationReadRequestSchema, request),
      ),
    ),
  saveConversationMessage: async (request) =>
    decodeStrict(
      ProjectConversationSaveResultSchema,
      await ipcRenderer.invoke(
        desktopIpcChannels.saveConversationMessage,
        decodeStrict(ProjectConversationSaveRequestSchema, request),
      ),
    ),
  startReply: async (request) =>
    decodeStrict(
      ProjectReplyStartResultSchema,
      await ipcRenderer.invoke(
        desktopIpcChannels.startReply,
        decodeStrict(ProjectReplyStartRequestSchema, request),
      ),
    ),
  readReplies: async (request) =>
    decodeStrict(
      ProjectReplyReadResultSchema,
      await ipcRenderer.invoke(
        desktopIpcChannels.readReplies,
        decodeStrict(ProjectReplyReadRequestSchema, request),
      ),
    ),
  stopReply: async (request) =>
    decodeStrict(
      ProjectReplyStopResultSchema,
      await ipcRenderer.invoke(
        desktopIpcChannels.stopReply,
        decodeStrict(ProjectReplyStopRequestSchema, request),
      ),
    ),
  saveReply: async (request) =>
    decodeStrict(
      ProjectReplySaveResultSchema,
      await ipcRenderer.invoke(
        desktopIpcChannels.saveReply,
        decodeStrict(ProjectReplySaveRequestSchema, request),
      ),
    ),
  getRegistrationCapability: async () =>
    decodeStrict(
      RegistrationCapabilitySchema,
      await ipcRenderer.invoke(desktopIpcChannels.getRegistrationCapability),
    ),
  chooseRepository: async () =>
    decodeStrict(
      RepositoryChoiceResultSchema,
      await ipcRenderer.invoke(desktopIpcChannels.chooseRepository),
    ),
  registerProject: async (request) =>
    decodeStrict(
      ProjectRegistrationResultSchema,
      await ipcRenderer.invoke(
        desktopIpcChannels.registerProject,
        decodeStrict(RendererRegistrationRequestSchema, request),
      ),
    ),
  getHarnessStatus: async () => {
    return decodeStrict(
      HarnessStatusSchema,
      await ipcRenderer.invoke(desktopIpcChannels.getHarnessStatus),
    );
  },
  retryHarness: async () => {
    return decodeStrict(
      RetryHarnessResultSchema,
      await ipcRenderer.invoke(desktopIpcChannels.retryHarness),
    );
  },
  subscribeHarnessStatus: (listener) => {
    const receive = (_event: IpcRendererEvent, value: unknown) => {
      listener(decodeStrict(HarnessStatusSchema, value));
    };
    ipcRenderer.on(desktopIpcChannels.harnessStatusChanged, receive);
    return () => {
      ipcRenderer.off(desktopIpcChannels.harnessStatusChanged, receive);
    };
  },
  queryWorkspace: async (query: unknown) => {
    const validated = decodeStrict(WorkspaceQuerySchema, query);
    return decodeStrict(
      WorkspaceQueryResultSchema,
      await ipcRenderer.invoke(desktopIpcChannels.queryWorkspace, validated),
    );
  },
  submitWorkspaceIntent: async (intent: unknown) => {
    const validated = decodeStrict(WorkspaceIntentSchema, intent);
    return decodeStrict(
      WorkspaceIntentResultSchema,
      await ipcRenderer.invoke(desktopIpcChannels.submitWorkspaceIntent, validated),
    );
  },
  subscribeWorkspaceNotifications: (listener) => {
    const receive = (_event: IpcRendererEvent, value: unknown) => {
      listener(decodeStrict(WorkspaceNotificationSchema, value));
    };
    ipcRenderer.on(desktopIpcChannels.workspaceNotification, receive);
    return () => {
      ipcRenderer.off(desktopIpcChannels.workspaceNotification, receive);
    };
  },
};

contextBridge.exposeInMainWorld("slopstop", api);
