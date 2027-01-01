import {
  CanonicalProjectActivationResultSchema,
  decodeStrict,
  type HarnessStatus,
  type ProjectListResult,
  ProjectListResultSchema,
  type ProjectRegistrationResult,
  ProjectRegistrationResultSchema,
  type RepositoryChoiceResult,
} from "@slopstop/protocol";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SlopStopApi } from "../shared/desktop-api.js";
import { registrationApi } from "./add-repository/registration-fake.js";
import { App } from "./app.js";
import { exposeApi } from "./test-api.js";

/**
 * When the page writes the words a screen reader reads after a Sheet has closed. These rows prove
 * the moment the page changes; only a run with a screen reader proves that it is spoken.
 */

const ids = {
  alpha: "11111111-1111-4111-8111-111111111111",
  beta: "22222222-2222-4222-8222-222222222222",
  /** Its add was interrupted, so its Remove waits and says why when pressed. */
  stuck: "33333333-3333-4333-8333-333333333333",
} as const;
type Name = keyof typeof ids;
const withStuck: Name[] = ["alpha", "beta", "stuck"];

const listOf = (...names: Name[]): ProjectListResult =>
  decodeStrict(ProjectListResultSchema, {
    status: "listed",
    projects: names.map((name) => ({
      ...(name === "stuck"
        ? { registration: "incomplete", code: "REGISTRATION_INCOMPLETE" }
        : { registration: "registered" }),
      projectId: ids[name],
      name,
      repositoryBindingId: ids[name],
      workspaceId: ids[name],
      access: "not-assessed",
      repositoryLocation: { status: "present" },
      storage: { status: "healthy", storageId: ids[name], generationId: ids[name] },
    })),
    hiddenCount: 0,
  });

const folder: RepositoryChoiceResult = {
  status: "repository-selected",
  repositorySelectionId: "44444444-4444-4444-8444-444444444444",
  directory: "C:\\work\\repository",
};
const removed = (name: Name): ProjectRegistrationResult =>
  decodeStrict(ProjectRegistrationResultSchema, { status: "removed", projectId: ids[name] });
const busy: ProjectRegistrationResult = { status: "unavailable", code: "REGISTRY_BUSY" };

const cancelNote = "Cancelled. Nothing was run.";
const createdNote = "Cancelled. Nothing was created.";
const removalNote = (name: Name) =>
  `${name} was removed from the list. Its data is still saved; adding its folder again brings it back.`;
const loadingWords = "Loading saved Projects…";
const blockedWords =
  "This Project can't be removed: adding it was interrupted, and this version can't repair it.";

/** An answer the test gives when it chooses. */
function held<Answer>() {
  const call = { answer: (_answer: Answer): void => undefined };
  const promise = new Promise<Answer>((resolve) => {
    call.answer = resolve;
  });
  return { promise, answer: (answer: Answer) => call.answer(answer) };
}

/** The workspace's hidden polite live paragraph, and the open Sheet's own. */
function pageWords(): string {
  const live = [...document.querySelectorAll('p[aria-live="polite"]')].find(
    (paragraph) => paragraph.id === "" && paragraph.closest("aside, dialog") === null,
  );
  if (live === undefined) throw new Error("The page's live paragraph is missing.");
  return live.textContent ?? "";
}
const sheetWords = () =>
  document.querySelector('dialog p[aria-live="polite"]')?.textContent ?? "no Sheet";

/** Every text the two paragraphs held, read after each press and every 20 ms. */
let seen: string[] = [];
function look() {
  if (document.querySelector("main") === null) return;
  seen.push(pageWords(), sheetWords());
}

/** Lets `ms` pass, and the promise handlers and effects due in it run. */
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 20) {
    await act(() => vi.advanceTimersByTimeAsync(Math.min(20, left)));
    look();
  }
}
/** Lets the answers already given arrive, with no time passing. */
async function settle() {
  await act(() => vi.advanceTimersByTimeAsync(0));
  look();
}

const button = (name: string) => screen.getByRole("button", { name });
const add = () => button("Add existing repository");
const removeOf = (name: Name) => button(`Remove ${name} from list`);
const inSheet = (name: string) =>
  within(screen.getByRole("dialog")).getAllByRole("button", { name });
const note = (words: string) => screen.queryByText(words, { selector: "p[role=status]" });

/** One press, with nothing else let run: what the page shows "at once" can be read after it. */
function press(element: HTMLElement | undefined) {
  if (element === undefined) throw new Error("There is no such button.");
  fireEvent.click(element);
  look();
}

type Page = Readonly<{
  names?: Name[];
  answers?: Parameters<typeof registrationApi>[0];
  choice?: Parameters<typeof registrationApi>[1];
  overrides?: Partial<SlopStopApi>;
  strict?: boolean;
}>;

