import {
  type HarnessStatus,
  type ListedReply,
  projectReplyDiagnostics,
  projectConversationDiagnostics as rows,
} from "@slopstop/protocol";
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readyStatus } from "../test-api.js";
import {
  controls,
  gate,
  openProject,
  readAnswer,
  renderWindow,
  savedAnswer,
} from "./conversation-test-harness.js";
import { failedWith, fakeReplies, messageIdAt, storedReply } from "./reply-fake.js";

const savedId = "66666666-6666-4666-8666-000000000001";
const activationOf = (access: "read-write" | "read-only") => async (request: object) => ({
  status: "active",
  request,
  activationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  ...(access === "read-write"
    ? { access, writerGeneration: 1 }
    : {
        access,
        writerGeneration: null,
        diagnostic: { code: "WRITER_UNAVAILABLE", message: "Another session.", retryable: true },
      }),
});

type Window = Parameters<typeof renderWindow>[0];

/** A window on "repo-a" with the messages in `texts` and these stored replies. */
async function conversation(
  options: Readonly<{ texts?: string[]; stored?: readonly ListedReply[] }> &
    Omit<Window, "read"> = {},
  claude = fakeReplies(options.stored),
) {
  const { texts = [], stored: _stored, ...handlers } = options;
  const rendered = renderWindow({
    read: async (request) => readAnswer(request, { texts }),
    save: async (request) => savedAnswer(request, texts.length + 1),
    ...handlers,
    replies: { ...claude.api, ...handlers.replies },
  });
  const view = await openProject(rendered.user);
  await waitFor(() => expect(view.messages()).toHaveLength(texts.length));
  await act(async () => undefined);
  return { ...rendered, view, claude };
}

