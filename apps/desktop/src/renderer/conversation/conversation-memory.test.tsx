import {
  decodeStrict,
  ProjectActivationIdSchema,
  type ProjectConversationReadRequest,
  type ProjectConversationReadResult,
  ProjectConversationReadResultSchema,
  type ProjectConversationSaveResult,
  ProjectIdSchema,
} from "@slopstop/protocol";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { exposeApi, readyApi } from "../test-api.js";
import {
  ConversationMemoryProvider,
  createConversationMemory,
  useConversationMemoryStore,
} from "./conversation-memory.js";
import { ConversationRegion } from "./conversation-region.js";
import { controls, gate, readAnswer, savedAnswer } from "./conversation-test-harness.js";
import { createReplyStore, ReplyStoreProvider } from "./reply-store.js";
import type { ConversationActivation } from "./use-project-conversation.js";

const projectId = decodeStrict(ProjectIdSchema, "11111111-1111-4111-8111-111111111111");

describe("CNV-B32 G13: the per-Project memory store", () => {
  it("stops telling a listener about changes once it unsubscribes", () => {
    const store = createConversationMemory();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.update(projectId, (memory) => ({ ...memory, text: "One" }));
    unsubscribe();
    store.update(projectId, (memory) => ({ ...memory, text: "Two" }));
    expect(listener).toHaveBeenCalledOnce();
    expect(store.get(projectId).text).toBe("Two");
  });

  it("refuses a Conversation region outside the Projects workspace", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => renderHook(() => useConversationMemoryStore())).toThrow(
      "The Conversation region needs the Projects workspace.",
    );
    quiet.mockRestore();
  });
});

const activation = (last: number): ConversationActivation => ({
  projectId,
  activationId: decodeStrict(
    ProjectActivationIdSchema,
    `aaaaaaaa-aaaa-4aaa-8aaa-${String(last).padStart(12, "0")}`,
  ),
  readOnly: false,
});
const first = activation(1);
const second = activation(2);

/** A read that already holds the saved message, with the id `savedAnswer` then answers. */
const readWithKept = (request: ProjectConversationReadRequest): ProjectConversationReadResult =>
  decodeStrict(ProjectConversationReadResultSchema, {
    status: "read",
    request,
    conversation: {
      conversationId: "33333333-3333-4333-8333-333333333333",
      branchId: "44444444-4444-4444-8444-444444444444",
      revision: 1,
      messages: [
        {
          conversationMessageId: "66666666-6666-4666-8666-000000000001",
          cursor: 1,
          author: "user",
          text: "Kept",
          savedAt: "2026-10-11T12:00:00.000Z",
        },
      ],
      nextCursor: null,
    },
  });

/**
 * The conversation of "repo-a" over one memory, beside a control outside it, after its first load.
 * That load reads no message; `returnRead` answers the second one, once `answerReturn` lets it. A
 * save waits for `answerSave`.
 */
async function showConversation(
  returnRead: (
    request: ProjectConversationReadRequest,
  ) => ProjectConversationReadResult = readAnswer,
) {
  const store = createConversationMemory();
  const returning = gate<undefined>();
  const saving = gate<undefined>();
  const read = vi.fn(async (request: ProjectConversationReadRequest) => {
    if (read.mock.calls.length === 1) return readAnswer(request);
    await returning.promise;
    return returnRead(request);
  });
  exposeApi(
    readyApi({
      readConversation: read,
      saveConversationMessage: async (request): Promise<ProjectConversationSaveResult> => {
        await saving.promise;
        return savedAnswer(request, 1);
      },
    }),
  );
  const replies = createReplyStore(window.slopstop);
  const page = (shown?: ConversationActivation) => (
    <ConversationMemoryProvider value={store}>
      <ReplyStoreProvider value={replies}>
        <button type="button">Outside</button>
        <section aria-label="Project workspace">
          {shown === undefined ? null : (
            <ConversationRegion name="repo-a" access="Read-write" activation={shown} />
          )}
        </section>
      </ReplyStoreProvider>
    </ConversationMemoryProvider>
  );
  const view = render(page(first));
  const box = () => controls().composer() as HTMLTextAreaElement;
  // An activation's first load is the one that takes focus.
  await waitFor(() => expect(document.activeElement).toBe(box()));
  return {
    user: userEvent.setup(),
    box,
    leave: () => {
      view.rerender(page());
      expect(screen.queryByRole("textbox")).toBeNull();
    },
    /** Shows the conversation again and lets its read answer. */
    comeBack: async (shown: ConversationActivation) => {
      view.rerender(page(shown));
      expect(read).toHaveBeenCalledTimes(2);
      await act(async () => returning.open(undefined));
    },
    answerSave: () => act(async () => saving.open(undefined)),
  };
}

/** "Kept" typed and saved, the save unanswered, and the conversation gone from the page. */
async function leftWhileSaving(...returnRead: Parameters<typeof showConversation>) {
  const shown = await showConversation(...returnRead);
  await shown.user.type(shown.box(), "Kept");
  await shown.user.click(controls().save());
  expect(controls().status().textContent).toBe("Saving…");
  shown.leave();
  return shown;
}

const listedKept = () =>
  controls()
    .messages()
    .filter((text) => text.includes("Kept"));

describe("a conversation that leaves the page and comes back", () => {
  it("LO-B4: keeps its pending save inside one activation", async () => {
    const { user, box, comeBack, answerSave } = await leftWhileSaving();
    await comeBack(first);
    expect(box().value).toBe("Kept");
    expect(controls().status().textContent).toBe("Saving…");

    await answerSave();
    expect(controls().status().textContent).toBe("Saved");
    expect(box().value).toBe("");
    expect(listedKept()).toHaveLength(1);

    await user.type(box(), "x");
    expect(controls().status().textContent).toBe("");
    expect(listedKept()).toHaveLength(1);
  });

  it("LO-B4: lists a message once when the read already held it", async () => {
    const { comeBack, answerSave } = await leftWhileSaving(readWithKept);
    await comeBack(first);
    expect(listedKept()).toHaveLength(1);
    await answerSave();
    expect(listedKept()).toHaveLength(1);
  });

  it("LO-B4: leaves focus on a control outside it", async () => {
    const { leave, comeBack } = await showConversation();
    leave();
    const outside = screen.getByRole("button", { name: "Outside" });
    act(() => outside.focus());
    await comeBack(first);
    expect(document.activeElement).toBe(outside);
  });

  it("LO-B4: leaves focus on the page's body", async () => {
    const { leave, comeBack } = await showConversation();
    leave();
    expect(document.activeElement).toBe(document.body);
    await comeBack(first);
    expect(document.activeElement).toBe(document.body);
  });

  it("LO-B4: says a pending save is not confirmed under another activation", async () => {
    const { comeBack } = await leftWhileSaving();
    await comeBack(second);
    expect(controls().status().textContent).toMatch(/^Not confirmed\./);
  });
});