/** Renders the app over a ready harness; `reads` answers the list reads after the first one. */
async function openPage({ names = ["alpha", "beta"], ...page }: Page = {}) {
  const reads: Array<Promise<ProjectListResult> | ProjectListResult> = [];
  const listProjects = vi.fn(async () => (await reads.shift()) ?? listOf(...names));
  const status = { change: (_status: HarnessStatus): void => undefined };
  const fake = registrationApi(page.answers, page.choice ?? folder, {
    listProjects,
    activateProject: async (request) =>
      decodeStrict(CanonicalProjectActivationResultSchema, {
        status: "active",
        request,
        access: "read-write",
        activationId: ids.alpha,
        writerGeneration: 1,
      }),
    subscribeHarnessStatus: (listener) => {
      status.change = listener;
      return () => undefined;
    },
    ...page.overrides,
  });
  exposeApi(fake.api);
  const app = <App />;
  const { unmount } = render(page.strict ? <StrictMode>{app}</StrictMode> : app);
  await settle();
  // The strip of a fresh start and its timer are over.
  await pass(1200);
  seen = [];
  return { reads, unmount, become: (next: HarnessStatus) => act(() => status.change(next)) };
}

/** Presses Add, and lets the folder choice open the Sheet on the trust step. */
async function openAddSheet() {
  press(add());
  await settle();
  expect(screen.getByRole("heading", { name: "Do you trust this repository?" })).toBeTruthy();
}

const forward = ["Trust and continue", "Run version check", "Allow 6 queries"] as const;
/** Goes on from the trust step by `count` presses. */
async function goOn(count: number) {
  for (const name of forward.slice(0, count)) {
    press(inSheet(name)[0]);
    await settle();
  }
}

/** Cancels the open Sheet from its foot. */
const cancel = () => press(inSheet("Cancel").at(-1));