type Conversation = Awaited<ReturnType<typeof conversation>>;
const write = async ({ user, view }: Conversation, text: string) => {
  fireEvent.change(view.composer(), { target: { value: text } });
  await user.click(view.save());
};
const button = (name: string) => controls().region.queryByRole("button", { name });
const pressed = (name: string) => controls().region.getByRole("button", { name });
/** The words that describe Send. */
const reason = () =>
  (controls().save().getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ")
    .trim();
const isOff = () => controls().save().getAttribute("aria-disabled") === "true";
/** What the window's paragraph about replies says to a screen reader. */
const spoken = () => document.getElementById("conversation-reply-status")?.textContent;
const lastReply = () => controls().replies().at(-1);
const stored = (fields: Partial<ListedReply> = {}) => ({
  texts: ["Question"],
  stored: [storedReply(1, fields)],
});

describe("asking Claude", () => {
  it("B1: Send saves the message, then asks for a reply to that message", async () => {
    const saving = gate<undefined>();
    const claude = fakeReplies();
    const page = await conversation(
      {
        save: async (request) => {
          await saving.promise;
          return savedAnswer(request, 1);
        },
      },
      claude,
    );
    await write(page, "Hello");
    expect(page.view.save().textContent).toBe("Sending…");
    expect(claude.api.startReply).not.toHaveBeenCalled();
    await act(async () => saving.open(undefined));
    expect(claude.api.startReply).toHaveBeenCalledOnce();
    expect(claude.api.startReply.mock.calls[0]?.[0]).toMatchObject({
      conversationMessageId: savedId,
      activationId: page.save.mock.calls[0]?.[0].activationId,
    });
    expect(lastReply()).toContain("Claude is replying…");
  });

  it("B1: a message that is not saved asks nothing; confirmed by Try again, it asks at once", async () => {
    let saves = 0;
    const page = await conversation({
      save: async (request) => {
        saves += 1;
        return saves === 1
          ? { status: "uncertain", request, diagnostic: rows.saveUnconfirmed }
          : savedAnswer(request, 1, true);
      },
    });
    await write(page, "Hello");
    expect(page.view.status().textContent).toContain("Not confirmed.");
    expect(page.claude.api.startReply).not.toHaveBeenCalled();
    await page.user.click(pressed("Try again"));
    await waitFor(() => expect(page.claude.api.startReply).toHaveBeenCalledOnce());
  });

  it("B1: a confirmed message that has its reply already is not asked for again", async () => {
    let saves = 0;
    const page = await conversation({
      texts: ["Hello"],
      stored: [
        storedReply(1, { conversationMessageId: savedId as ListedReply["conversationMessageId"] }),
      ],
      save: async (request) => {
        saves += 1;
        return saves === 1
          ? { status: "uncertain", request, diagnostic: rows.saveUnconfirmed }
          : savedAnswer(request, 1, true);
      },
    });
    await write(page, "Hello");
    await page.user.click(
      within(page.view.status().parentElement as HTMLElement).getByRole("button"),
    );
    await waitFor(() => expect(page.view.status().textContent).toContain("Saved"));
    expect(page.claude.api.startReply).not.toHaveBeenCalled();
  });

  it("B2: the text shows while it is written, under its message, by Claude", async () => {
    const page = await conversation();
    await write(page, "Hello");
    await act(async () => page.claude.says("Hel"));
    await waitFor(() => expect(lastReply()).toMatch(/^ClaudeHel.*Claude is replying…/));
    await act(async () => page.claude.says("lo"));
    await act(async () => page.claude.ends({ state: "complete", unsaved: null }));
    await waitFor(() => expect(lastReply()).toBe("ClaudeHello"));
  });

  it("B2: stored replies stand under their own messages", async () => {
    const page = await conversation({
      texts: ["One", "Two"],
      stored: [
        storedReply(1, { text: "first" }),
        storedReply(2, { text: "second", conversationMessageId: messageIdAt(2) }),
      ],
    });
    const items = page.view.region.getAllByRole("listitem").map((item) => item.textContent ?? "");
    expect(items.map((text) => text.replace(/^You.*(One|Two)$/, "$1"))).toEqual([
      "One",
      "Claudefirst",
      "Two",
      "Claudesecond",
    ]);
  });

  it("B5: the next message waits for the end of the reply, and the draft stays", async () => {
    const page = await conversation();
    await write(page, "Hello");
    expect(isOff()).toBe(true);
    expect(reason()).toBe("Wait for the reply to end, or stop it.");
    fireEvent.change(page.view.composer(), { target: { value: "Next" } });
    page.view.composer().focus();
    await page.user.keyboard("{Control>}{Enter}{/Control}");
    expect(page.save).toHaveBeenCalledOnce();
    await act(async () => page.claude.ends({ state: "complete", unsaved: null }));
    await waitFor(() => expect(isOff()).toBe(false));
    expect(reason()).toBe("");
    expect(page.view.composer()).toHaveProperty("value", "Next");
    await page.user.keyboard("{Control>}{Enter}{/Control}");
    expect(page.save).toHaveBeenCalledTimes(2);
  });

  it("B5: too long a draft is described beside the reason of the reply", async () => {
    const page = await conversation();
    await write(page, "Hello");
    fireEvent.change(page.view.composer(), { target: { value: "x".repeat(32 * 1024 + 1) } });
    expect(reason()).toBe(
      "Wait for the reply to end, or stop it. This message is longer than 32 KiB.",
    );
  });

  it("B6: a start that is not confirmed is asked again as the same attempt", async () => {
    const claude = fakeReplies();
    claude.api.startReply.mockImplementationOnce(async (request) => ({
      status: "uncertain",
      request,
      diagnostic: projectReplyDiagnostics.startUnconfirmed,
    }));
    const page = await conversation({}, claude);
    await write(page, "Hello");
    const line = pressed("Try again").parentElement;
    expect(line?.textContent).toBe("Not confirmed.Try again");
    expect(spoken()).toBe("Not confirmed.");
    await page.user.click(pressed("Try again"));
    const [first, second] = claude.api.startReply.mock.calls.map(([request]) => request.attemptId);
    expect(second).toBe(first);
    expect(lastReply()).toContain("Claude is replying…");
  });

  it.for([
    {
      name: "busy",
      answer: { status: "unavailable", diagnostic: rows.storageUnavailable },
      title: "Claude was not asked. The storage is busy.",
      code: undefined,
    },
    {
      name: "broken",
      answer: { status: "broken", diagnostic: rows.storageBroken },
      title: "Claude was not asked.",
      code: rows.storageBroken.code,
    },
  ] as const)("B6: a start that failed ($name) says that Claude was not asked", async (row) => {
    const claude = fakeReplies();
    claude.api.startReply.mockImplementationOnce(
      async (request) =>
        ({ ...row.answer, request }) as Awaited<ReturnType<typeof claude.api.startReply>>,
    );
    const page = await conversation({}, claude);
    await write(page, "Hello");
    const alert = page.view.region.getByRole("alert");
    expect(within(alert).getByText(row.title)).toBeTruthy();
    expect(within(alert).queryByText(/^Reference: /)?.textContent).toBe(
      row.code === undefined ? undefined : `Reference: ${row.code}`,
    );
    expect(button("Try again") !== null).toBe(row.code === undefined);
    expect(isOff()).toBe(true); // Only for the empty draft.
    expect(reason()).toBe("");
  });

  it("B8: the last message without a reply can be asked for", async () => {
    const page = await conversation({ texts: ["One", "Two"] });
    expect(page.view.region.getAllByText("No reply yet.")).toHaveLength(1);
    await page.user.click(pressed("Ask Claude"));
    expect(page.claude.api.startReply.mock.calls[0]?.[0].conversationMessageId).toBe(
      messageIdAt(2),
    );
    expect(page.view.region.queryByText("No reply yet.")).toBeNull();
    expect(lastReply()).toContain("Claude is replying…");
  });

  it("B8: a second attempt leaves the first one with its text and its failure", async () => {
    const page = await conversation(stored({ text: "Hel", state: failedWith("session-lost") }));
    await page.user.click(pressed("Try again"));
    await act(async () => page.claude.says("Hello"));
    await act(async () => page.claude.ends({ state: "complete", unsaved: null }));
    await waitFor(() => expect(page.view.replies()).toHaveLength(2));
    await waitFor(() => expect(lastReply()).toBe("ClaudeHello"));
    expect(page.view.replies()[0]).toContain("Hel");
    expect(page.view.replies()[0]).toContain("Claude couldn't finish the reply.");
    expect(button("Try again")).toBeNull();
    expect(button("Ask Claude")).toBeNull();
  });

  it("B8: nothing is asked while the next message is being saved", async () => {
    const page = await conversation({ texts: ["One"], save: () => gate<never>().promise });
    await write(page, "Two");
    expect(pressed("Ask Claude").getAttribute("aria-disabled")).toBe("true");
    await page.user.click(pressed("Ask Claude"));
    expect(page.claude.api.startReply).not.toHaveBeenCalled();
  });

  it.for([
    { name: "no reply", replies: [], words: "No reply yet." },
    {
      name: "a failed reply",
      replies: [storedReply(1, { state: failedWith("session-lost") })],
      words: "Claude couldn't finish the reply.",
    },
    {
      name: "a reply that has not ended",
      replies: [storedReply(1, { text: "", state: { state: "unfinished" } })],
      words: "This reply has not ended.",
    },
  ])("B7, B20: a read-only Project shows $name and offers nothing", async (row) => {
    const page = await conversation({
      texts: ["One"],
      stored: row.replies,
      activate: activationOf("read-only"),
    });
    expect(page.view.region.getByText(row.words)).toBeTruthy();
    for (const name of ["Ask Claude", "Try again", "Stop"]) expect(button(name)).toBeNull();
    expect(isOff()).toBe(true);
    expect(reason()).toMatch(/^Read only: /);
  });
});

describe("how a reply stands in the window", () => {
  it("B9: the window says when older messages were not sent", async () => {
    const page = await conversation(stored({ olderOmitted: true }));
    expect(lastReply()).toBe("ClaudeHelloOlder messages were not sent.");
    expect(page.view.region.getAllByText("Older messages were not sent.")).toHaveLength(1);
  });

  it("B9: it says so from the start of the reply, and after its end", async () => {
    const page = await conversation({}, fakeReplies([], true));
    await write(page, "Hello");
    expect(lastReply()).toContain("Older messages were not sent.");
    await act(async () => page.claude.says("Hi"));
    await act(async () => page.claude.ends({ state: "complete", unsaved: null }));
    await waitFor(() => expect(lastReply()).toBe("ClaudeHiOlder messages were not sent."));
  });

  it("B14: Stop says so at once, asks once, and the text stays", async () => {
    const page = await conversation();
    await write(page, "Hello");
    await act(async () => page.claude.says("Hel"));
    await waitFor(() => expect(lastReply()).toContain("Hel"));
    await page.user.click(pressed("Stop"));
    expect(lastReply()).toContain("Stopping…");
    expect(pressed("Stop").getAttribute("aria-disabled")).toBe("true");
    await page.user.click(pressed("Stop"));
    expect(page.claude.api.stopReply).toHaveBeenCalledOnce();
    await act(async () => page.claude.ends({ state: "stopped", unsaved: null }));
    await waitFor(() => expect(lastReply()).toContain("Stopped."));
    expect(lastReply()).toMatch(/^ClaudeHel/);
    expect(button("Try again")).not.toBeNull();
    expect(page.view.region.queryByRole("alert")).toBeNull();
  });

  it("B14: a reply stopped before any text says that", async () => {
    await conversation(stored({ text: "", state: { state: "stopped", unsaved: null } }));
    expect(lastReply()).toContain("Stopped before any text.");
  });

  it("B15: a failed reply keeps its text, with its code in the closed Details", async () => {
    const page = await conversation(stored({ text: "Hel", state: failedWith("session-lost") }));
    const alert = page.view.region.getByRole("alert");
    expect(within(alert).getByText("Failed")).toBeTruthy();
    expect(within(alert).getByText("Claude couldn't finish the reply.")).toBeTruthy();
    const code = page.view.region.getByText("Reference: session-lost");
    const details = code.closest("details");
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toBe("Details");
    expect(alert.contains(code)).toBe(false);
    expect(lastReply()).toMatch(/^ClaudeHel/);
    expect(button("Try again")).not.toBeNull();
    expect(page.view.status().textContent).not.toContain("Not saved");
  });

  it("B15: the code is in view once its Details opens", async () => {
    const page = await conversation(stored({ state: failedWith("session-lost") }));
    const details = page.view.region.getByText("Reference: session-lost").closest("details");
    if (details === null) throw new Error("No Details.");
    const scrolled = vi.fn();
    details.scrollIntoView = scrolled;
    // The page itself sends `toggle` for each of these.
    details.open = true;
    await waitFor(() => expect(scrolled.mock.calls).toEqual([[{ block: "nearest" }]]));
    await act(async () => {
      details.open = false;
    });
    expect(scrolled).toHaveBeenCalledOnce();
  });

  it("B15: an older failure is one quiet line, with no alert and no button", async () => {
    const page = await conversation({
      texts: ["One", "Two"],
      stored: [
        storedReply(1, { text: "", state: failedWith("claude-error") }),
        storedReply(2, { conversationMessageId: messageIdAt(2) }),
      ],
    });
    expect(page.view.replies()[0]).toMatch(/^ClaudeFailed.*Claude couldn't reply\./);
    expect(page.view.region.queryByRole("alert")).toBeNull();
    expect(button("Try again")).toBeNull();
    expect(page.view.region.getByText("Reference: claude-error").closest("details")?.open).toBe(
      false,
    );
  });

  it("B17: an end that is not stored keeps its text until Save again works", async () => {
    const page = await conversation(
      stored({
        text: "Hel",
        state: {
          state: "stopped",
          unsaved: { code: "PROJECT_STORAGE_UNAVAILABLE", retryable: true },
        },
      }),
    );
    const alert = page.view.region.getByRole("alert");
    expect(alert.textContent).toBe(
      "BrokenThis reply is not saved. Copy it before you close.Reference: PROJECT_STORAGE_UNAVAILABLE",
    );
    fireEvent.change(page.view.composer(), { target: { value: "Next" } });
    expect(isOff()).toBe(true);
    expect(reason()).toBe("Save the last reply first.");
    await page.user.click(pressed("Save again"));
    expect(page.claude.api.saveReply).toHaveBeenCalledOnce();
    expect(lastReply()).toMatch(/^ClaudeHel.*Stopped\./);
    expect(isOff()).toBe(false);
  });

  it("B17: Save again waits for its answer", async () => {
    const page = await conversation({
      ...stored({
        state: {
          state: "complete",
          unsaved: { code: "PROJECT_STORAGE_UNAVAILABLE", retryable: true },
        },
      }),
      replies: { saveReply: () => gate<never>().promise },
    });
    await page.user.click(pressed("Save again"));
    expect(pressed("Save again").getAttribute("aria-disabled")).toBe("true");
  });

  it("B17: a Project that can no longer be written offers no button", async () => {
    const page = await conversation(
      stored({ state: { state: "complete", unsaved: { code: "STALE_WRITER", retryable: false } } }),
    );
    expect(page.view.region.getByRole("alert").textContent).toContain(
      "This reply is not saved. Copy it, then restart Ragnarok.",
    );
    expect(button("Save again")).toBeNull();
  });

  it("B18: back in the Project, its stopped reply shows", async () => {
    const page = await conversation();
    await write(page, "Hello");
    await act(async () => page.claude.says("Hel"));
    await waitFor(() => expect(lastReply()).toContain("Hel"));
    vi.mocked(window.slopstop.readConversation).mockImplementation(async (request) =>
      readAnswer(request, { texts: ["Hello"] }),
    );
    const other = fakeReplies([]);
    vi.mocked(window.slopstop.readReplies).mockImplementation(other.api.readReplies);
    await openProject(page.user, "repo-b");
    await waitFor(() => expect(button("Ask Claude")).not.toBeNull());
    expect(controls().replies()).toEqual([]);
    const back = fakeReplies([
      storedReply(1, { text: "Hel", state: { state: "stopped", unsaved: null } }),
    ]);
    vi.mocked(window.slopstop.readReplies).mockImplementation(back.api.readReplies);
    await openProject(page.user, "repo-a");
    await waitFor(() => expect(lastReply()).toMatch(/^ClaudeHel.*Stopped\./));
  });

  it("B20: a reply that a crash cut off says so, and can be tried again", async () => {
    const page = await conversation(stored({ text: "Hel", state: failedWith("interrupted") }));
    expect(
      within(page.view.region.getByRole("alert")).getByText(
        "This reply was cut off before it ended.",
      ),
    ).toBeTruthy();
    expect(button("Try again")).not.toBeNull();
  });

  it("B21: after a lost connection nothing runs, and Send works", async () => {
    let notify: (status: HarnessStatus) => void = () => undefined;
    const page = await conversation({
      subscribeHarnessStatus: (listener) => {
        notify = listener;
        return () => undefined;
      },
    });
    await write(page, "Hello");
    expect(lastReply()).toContain("Claude is replying…");
    const back = fakeReplies([storedReply(1, { text: "Hel", state: failedWith("interrupted") })]);
    vi.mocked(window.slopstop.readReplies).mockImplementation(back.api.readReplies);
    vi.mocked(window.slopstop.readConversation).mockImplementation(async (request) =>
      readAnswer(request, { texts: ["Hello"] }),
    );
    await act(async () => notify({ ...readyStatus, attempt: 2 }));
    await openProject(page.user);
    await waitFor(() => expect(lastReply()).toContain("This reply was cut off before it ended."));
    expect(button("Stop")).toBeNull();
    fireEvent.change(controls().composer(), { target: { value: "Next" } });
    await waitFor(() => expect(isOff()).toBe(false));
  });

  it.for([
    { name: "busy", failure: { status: "unavailable", diagnostic: rows.storageUnavailable } },
    { name: "broken", failure: { status: "broken", diagnostic: rows.storageBroken } },
  ] as const)("B23: replies that cannot be read ($name) leave the messages", async (row) => {
    const claude = fakeReplies([storedReply(1)]);
    claude.api.readReplies.mockImplementationOnce(
      async (request) =>
        ({ ...row.failure, request }) as Awaited<ReturnType<typeof claude.api.readReplies>>,
    );
    const page = await conversation({ texts: ["One"] }, claude);
    const alert = page.view.region.getByRole("alert");
    expect(within(alert).getByText("Could not load the replies.")).toBeTruthy();
    expect(within(alert).queryByText(/^Reference: /)?.textContent).toBe(
      row.name === "busy" ? undefined : `Reference: ${rows.storageBroken.code}`,
    );
    expect(page.view.region.queryByText("No reply yet.")).toBeNull();
    fireEvent.change(page.view.composer(), { target: { value: "Next" } });
    expect(isOff()).toBe(true);
    expect(reason()).toBe("The replies could not be loaded.");
    await page.user.click(pressed("Reload"));
    await waitFor(() => expect(lastReply()).toBe("ClaudeHello"));
    expect(isOff()).toBe(false);
  });

  it("B25: the text of a reply is shown as text", async () => {
    const text = "**bold**\n<img src=x>";
    const page = await conversation(stored({ text }));
    const shown = page.view.region.getByText(/\*\*bold\*\*/);
    expect(shown.textContent).toBe(text);
    expect(shown.childElementCount).toBe(0);
    expect(document.querySelector("img")).toBeNull();
  });
});

describe("where the person is", () => {
  const sizes = { scrollHeight: 1000, clientHeight: 400 };
  /** The stream with a size, and where each scroll put it. */
  function measured() {
    const stream = document.querySelector("[data-conversation-stream]");
    if (!(stream instanceof HTMLElement)) throw new Error("No stream.");
    const setSize = (name: string, value: number) =>
      Object.defineProperty(stream, name, { configurable: true, get: () => value });
    for (const [name, value] of Object.entries(sizes)) setSize(name, value);
    const setHeight = (value: number) => setSize("clientHeight", value);
    const scrolls: unknown[] = [];
    stream.scrollTo = ((options: ScrollToOptions) => {
      scrolls.push(options.top);
      stream.scrollTop = options.top ?? 0;
    }) as typeof stream.scrollTo;
    const scrollBy = (to: number) => {
      stream.scrollTop = to;
      fireEvent.scroll(stream);
    };
    return { scrolls, scrollBy, setHeight };
  }

  const runningReply = { text: "", whole: false, state: { state: "running" } } as const;

  it("B24: at the end, the view follows the growing reply", async () => {
    const page = await conversation(stored(runningReply));
    const { scrolls, scrollBy } = measured();
    scrollBy(600);
    await act(async () => page.claude.says("more"));
    await waitFor(() => expect(lastReply()).toContain("more"));
    expect(scrolls.at(-1)).toBe(1000);
  });

  it("B24: when the field grows, the view keeps its end, and only its end", async () => {
    const sizeChanges: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(changed: () => void) {
          sizeChanges.push(changed);
        }
        observe() {}
        disconnect() {}
      },
    );
    await conversation(stored(runningReply));
    vi.unstubAllGlobals();
    const { scrolls, scrollBy, setHeight } = measured();
    const grow = () => {
      for (const changed of sizeChanges) changed();
    };
    scrollBy(600);
    grow();
    expect(scrolls).toEqual([1000]);
    // The browser moves the view by itself when its size changes: nobody scrolled up.
    setHeight(300);
    scrollBy(500);
    grow();
    expect(scrolls).toEqual([1000, 1000]);
    scrollBy(700);
    scrollBy(660);
    grow();
    expect(scrolls).toEqual([1000, 1000]);
    // The stream grew down to its end, and nothing scrolled: it is at its end, so it follows.
    setHeight(330);
    grow();
    expect(scrolls).toEqual([1000, 1000, 1000]);
  });

  it("B24: scrolled up, the view stays, until the person is at the end again", async () => {
    const page = await conversation(stored(runningReply));
    const { scrolls, scrollBy } = measured();
    scrollBy(600);
    scrollBy(200);
    await act(async () => page.claude.says("one"));
    await waitFor(() => expect(lastReply()).toContain("one"));
    scrollBy(300);
    await act(async () => page.claude.says(" two"));
    await waitFor(() => expect(lastReply()).toContain("one two"));
    expect(scrolls).toEqual([]);
    scrollBy(600);
    await act(async () => page.claude.says(" three"));
    await waitFor(() => expect(lastReply()).toContain("three"));
    expect(scrolls).toEqual([1000]);
  });

  it("B24: a screen reader hears the reply begin and end, not its text", async () => {
    const page = await conversation();
    const paragraph = document.getElementById("conversation-reply-status");
    expect(paragraph?.getAttribute("aria-live")).toBe("polite");
    expect(spoken()).toBe("");
    await write(page, "Hello");
    expect(spoken()).toBe("Claude is replying…");
    await act(async () => page.claude.says("Hel"));
    await waitFor(() => expect(lastReply()).toContain("Hel"));
    expect(spoken()).toBe("Claude is replying…");
    for (const live of document.querySelectorAll("[aria-live], [role=status], [role=alert]"))
      expect(live.textContent).not.toContain("Hel");
    await act(async () => page.claude.ends({ state: "complete", unsaved: null }));
    await waitFor(() => expect(spoken()).toBe("Claude finished the reply."));
    expect(document.getElementById("conversation-reply-status")).toBe(paragraph);
  });

  it("B24: a stop is heard once, and a failure by its own alert", async () => {
    const page = await conversation(stored(runningReply));
    await page.user.click(pressed("Stop"));
    expect(spoken()).toBe("Stopping…");
    await act(async () => page.claude.ends({ state: "stopped", unsaved: null }));
    await waitFor(() => expect(spoken()).toBe("Stopped before any text."));
    await page.user.click(pressed("Try again"));
    await act(async () => page.claude.ends(failedWith("no-answer")));
    await waitFor(() => expect(page.view.region.getByRole("alert")).toBeTruthy());
    expect(spoken()).toBe("");
  });

  it("B24: what ended before the Project was opened is not announced", async () => {
    await conversation(stored({ state: { state: "stopped", unsaved: null } }));
    expect(spoken()).toBe("");
  });

  it.for(["Ask Claude", "Try again"])("keeps the focus in the region after %s", async (name) => {
    const page = await conversation(
      name === "Ask Claude" ? { texts: ["One"] } : stored({ state: failedWith("no-answer") }),
    );
    pressed(name).focus();
    await page.user.keyboard("{Enter}");
    expect(lastReply()).toContain("Claude is replying…");
    expect(document.activeElement).toBe(page.view.composer());
  });

  it("keeps the focus on Stop while it stops, then gives it to the message", async () => {
    const page = await conversation(stored(runningReply));
    const stop = pressed("Stop");
    stop.focus();
    await page.user.keyboard("{Enter}");
    expect(document.activeElement).toBe(pressed("Stop"));
    await act(async () => page.claude.ends({ state: "stopped", unsaved: null }));
    await waitFor(() => expect(button("Stop")).toBeNull());
    expect(document.activeElement).toBe(page.view.composer());
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
