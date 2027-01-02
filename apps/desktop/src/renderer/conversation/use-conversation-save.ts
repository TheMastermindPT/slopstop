import type { ProjectConversationSaveRequest } from "@slopstop/protocol";
import type { RefObject } from "react";
import type { ConversationMemory, ConversationMemoryStore } from "./conversation-memory.js";
import type { Replies, ShownReply } from "./reply-view.js";
import { resendBlock, type SaveAnswer, type SaveOutcome, sendBlock } from "./save-outcome.js";
import { settleSave } from "./settle-save.js";
import type { ConversationActivation, Load } from "./use-conversation-load.js";

/** The outcome a new input leaves: "Saved" ends there, other lines stay. */
function afterInput(outcome: SaveOutcome): SaveOutcome {
  const saved = outcome.kind === "answered" && outcome.answer.status === "saved";
  return saved ? { kind: "none" } : outcome;
}

type SaveScope = Readonly<{
  store: ConversationMemoryStore;
  activation: ConversationActivation;
  composer: RefObject<HTMLTextAreaElement | null>;
  saveButton: RefObject<HTMLButtonElement | null>;
  load: Load;
  refresh(): Promise<unknown>;
  /** The replies as they are now. */
  replies(): Replies;
  /** Asks for the reply to a message that is saved; `confirmed` when it was saved before. */
  askFor(messageId: ShownReply["messageId"], confirmed: boolean): void;
}>;

/**
 * Saving into the per-Project memory (G27). A press sends the draft with its kept or a new
 * `saveId`; Try again resends the same `saveId` and text under the current activation; each answer
 * is settled by `settleSave`, so a late or stale answer never overwrites newer state.
 */
export function useConversationSave(scope: SaveScope) {
  const { store, activation, load } = scope;
  const { projectId, activationId } = activation;

  const send = async (request: ProjectConversationSaveRequest) => {
    const epoch = store.epoch();
    store.update(projectId, (memo) => ({
      ...memo,
      saveId: request.saveId,
      outcome: { kind: "pending" },
    }));
    const answer = await window.slopstop
      .saveConversationMessage(request)
      .catch((): SaveAnswer => ({ status: "rejected-call" }));
    const settled = settleSave(store.get(projectId), request, answer, store.epoch() !== epoch);
    if (settled === undefined) return;
    store.update(projectId, () => settled.memory);
    if (answer.status === "saved" && settled.memory.outcome.kind === "answered")
      scope.askFor(answer.conversationMessageId, answer.replayed);
    if (settled.focusComposer) scope.composer.current?.focus();
    if (settled.refresh) void scope.refresh();
  };

  const requestFrom = (
    memory: ConversationMemory,
    saveId: string,
  ): ProjectConversationSaveRequest => ({
    projectId,
    activationId,
    saveId,
    expectedRevision: memory.expectedRevision,
    text: memory.text,
  });

  // Both presses ask their rule about the memory and the replies as they are now, not as last
  // rendered, so a second quick press finds the first one's save in flight.
  const pressNow = (memory: ConversationMemory) => ({
    ...memory,
    load,
    readOnly: activation.readOnly,
    replies: scope.replies(),
  });

  const save = async () => {
    const memory = store.get(projectId);
    if (sendBlock(pressNow(memory)) !== undefined) return;
    await send(requestFrom(memory, memory.saveId ?? crypto.randomUUID()));
  };

  const tryAgain = async () => {
    const memory = store.get(projectId);
    if (resendBlock(pressNow(memory)) !== undefined) return;
    // Only narrows the type: the rule has just refused a draft without a save identity.
    if (memory.saveId === undefined) return;
    const sent = send(requestFrom(memory, memory.saveId));
    scope.saveButton.current?.focus();
    await sent;
  };

  /**
   * Editing the draft ends its save identity; the next press mints a new one (G27). "Saved" shows
   * until the next input; a failure line stays as information (decisions log §54).
   */
  const setText = (text: string) =>
    store.update(projectId, (memo) =>
      memo.text === text || memo.outcome.kind === "pending"
        ? memo
        : { ...memo, text, saveId: undefined, outcome: afterInput(memo.outcome) },
    );

  return { save, tryAgain, setText };
}