/** Confirms the removal of `name`, up to the closing of its Sheet. */
async function confirmRemoval(name: Name) {
  press(removeOf(name));
  await settle();
  press(inSheet("Remove from list")[0]);
  await settle();
  expect(screen.queryByRole("dialog")).toBeNull();
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("SN-B1: the note of a cancelled add", () => {
  /** The page right after a cancel, then the moment its words are written. */
  async function expectNoteAfterWait(words: string) {
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(add());
    expect(note(words)).toBeTruthy();
    // Emptied, whatever it held before: words written over others may be read only in part.
    expect(pageWords()).toBe("");
    await pass(199);
    expect(pageWords()).toBe("");
    await pass(1);
    expect(pageWords()).toBe(words);
  }

  it("SN-B1: writes the words 200 ms after focus is back on Add, the note at once", async () => {
    await openPage();
    await openAddSheet();
    cancel();
    await expectNoteAfterWait(cancelNote);
  });

  it("SN-B1: does the same for the head's Cancel", async () => {
    await openPage();
    await openAddSheet();
    press(inSheet("Cancel")[0]);
    await expectNoteAfterWait(cancelNote);
  });

  it("SN-B1: does the same for Esc", async () => {
    await openPage();
    await openAddSheet();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await expectNoteAfterWait(cancelNote);
  });

  it.each([
    { step: "Git version", presses: 1, words: "Cancelled. Git was not run." },
    {
      step: "Git access",
      presses: 2,
      words: "Cancelled. Git only read its own version; no repository query was run.",
    },
    { step: "last", presses: 3, words: createdNote },
  ])("SN-B1: does the same for the note of the $step step", async ({ presses, words }) => {
    await openPage();
    await openAddSheet();
    await goOn(presses);
    cancel();
    await expectNoteAfterWait(words);
  });

  it("SN-B1: does the same for an outcome's Cancel", async () => {
    await openPage({ answers: { prepare: busy } });
    await openAddSheet();
    await goOn(3);
    expect(screen.getByRole("heading", { name: "Projects are busy" })).toBeTruthy();
    cancel();
    await expectNoteAfterWait(createdNote);
  });

  it("SN-B1: still writes the words when the harness stops meanwhile", async () => {
    const { become } = await openPage();
    await openAddSheet();
    cancel();
    expect(pageWords()).not.toBe(cancelNote);
    await pass(100);
    become({ state: "stopped" });
    await pass(99);
    expect(pageWords()).not.toBe(cancelNote);
    await pass(1);
    expect(pageWords()).toBe(cancelNote);
  });

  it("SN-B1: writes the words under StrictMode too", async () => {
    await openPage({ strict: true });
    await openAddSheet();
    cancel();
    await expectNoteAfterWait(cancelNote);
  });
});

describe("SN-B2: the note of a confirmed removal", () => {
  /** The words come 200 ms after the focus move that `settle` just let happen. */
  async function expectWordsAfterFocus(focused: HTMLElement, words: string) {
    expect(document.activeElement).toBe(focused);
    expect(pageWords()).toBe("");
    await pass(199);
    expect(pageWords()).toBe("");
    await pass(1);
    expect(pageWords()).toBe(words);
  }

  it("SN-B2: waits for the list read and the focus move, then 200 ms", async () => {
    const { reads } = await openPage({ answers: { "remove-from-list": removed("beta") } });
    const read = held<ProjectListResult>();
    reads.push(read.promise);
    await confirmRemoval("beta");
    expect(note(removalNote("beta"))).toBeTruthy();
    expect(pageWords()).not.toBe(removalNote("beta"));
    await pass(1000);
    expect(pageWords()).not.toBe(removalNote("beta"));
    read.answer(listOf("alpha"));
    await settle();
    await expectWordsAfterFocus(button("Open Project alpha"), removalNote("beta"));
  });

  it("SN-B2: writes the words after a list read that fails", async () => {
    const { reads } = await openPage({ answers: { "remove-from-list": removed("beta") } });
    const read = held<ProjectListResult>();
    reads.push(read.promise);
    await confirmRemoval("beta");
    read.answer({ status: "broken", code: "PROJECT_LIST_TRANSPORT_FAILED" });
    await settle();
    expect(note(removalNote("beta"))).toBeTruthy();
    await expectWordsAfterFocus(add(), removalNote("beta"));
  });

  it("SN-B2: hands focus to Add when the last Project was removed", async () => {
    const { reads } = await openPage({
      names: ["beta"],
      answers: { "remove-from-list": removed("beta") },
    });
    reads.push(listOf());
    await confirmRemoval("beta");
    await expectWordsAfterFocus(add(), removalNote("beta"));
  });
});

describe("SN-B4: only the latest announcement is written", () => {
  it("SN-B4: drops the waiting words for a newer announcement", async () => {
    await openPage({ names: withStuck });
    await openAddSheet();
    cancel();
    await pass(100);
    press(removeOf("stuck"));
    expect(pageWords()).toBe(blockedWords);
    await pass(1000);
    expect(pageWords()).toBe(blockedWords);
    expect(seen).not.toContain(cancelNote);
  });

  it("SN-B4: writes nothing behind a removal Sheet that opens meanwhile", async () => {
    await openPage();
    await openAddSheet();
    cancel();
    await pass(100);
    press(removeOf("beta"));
    await pass(1000);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(seen).not.toContain(cancelNote);
  });

  it("SN-B4: drops the waiting words at Remove's press, also when its Sheet closes soon", async () => {
    await openPage();
    await openAddSheet();
    cancel();
    await pass(40);
    press(removeOf("beta"));
    await pass(40);
    press(inSheet("Cancel")[0]);
    expect(screen.queryByRole("dialog")).toBeNull();
    await pass(1000);
    expect(seen).not.toContain(cancelNote);
  });

  it("SN-B4: writes nothing behind the folder dialog, nor in the Sheet after it", async () => {
    const second = held<RepositoryChoiceResult>();
    await openPage({ choice: [folder, second.promise] });
    await openAddSheet();
    cancel();
    await pass(100);
    press(add());
    await pass(1000);
    expect(screen.queryByRole("dialog")).toBeNull();
    second.answer(folder);
    await pass(1000);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(seen).not.toContain(cancelNote);
  });

  it("SN-B4: writes no repeated press behind the Sheet the folder choice opens", async () => {
    const choice = held<RepositoryChoiceResult>();
    const { reads } = await openPage({ choice: choice.promise });
    reads.push(held<ProjectListResult>().promise);
    press(add());
    press(button("Refresh"));
    press(button("Refresh"));
    expect(pageWords()).toBe(loadingWords);
    await pass(1000);
    press(button("Refresh"));
    expect(pageWords()).toBe("");
    seen = [];
    choice.answer(folder);
    await pass(1000);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(seen).not.toContain(loadingWords);
  });

  it("SN-B4: leaves no timer when the workspace goes during the wait", async () => {
    const { unmount } = await openPage();
    await openAddSheet();
    cancel();
    await pass(100);
    // The words still wait, so there is a timer to leave behind.
    expect(pageWords()).toBe("");
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  /** beta is removed and the list read that follows is held. */
  async function removeBetaHoldingTheRead() {
    const { reads, unmount } = await openPage({
      answers: { "remove-from-list": removed("beta") },
    });
    const read = held<ProjectListResult>();
    reads.push(read.promise);
    await confirmRemoval("beta");
    return { answer: () => read.answer(listOf("alpha")), unmount };
  }

  it("SN-B4: drops a removal's words during its list read, and still moves focus", async () => {
    const { answer } = await removeBetaHoldingTheRead();
    press(button("Refresh"));
    expect(pageWords()).toBe(loadingWords);
    answer();
    await settle();
    expect(document.activeElement).toBe(button("Open Project alpha"));
    await pass(1000);
    expect(pageWords()).toBe(loadingWords);
    expect(seen).not.toContain(removalNote("beta"));
  });

  it("SN-B4: writes no removal words behind an add Sheet opened during the read", async () => {
    const { answer } = await removeBetaHoldingTheRead();
    await openAddSheet();
    answer();
    await pass(1000);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(seen).not.toContain(removalNote("beta"));
  });

  it("SN-B4: keeps a cancelled add's own wait when the removal's read answers in it", async () => {
    const { answer } = await removeBetaHoldingTheRead();
    await openAddSheet();
    cancel();
    expect(document.activeElement).toBe(add());
    await pass(100);
    answer();
    await settle();
    await pass(99);
    expect(pageWords()).not.toBe(cancelNote);
    await pass(1);
    expect(pageWords()).toBe(cancelNote);
    await pass(1000);
    expect(pageWords()).toBe(cancelNote);
    expect(seen).not.toContain(removalNote("beta"));
  });

  it("SN-B4: leaves no timer when the read answers after the workspace has gone", async () => {
    const { answer, unmount } = await removeBetaHoldingTheRead();
    // The words still wait for the read.
    expect(pageWords()).toBe("");
    unmount();
    answer();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("SN-B5: words that repeat the last ones", () => {
  it("SN-B5: empties the paragraph for a second cancel, then writes its words again", async () => {
    await openPage();
    for (const _time of ["first", "second"]) {
      await openAddSheet();
      cancel();
      expect(pageWords()).toBe("");
      await pass(199);
      expect(pageWords()).toBe("");
      await pass(1);
      expect(pageWords()).toBe(cancelNote);
    }
  });

  it("SN-B5: does the same for a blocked press repeated with no Sheet", async () => {
    await openPage({ names: withStuck });
    press(removeOf("stuck"));
    expect(pageWords()).toBe(blockedWords);
    await pass(1000);
    press(removeOf("stuck"));
    expect(pageWords()).toBe("");
    await pass(199);
    expect(pageWords()).toBe("");
    await pass(1);
    expect(pageWords()).toBe(blockedWords);
  });

  it("SN-B5: starts the wait again for a third press inside it", async () => {
    await openPage({ names: withStuck });
    press(removeOf("stuck"));
    await pass(1000);
    press(removeOf("stuck"));
    await pass(100);
    press(removeOf("stuck"));
    await pass(199);
    expect(pageWords()).toBe("");
    await pass(1);
    expect(pageWords()).toBe(blockedWords);
  });

  it("SN-B5: waits for a press that repeats the words from before a Sheet", async () => {
    await openPage({ names: withStuck });
    press(removeOf("stuck"));
    await openAddSheet();
    cancel();
    await pass(100);
    // The paragraph was emptied 100 ms ago: the same words now would not count as a change.
    press(removeOf("stuck"));
    await pass(199);
    expect(pageWords()).toBe("");
    await pass(1);
    expect(pageWords()).toBe(blockedWords);
    expect(seen).not.toContain(cancelNote);
  });

  it("SN-B5: writes a different blocked press at once", async () => {
    const { reads } = await openPage({ names: withStuck });
    press(removeOf("stuck"));
    press(removeOf("stuck"));
    expect(pageWords()).toBe("");
    reads.push(held<ProjectListResult>().promise);
    press(button("Refresh"));
    press(button("Refresh"));
    expect(pageWords()).toBe(loadingWords);
    await pass(1000);
    expect(pageWords()).toBe(loadingWords);
  });
});

describe("words announced while a Sheet is open", () => {
  it("keeps a removal that is busy twice announced at once in its Sheet", async () => {
    const words = "Busy. beta wasn't removed";
    await openPage({ answers: { "remove-from-list": busy } });
    press(removeOf("beta"));
    await settle();
    press(inSheet("Remove from list")[0]);
    await settle();
    expect([pageWords(), sheetWords()]).toEqual([words, words]);
    press(inSheet("Try again")[0]);
    for (let step = 0; step < 20; step += 1) {
      expect([pageWords(), sheetWords()]).toEqual([words, words]);
      await pass(20);
    }
    expect(screen.getByRole("heading", { name: "beta wasn't removed" })).toBeTruthy();
  });
});
