import {
  CanonicalProjectActivationResultSchema,
  CanonicalProjectSwitchResultSchema,
  decodeStrict,
  type HarnessStatus,
  ProjectConversationSaveResultSchema,
  ProjectIdSchema,
  ProjectListResultSchema,
  type ProjectRegistrationResult,
  ProjectRegistrationResultSchema,
  ProjectUpgradeResultSchema,
  projectUpgradeDiagnostics,
  type RendererRegistrationRequest,
} from "@slopstop/protocol";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { SlopStopApi } from "../../shared/desktop-api.js";
import { listedRepository } from "../add-repository/registration-fake.js";
import { App } from "../app.js";
import { exposeApi, readyApi, readyStatus } from "../test-api.js";

const ids = {
  chess: decodeStrict(ProjectIdSchema, "11111111-1111-4111-8111-111111111111"),
  beta: decodeStrict(ProjectIdSchema, "22222222-2222-4222-8222-222222222222"),
  gamma: decodeStrict(ProjectIdSchema, "33333333-3333-4333-8333-333333333333"),
};
type Name = keyof typeof ids;
const nameOf = (projectId: string) =>
  (Object.keys(ids) as Name[]).find((name) => ids[name] === projectId) ?? "chess";

/** An answer a call gives: a value to decode, a promise of one, or a call that fails. */
type Given = object | Promise<object> | "fails";
const given = async (answer: Given): Promise<object> => {
  if (answer === "fails") throw new Error("The call failed.");
  return answer;
};
const never = () => new Promise<never>(() => undefined);

/** An answer the test gives when it chooses. */
function later() {
  let settle: (answer: object) => void = () => undefined;
  const answer = new Promise<object>((resolve) => {
    settle = resolve;
  });
  return { answer, give: (value: object) => act(async () => settle(value)) };
}

const lostWriter = {
  code: "WRITER_UNAVAILABLE",
  message: "Another SlopStop process holds Project write authority.",
  retryable: true,
};
const opened = (request: object, access: "read-write" | "read-only" = "read-write") => ({
  status: "active",
  request,
  access,
  activationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  ...(access === "read-write"
    ? { writerGeneration: 1 }
    : { writerGeneration: null, diagnostic: lostWriter }),
});
const closeFailure = (code: string) => ({
  code,
  message: "Project activation resources could not be released.",
  retryable: code !== "WRITER_FENCE_STALE",
});
const damagedData = (request: object) => ({
  status: "safe-mode",
  request,
  identity: {
    storageId: ids.chess,
    generationId: ids.chess,
    canonicalDatabaseLineageId: null,
    runtimeDatabaseLineageId: null,
  },
  canonicalHealth: {
    status: "corrupt",
    diagnostic: { code: "DATABASE_CORRUPT", message: "Damaged." },
  },
  runtimeHealth: { status: "healthy" },
});

type Script = Readonly<{
  listed?: readonly Name[];
  /** The removal's answers, in turn; the last one repeats. */
  removals?: Given[];
  activate?: (request: Readonly<{ projectId: string }>, call: number) => Given;
  switchTo?: (request: object, call: number) => Given;
  save?: (request: object) => Given;
  upgrade?: SlopStopApi["upgradeProject"];
}>;

/** The app over a harness whose every answer the test writes. */
async function mount(script: Script = {}) {
  const shown = new Set<Name>(script.listed ?? ["chess", "beta"]);
  const removals = [...(script.removals ?? [])];
  let tell = (_status: HarnessStatus): void => undefined;
  const calls = { activate: 0, switched: 0 };
  const registerProject = vi.fn(
    async (_request: RendererRegistrationRequest): Promise<ProjectRegistrationResult> => {
      const next = removals.length > 1 ? removals.shift() : removals[0];
      const result = decodeStrict(
        ProjectRegistrationResultSchema,
        await given(next ?? { status: "broken", code: "INTERNAL_FAILURE" }),
      );
      if (result.status === "removed") shown.delete(nameOf(result.projectId));
      return result;
    },
  );
  const list = listedRepository();
  const [row] = list.status === "listed" ? list.projects : [];
  const listProjects = vi.fn(async () =>
    decodeStrict(ProjectListResultSchema, {
      ...list,
      projects: [...shown].map((name) => ({ ...row, projectId: ids[name], name })),
    }),
  );
  const activateProject = vi.fn(async (request: Readonly<{ projectId: string }>) => {
    calls.activate += 1;
    return decodeStrict(
      CanonicalProjectActivationResultSchema,
      await given(script.activate?.(request, calls.activate) ?? opened(request)),
    );
  });
  const switchProject = vi.fn(async (request: Readonly<{ to: object }>) => {
    calls.switched += 1;
    return decodeStrict(
      CanonicalProjectSwitchResultSchema,
      await given(
        script.switchTo?.(request, calls.switched) ?? {
          status: "target-result",
          sourceReleased: true,
          request,
          target: opened(request.to),
        },
      ),
    );
  });
  exposeApi(
    readyApi({
      listProjects,
      registerProject,
      activateProject,
      switchProject,
      subscribeHarnessStatus: (listener) => {
        tell = listener;
        return () => undefined;
      },
      ...(script.upgrade === undefined ? {} : { upgradeProject: script.upgrade }),
      ...(script.save === undefined
        ? {}
        : {
            saveConversationMessage: async (request) =>
              decodeStrict(
                ProjectConversationSaveResultSchema,
                await given(script.save?.(request) ?? never()),
              ),
          }),
    }),
  );
  render(<App />);
  const user = userEvent.setup();
  await screen.findByRole("button", { name: "Add existing repository" });
  const press = async (name: string) => user.click(await screen.findByRole("button", { name }));
  return {
    user,
    registerProject,
    listProjects,
    activateProject,
    switchProject,
    press,
    openProject: async (name: Name) => {
      await press(`Open Project ${name}`);
      await screen.findByRole("heading", { level: 2, name: `Project ${name}` });
    },
    askRemoval: async (name: Name) => {
      await press(`Remove ${name} from list`);
      await heading(`Remove ${name} from the list?`);
    },
    become: (status: HarnessStatus) => act(async () => tell(status)),
    /** Puts a Project back in the harness's list and reads it again. */
    addAgain: async (name: Name) => {
      shown.add(name);
      await press("Refresh");
      await screen.findByRole("button", { name: `Open Project ${name}` });
    },
  };
}
type Page = Awaited<ReturnType<typeof mount>>;

const button = (name: string) => screen.getByRole("button", { name });
const heading = (name: string) => screen.findByRole("heading", { level: 2, name });
const dialog = () => screen.getByRole("dialog");
const inDialog = (name: string) => within(dialog()).getByRole("button", { name });
const centre = () => within(screen.getByRole("region", { name: "Project workspace" }));
const footButtons = () =>
  [...(dialog().querySelector("footer:last-of-type")?.querySelectorAll("button") ?? [])].map(
    (control) => control.textContent,
  );
const questionLines = () =>
  within(dialog())
    .getAllByRole("listitem")
    .map((line) => line.textContent?.trim());
/** The state line of a row, read from its Open button: the name, then the line. */
const rowLine = (name: Name) =>
  screen
    .getByRole("button", { name: new RegExp(`^Open Project ${name}`) })
    .textContent?.slice(name.length);

/** The dialog's own polite live paragraph, which a screen reader hears. */
const sheetWords = () => dialog().querySelector("[aria-live=polite]")?.textContent;
/** The page's hidden polite live paragraph. */
function pageLive(): HTMLElement {
  const live = [...document.querySelectorAll<HTMLElement>("main p[aria-live=polite]")].find(
    (paragraph) => paragraph.id === "",
  );
  if (live === undefined) throw new Error("The live paragraph is missing.");
  return live;
}

const closingLine = "It's open now, so Ragnarok closes it first.";
const today = [
  "It disappears from your Projects list.",
  "Its Ragnarok data stays saved on this computer.",
  "The repository and its files are not changed.",
  "Adding the same folder again brings this Project back: the same Project, not a copy.",
];
const draftLine = "Your unsaved message is kept only until Ragnarok closes.";
const notClosedTitle = "This Project couldn't be closed";
const notClosedLine = "Couldn't be closed";
const maybeOpenLine = "May still be open";
const closedNote = (name: Name) =>
  `${name} was closed and removed from the list. Its data is still saved; adding its folder again brings it back.`;
const plainNote = (name: Name) =>
  `${name} was removed from the list. Its data is still saved; adding its folder again brings it back.`;
const selectionUnknown =
  "Project selection could not be confirmed. Refresh the connection before trying again.";

const removed = (name: Name) => ({ status: "removed", projectId: ids[name] });
const closedAndRemoved = (name: Name) => ({ ...removed(name), closed: true });
const notClosed = (name: Name, code = "WRITER_LEASE_UNLOCK_FAILED") => ({
  status: "not-closed",
  projectId: ids[name],
  diagnostic: closeFailure(code),
});
const closedNotRemoved = (failure: object) => ({
  status: "closed-not-removed",
  projectId: ids.chess,
  failure,
});
const busy = { status: "unavailable", code: "REGISTRY_BUSY" };
const stillHeld = { status: "rejected", code: "PROJECT_ACTIVE" };

const removalOf = (name: Name, closeFirst = false) => ({
  step: "remove-from-list",
  projectId: ids[name],
  ...(closeFirst ? { closeFirst: true } : {}),
});
const releaseFails = (request: object) => ({
  status: "release-failed",
  request,
  diagnostic: closeFailure("WRITER_LEASE_UNLOCK_FAILED"),
});

/** chess is open and its removal is asked for and confirmed with the consent. */
async function closeAndRemoveChess(script: Script) {
  const page = await mount(script);
  await page.openProject("chess");
  await page.askRemoval("chess");
  await page.user.click(inDialog("Close and remove"));
  return page;
}

/** Leaves the Sheet, opens `name` and says which call did it, with the Project it came from. */
async function opensNext(page: Page, name: Name, leave?: string) {
  if (leave !== undefined) await page.user.click(inDialog(leave));
  const before = {
    activate: page.activateProject.mock.calls.length,
    switched: page.switchProject.mock.calls.length,
  };
  await page.press(`Open Project ${name}`);
  await waitFor(() =>
    expect(page.activateProject.mock.calls.length + page.switchProject.mock.calls.length).toBe(
      before.activate + before.switched + 1,
    ),
  );
  if (page.activateProject.mock.calls.length > before.activate) return "opening";
  const request = page.switchProject.mock.calls.at(-1)?.[0];
  return `switch from ${nameOf(Object(request).from.projectId)}`;
}

const expectNoProjectInView = () => {
  expect(centre().getByRole("heading", { level: 2, name: "Choose a Project" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Project / })).toBeNull();
};

describe("the question of a removal", () => {
  async function expectClosingQuestion(page: Page) {
    const remove = button("Remove chess from list");
    expect(remove.getAttribute("aria-disabled")).toBeNull();
    expect(remove.getAttribute("aria-describedby")).toBeNull();
    await page.askRemoval("chess");
    expect(questionLines()).toEqual([closingLine, ...today]);
    expect(footButtons()).toEqual(["Cancel", "Close and remove"]);
  }

  it.each([["Cancel"], ["Esc"]])(
    "B12: says that the open Project is closed first; %s sends nothing",
    async (way) => {
      const page = await mount({ listed: ["chess"] });
      await page.openProject("chess");
      await expectClosingQuestion(page);
      if (way === "Esc") await page.user.keyboard("{Escape}");
      else
        await page.user.click(within(dialog()).getAllByRole("button", { name: way })[1] as never);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(page.registerProject).not.toHaveBeenCalled();
      expect(rowLine("chess")).toBe("Open");
      expect(document.activeElement).toBe(button("Remove chess from list"));
    },
  );

  it("B12: says the same for a Project open read-only", async () => {
    const page = await mount({ activate: (request) => opened(request, "read-only") });
    await page.openProject("chess");
    await expectClosingQuestion(page);
  });

  it("B12: says the same for one that couldn't be closed, in view and out of view", async () => {
    const page = await mount({
      switchTo: (request, call) => (call === 1 ? releaseFails(request) : "fails"),
    });
    await page.openProject("chess");
    await page.press("Open Project beta");
    await centre().findByText(notClosedTitle);
    expect(rowLine("chess")).toBe(notClosedLine);
    await expectClosingQuestion(page);
    await page.user.keyboard("{Escape}");
    await page.press("Open Project beta");
    await screen.findByText(selectionUnknown);
    expectNoProjectInView();
    expect(rowLine("chess")).toBe(notClosedLine);
    await expectClosingQuestion(page);
  });

  it("B12: asks as before for a Project that is not open", async () => {
    const page = await mount({ removals: [never()] });
    await page.openProject("chess");
    await expectClosingQuestion(page);
    await page.user.keyboard("{Escape}");
    await page.askRemoval("beta");
    expect(questionLines()).toEqual(today);
    expect(footButtons()).toEqual(["Cancel", "Remove from list"]);
    await page.user.click(inDialog("Remove from list"));
    expect(await within(dialog()).findByText("Removing from the list…")).toBeTruthy();
    expect(page.registerProject).toHaveBeenCalledWith(removalOf("beta"));
  });

  it("B12: asks as before for a Project in view whose data is damaged", async () => {
    const page = await mount({
      activate: (request, call) => (call === 1 ? opened(request) : damagedData(request)),
    });
    await page.openProject("chess");
    await expectClosingQuestion(page);
    await page.user.keyboard("{Escape}");
    await page.become({ ...readyStatus, attempt: 2 });
    await page.openProject("chess");
    await centre().findByText("Saved data is damaged");
    await page.askRemoval("chess");
    expect(questionLines()).toEqual(today);
    expect(footButtons()).toEqual(["Cancel", "Remove from list"]);
  });

  it("B12: sends the consent and says that it closes and removes", async () => {
    const page = await closeAndRemoveChess({ removals: [never()] });
    expect(await within(dialog()).findByText("Closing and removing from the list…")).toBeTruthy();
    expect(within(dialog()).queryByText("Removing from the list…")).toBeNull();
    expect(page.registerProject.mock.calls).toEqual([[removalOf("chess", true)]]);
  });

  it("B12: waits and says why while another Project opens", async () => {
    const page = await mount({ switchTo: () => never() });
    await page.openProject("chess");
    const remove = button("Remove chess from list");
    expect(remove.getAttribute("aria-disabled")).toBeNull();
    await page.press("Open Project beta");
    await waitFor(() => expect(remove.getAttribute("aria-disabled")).toBe("true"));
    await page.user.click(remove);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pageLive().textContent).toBe(
      "A Project is being opened or updated. Try again when it finishes.",
    );
  });

  it("B12: waits and says why while the Project itself is updated", async () => {
    const updateDue = (request: object) => ({
      ...damagedData(request),
      canonicalHealth: {
        status: "migration-required",
        diagnostic: { code: "DATABASE_MIGRATION_REQUIRED", message: "Older." },
      },
    });
    const page = await mount({
      activate: (request, call) => (call === 1 ? opened(request) : updateDue(request)),
      upgrade: never,
    });
    await page.openProject("chess");
    await expectClosingQuestion(page);
    await page.user.keyboard("{Escape}");
    await page.become({ ...readyStatus, attempt: 2 });
    await page.press("Open Project chess");
    await waitFor(() => expect(rowLine("chess")).toBe("Updating…"));
    const remove = button("Remove chess from list");
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    await page.user.click(remove);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pageLive().textContent).toBe(
      "A Project is being opened or updated. Try again when it finishes.",
    );
  });
});

describe("the unsaved message in the question", () => {
  const write = async (page: Page, text: string) =>
    page.user.type(await screen.findByRole("textbox", { name: "Message" }), text);

  it("B23: says how long it is kept, and it is back once the Project is", async () => {
    const page = await mount({ removals: [closedAndRemoved("chess")] });
    await page.openProject("chess");
    await write(page, "Draft");
    await page.askRemoval("chess");
    expect(questionLines()).toEqual([closingLine, ...today, draftLine]);
    await page.user.click(inDialog("Close and remove"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await page.addAgain("chess");
    await page.openProject("chess");
    const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    expect(composer.value).toBe("Draft");
  });

  it("B23: says nothing of a message that is only blank space", async () => {
    const page = await mount();
    await page.openProject("chess");
    await write(page, "  ");
    await page.askRemoval("chess");
    expect(questionLines()).toEqual([closingLine, ...today]);
  });

  it("B23: says it for a Project that is not open and holds a text", async () => {
    const page = await mount();
    await page.openProject("chess");
    await write(page, "Draft");
    await page.openProject("beta");
    await page.askRemoval("chess");
    expect(questionLines()).toEqual([...today, draftLine]);
  });

  it.each([
    { how: "goes when the save answers saved", fails: false },
    { how: "stays when the save fails", fails: true },
  ])("B23: shows the line while the text is being saved; it $how", async ({ fails }) => {
    const save = later();
    let request: object = {};
    const page = await mount({
      save: (sent) => {
        request = sent;
        return save.answer;
      },
    });
    await page.openProject("chess");
    await write(page, "Draft");
    await page.press("Save locally");
    await page.askRemoval("chess");
    expect(questionLines()).toEqual([closingLine, ...today, draftLine]);
    await save.give(
      fails
        ? {
            status: "unavailable",
            request,
            diagnostic: {
              code: "PROJECT_STORAGE_UNAVAILABLE",
              message: "Project Storage is unavailable.",
              retryable: true,
            },
          }
        : {
            status: "saved",
            request,
            conversationMessageId: "66666666-6666-4666-8666-000000000001",
            cursor: 1,
            revision: 1,
            savedAt: "2026-12-31T12:00:00.000Z",
            replayed: false,
          },
    );
    await waitFor(() =>
      expect(questionLines()).toEqual([closingLine, ...today, ...(fails ? [draftLine] : [])]),
    );
  });
});

describe("after the Project was closed and removed", () => {
  it("B18: says so once, shows no Project and opens the next one by an opening", async () => {
    const page = await mount({ removals: [closedAndRemoved("chess")] });
    await page.openProject("chess");
    await page.askRemoval("chess");
    const words: string[] = [];
    const observer = new MutationObserver(() => words.push(pageLive().textContent ?? ""));
    observer.observe(pageLive(), { childList: true, subtree: true, characterData: true });
    await page.user.click(inDialog("Close and remove"));
    const note = await centre().findByText(closedNote("chess"), { selector: "p[role=status]" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expectNoProjectInView();
    expect(
      note.compareDocumentPosition(await heading("Choose a Project")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(button("Open Project beta")));
    expect(screen.queryByRole("button", { name: "Open Project chess" })).toBeNull();
    await waitFor(() => expect(pageLive().textContent).toBe(closedNote("chess")));
    observer.disconnect();
    expect(words.filter((text) => text !== "")).toEqual([closedNote("chess")]);
    expect(await opensNext(page, "beta")).toBe("opening");
  });

  it("B18: shows no Project already while the list is read again", async () => {
    const answer = later();
    const page = await closeAndRemoveChess({ removals: [answer.answer] });
    page.listProjects.mockImplementation(never);
    expect(centre().getByRole("heading", { level: 2, name: "Project chess" })).toBeTruthy();
    await answer.give(closedAndRemoved("chess"));
    await centre().findByText(closedNote("chess"));
    expectNoProjectInView();
  });

  it("B18: gives focus to Add when it was the only Project", async () => {
    await closeAndRemoveChess({ listed: ["chess"], removals: [closedAndRemoved("chess")] });
    await centre().findByText(closedNote("chess"));
    await waitFor(() => expect(document.activeElement).toBe(button("Add existing repository")));
  });

  it("B18: keeps the earlier note when the harness closed nothing, and shows no Project", async () => {
    const page = await closeAndRemoveChess({ removals: [removed("chess")] });
    await centre().findByText(plainNote("chess"));
    expectNoProjectInView();
    expect(await opensNext(page, "beta")).toBe("opening");
  });

  it("B18: keeps the open Project in view when another one is removed", async () => {
    const page = await mount({ listed: ["chess", "beta", "gamma"], removals: [removed("beta")] });
    await page.openProject("chess");
    await page.askRemoval("beta");
    await page.user.click(inDialog("Remove from list"));
    await centre().findByText(plainNote("beta"));
    expect(centre().getByRole("heading", { level: 2, name: "Project chess" })).toBeTruthy();
    await page.askRemoval("chess");
    expect(questionLines()).toEqual([closingLine, ...today]);
    await page.user.keyboard("{Escape}");
    expect(await opensNext(page, "gamma")).toBe("switch from chess");
  });

  it("B2: gives the focus to the next row that can be opened, past the open Project", async () => {
    const page = await mount({ listed: ["chess", "beta", "gamma"], removals: [removed("chess")] });
    await page.openProject("beta");
    await page.askRemoval("chess");
    await page.user.click(inDialog("Remove from list"));
    await centre().findByText(plainNote("chess"));
    expect(button("Open Project beta").getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button("Open Project gamma"));
  });

  it("B18: still says that another one couldn't be closed", async () => {
    const page = await mount({
      listed: ["chess", "beta"],
      removals: [removed("beta")],
      switchTo: releaseFails,
    });
    await page.openProject("chess");
    await page.press("Open Project beta");
    await centre().findByText(notClosedTitle);
    await page.askRemoval("beta");
    await page.user.click(inDialog("Remove from list"));
    await centre().findByText(plainNote("beta"));
    expect(await screen.findByRole("button", { name: "Open Project chess" })).toBeTruthy();
    expect(rowLine("chess")).toBe(notClosedLine);
    await page.askRemoval("chess");
    expect(questionLines()).toEqual([closingLine, ...today]);
  });

  it("B18: forgets a close that failed once the Project was removed", async () => {
    const page = await mount({
      removals: [closedAndRemoved("chess")],
      switchTo: releaseFails,
    });
    await page.openProject("chess");
    await page.press("Open Project beta");
    await centre().findByText(notClosedTitle);
    await page.askRemoval("chess");
    await page.user.click(inDialog("Close and remove"));
    await centre().findByText(closedNote("chess"));
    await page.addAgain("chess");
    expect(rowLine("chess")).toBe("Ready to open");
    await page.askRemoval("chess");
    expect(questionLines()).toEqual(today);
  });
});

type Outcome = Readonly<{
  word: string;
  title: string;
  lines: readonly string[];
  reference: string;
  tone: "warn" | "error" | "broken";
  buttons: readonly string[];
}>;
/** One outcome, whole: its word, title, every line, reference, buttons, tone and announcement. */
async function expectOutcome(expected: Outcome) {
  const title = await heading(expected.title);
  expect(document.activeElement).toBe(title);
  const plate = title.closest<HTMLElement>("[data-tone]");
  expect(plate?.getAttribute("data-tone")).toBe(expected.tone);
  const lines = [...(plate?.querySelectorAll("p") ?? [])].map((line) => line.textContent);
  expect(lines).toEqual([expected.word, ...expected.lines, `Reference: ${expected.reference}`]);
  expect(footButtons()).toEqual(expected.buttons);
  await waitFor(() => expect(sheetWords()).toBe(`${expected.word}. ${expected.title}`));
}

describe("when the Project could not be closed", () => {
  const outcome: Outcome = {
    word: "Not closed",
    title: "chess couldn't be closed",
    lines: ["It's still in your list, and nothing can be saved in it."],
    reference: "WRITER_LEASE_UNLOCK_FAILED",
    tone: "error",
    buttons: ["Cancel", "Try again"],
  };

  it("B19: says so, shows why in the centre, and tries the same removal again", async () => {
    const page = await closeAndRemoveChess({
      removals: [notClosed("chess"), closedAndRemoved("chess")],
    });
    await expectOutcome(outcome);
    const view = centre();
    expect(view.getByRole("heading", { level: 2, name: "Project chess" })).toBeTruthy();
    expect(within(view.getByRole("alert")).getByText(notClosedTitle)).toBeTruthy();
    expect(view.getByText("Project activation resources could not be released.")).toBeTruthy();
    expect(view.getByText("Reference: WRITER_LEASE_UNLOCK_FAILED")).toBeTruthy();
    expect(rowLine("chess")).toBe(notClosedLine);
    await page.user.click(inDialog("Try again"));
    await centre().findByText(closedNote("chess"));
    expect(page.registerProject.mock.calls).toEqual([
      [removalOf("chess", true)],
      [removalOf("chess", true)],
    ]);
    expectNoProjectInView();
    expect(await opensNext(page, "beta")).toBe("opening");
  });

  it("B7: says it again, in a new alert, when a removal cannot close it either", async () => {
    const page = await mount({ switchTo: releaseFails, removals: [notClosed("chess")] });
    await page.openProject("chess");
    await page.press("Open Project beta");
    await centre().findByText(notClosedTitle);
    const alert = centre().getByRole("alert");
    await page.askRemoval("chess");
    expect(centre().getByRole("alert")).toBe(alert);
    await page.user.click(inDialog("Close and remove"));
    await expectOutcome(outcome);
    const again = centre().getByRole("alert");
    expect(again).not.toBe(alert);
    expect(again.textContent).toBe(alert.textContent);
  });

  it("B19: offers no new try when it cannot work", async () => {
    await closeAndRemoveChess({ removals: [notClosed("chess", "WRITER_FENCE_STALE")] });
    await expectOutcome({
      ...outcome,
      lines: [
        "It's still in your list, and nothing can be saved in it. Restart Ragnarok, then remove it.",
      ],
      reference: "WRITER_FENCE_STALE",
      buttons: ["Back to Projects"],
    });
    expect(centre().getByText(notClosedTitle)).toBeTruthy();
    expect(centre().queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("B7: offers no new try in the centre with no activation of the Project left", async () => {
    // The window opened chess without saving, so it holds no activation; the harness still does.
    const page = await mount({ activate: damagedData, removals: [stillHeld, notClosed("chess")] });
    await page.openProject("chess");
    await page.askRemoval("chess");
    await page.user.click(inDialog("Remove from list"));
    await page.user.click(
      await within(dialog()).findByRole("button", { name: "Close and remove" }),
    );
    await expectOutcome(outcome);
    await page.user.click(inDialog("Cancel"));
    expect(
      centre().getByText("Nothing can be saved in it now. Restart Ragnarok, then open it again."),
    ).toBeTruthy();
    expect(centre().queryByRole("button", { name: "Try again" })).toBeNull();
    expect(button("Open Project chess").parentElement?.textContent).toContain(
      "Couldn't be closed. Restart Ragnarok, then open it again.",
    );
  });

  it("B6: keeps a failed update through a removal that finds the Project held", async () => {
    const failure = projectUpgradeDiagnostics.alreadyActive;
    const page = await mount({
      activate: (request) => ({
        ...damagedData(request),
        canonicalHealth: {
          status: "migration-required",
          diagnostic: { code: "DATABASE_MIGRATION_REQUIRED", message: "Older." },
        },
      }),
      upgrade: async (request) =>
        decodeStrict(ProjectUpgradeResultSchema, {
          status: "rejected",
          request,
          diagnostic: failure,
        }),
      removals: [stillHeld],
    });
    await page.press("Open Project chess");
    await centre().findByText("The update didn't work");
    const alert = centre().getByRole("alert");
    await page.askRemoval("chess");
    await page.user.click(inDialog("Remove from list"));
    await within(dialog()).findByRole("button", { name: "Close and remove" });
    await page.user.keyboard("{Escape}");
    // The same element: nothing reads it out again.
    expect(centre().getByRole("alert")).toBe(alert);
    expect(rowLine("chess")).toBe("Update didn't finish");
    expect(button("Open Project chess").closest("li")?.getAttribute("data-tone")).toBe("broken");
    expect(centre().getByText("The update didn't work")).toBeTruthy();
    expect(centre().getByText("Restart Ragnarok, then open this Project again.")).toBeTruthy();
  });

  it("B19: leaves the centre as it is when the Project was not in view", async () => {
    const page = await mount({
      activate: () => "fails",
      removals: [stillHeld, notClosed("chess")],
    });
    await page.press("Open Project chess");
    await screen.findByText(selectionUnknown);
    await page.askRemoval("chess");
    await page.user.click(inDialog("Remove from list"));
    await page.user.click(
      await within(dialog()).findByRole("button", { name: "Close and remove" }),
    );
    await expectOutcome(outcome);
    expectNoProjectInView();
    expect(rowLine("chess")).toBe(notClosedLine);
  });

  it("B19: opens the next Project by a switch from it, as after any close that failed", async () => {
    const page = await closeAndRemoveChess({ removals: [notClosed("chess")] });
    await expectOutcome(outcome);
    expect(await opensNext(page, "beta", "Cancel")).toBe("switch from chess");
  });
});

describe("when the Project was closed but is still in the list", () => {
  const busyOutcome: Outcome = {
    word: "Busy",
    title: "chess was closed, but not removed",
    lines: [
      "Another Ragnarok window is updating your Projects. Wait a moment, then try again.",
      "Your list was not changed.",
    ],
    reference: "REGISTRY_BUSY",
    tone: "warn",
    buttons: ["Cancel", "Try again"],
  };

  it("B20: says both, and the new try only takes it out of the list", async () => {
    const page = await closeAndRemoveChess({
      removals: [closedNotRemoved(busy), removed("chess")],
    });
    await expectOutcome(busyOutcome);
    expectNoProjectInView();
    expect(rowLine("chess")).toBe("Ready to open");
    await page.user.click(inDialog("Try again"));
    await centre().findByText(plainNote("chess"));
    expect(page.registerProject.mock.calls).toEqual([
      [removalOf("chess", true)],
      [removalOf("chess")],
    ]);
  });

  it("B20: opens the next Project by an opening after Cancel", async () => {
    const page = await closeAndRemoveChess({ removals: [closedNotRemoved(busy)] });
    await expectOutcome(busyOutcome);
    expect(await opensNext(page, "beta", "Cancel")).toBe("opening");
  });

  it("B20: forgets an opening that had failed before", async () => {
    const page = await mount({
      activate: () => "fails",
      removals: [stillHeld, closedNotRemoved(busy)],
    });
    await page.press("Open Project chess");
    await screen.findByText(selectionUnknown);
    await page.askRemoval("chess");
    await page.user.click(inDialog("Remove from list"));
    await page.user.click(
      await within(dialog()).findByRole("button", { name: "Close and remove" }),
    );
    await expectOutcome(busyOutcome);
    expect(rowLine("chess")).toBe("Ready to open");
    expect(screen.queryByText(selectionUnknown)).toBeNull();
  });

  it.each([["REGISTRY_SCHEMA_UNKNOWN"], ["REGISTRY_SCHEMA_NEWER"], ["REGISTRY_CORRUPT"]])(
    "B20: says both when the saved list is damaged (%s)",
    async (code) => {
      const page = await closeAndRemoveChess({
        removals: [closedNotRemoved({ status: "broken", code })],
      });
      const reads = page.listProjects.mock.calls.length;
      await expectOutcome({
        word: "Not removed",
        title: "Saved Projects can't be updated",
        lines: [
          "chess was closed, but is still in your list. The saved list is damaged, or a newer Ragnarok wrote it, so nothing was removed, changed or reset.",
        ],
        reference: code,
        tone: "broken",
        buttons: ["Back to Projects"],
      });
      expectNoProjectInView();
      expect(rowLine("chess")).toBe("Ready to open");
      expect(page.listProjects.mock.calls.length).toBe(reads);
    },
  );

  it.each([
    { status: "broken", code: "INTERNAL_FAILURE" },
    { status: "pending-recovery", code: "REGISTRY_MISSING_WITH_WITNESS" },
    { status: "pending-recovery", code: "OBSERVER_CLEANUP_UNCONFIRMED" },
    { status: "rejected", code: "PROJECT_NOT_FOUND" },
    { status: "rejected", code: "REGISTRATION_INCOMPLETE" },
    { status: "rejected", code: "REGISTRATION_IDEMPOTENCY_CONFLICT" },
  ])("B20: says both for any other failure, and reads the list again ($code)", async (failure) => {
    const page = await mount({ removals: [closedNotRemoved(failure)] });
    await page.openProject("chess");
    await page.askRemoval("chess");
    const reads = page.listProjects.mock.calls.length;
    await page.user.click(inDialog("Close and remove"));
    await expectOutcome({
      word: "Unknown result",
      title: "Ragnarok couldn't confirm what happened",
      lines: [
        "chess was closed, but Ragnarok couldn't confirm that it left the list. Check your Projects list before trying again.",
      ],
      reference: failure.code,
      tone: "broken",
      buttons: ["Back to Projects"],
    });
    expectNoProjectInView();
    await waitFor(() => expect(page.listProjects.mock.calls.length).toBe(reads + 1));
  });
});

describe("a Project that the harness holds without the window knowing", () => {
  /** chess got no answer to its opening; its removal is asked for, and refused as still held. */
  async function refusedChess(script: Script) {
    const page = await mount({ activate: () => "fails", ...script });
    await page.press("Open Project chess");
    await screen.findByText(selectionUnknown);
    expect(rowLine("chess")).toBe("Didn't finish opening");
    await page.askRemoval("chess");
    expect(questionLines()).toEqual(today);
    await page.user.click(inDialog("Remove from list"));
    await within(dialog()).findByRole("button", { name: "Close and remove" });
    return page;
  }

  it("B21: asks again, now saying that it is closed, and then removes it", async () => {
    const page = await refusedChess({
      activate: (request, call) => (call === 1 ? "fails" : opened(request)),
      removals: [stillHeld, closedAndRemoved("chess")],
    });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(document.activeElement).toBe(await heading("Remove chess from the list?"));
    expect(questionLines()).toEqual([closingLine, ...today]);
    expect(footButtons()).toEqual(["Cancel", "Close and remove"]);
    await waitFor(() => expect(sheetWords()).toBe(closingLine));
    await page.user.click(inDialog("Close and remove"));
    await centre().findByText(closedNote("chess"));
    expect(page.registerProject.mock.calls).toEqual([
      [removalOf("chess")],
      [removalOf("chess", true)],
    ]);
    expect(screen.queryByText(selectionUnknown)).toBeNull();
    expectNoProjectInView();
    expect(await opensNext(page, "beta")).toBe("opening");
  });

  it("B21: opens the next one by an opening when it was open, out of view", async () => {
    const page = await mount({ removals: [stillHeld, closedAndRemoved("chess")] });
    await page.openProject("chess");
    // Another window took it out of the list, and then it came back.
    page.listProjects.mockResolvedValueOnce(
      decodeStrict(ProjectListResultSchema, { status: "listed", projects: [], hiddenCount: 1 }),
    );
    await page.press("Refresh");
    await heading("Choose a Project");
    await page.addAgain("chess");
    await page.askRemoval("chess");
    await page.user.click(inDialog("Remove from list"));
    await page.user.click(
      await within(dialog()).findByRole("button", { name: "Close and remove" }),
    );
    await centre().findByText(closedNote("chess"));
    expect(await opensNext(page, "beta")).toBe("opening");
  });

  it("B21: the answer about the held one ends the doubt about the other", async () => {
    const page = await mount({
      listed: ["chess", "beta"],
      switchTo: () => "fails",
      removals: [stillHeld],
    });
    await page.openProject("beta");
    await page.press("Open Project chess");
    await screen.findByText(selectionUnknown);
    expect(rowLine("beta")).toBe(maybeOpenLine);
    await page.askRemoval("chess");
    await page.user.click(inDialog("Remove from list"));
    await within(dialog()).findByRole("button", { name: "Close and remove" });
    await page.user.keyboard("{Escape}");
    expect(rowLine("chess")).toBe(maybeOpenLine);
    expect(rowLine("beta")).toBe("Ready to open");
  });

  it("B21: the answer about the held one takes the other out of view and out of the next opening", async () => {
    const page = await mount({
      listed: ["chess", "beta", "gamma"],
      removals: [stillHeld],
      // An answer that contradicts itself: beta opened, and chess was not released.
      switchTo: (request) => ({
        status: "target-result",
        sourceReleased: false,
        request,
        target: opened(Object(request).to),
      }),
    });
    await page.openProject("chess");
    await page.press("Open Project beta");
    await screen.findByText(selectionUnknown);
    expect(centre().getByRole("heading", { level: 2, name: "Project chess" })).toBeTruthy();
    await page.askRemoval("beta");
    await page.user.click(inDialog("Remove from list"));
    await within(dialog()).findByRole("button", { name: "Close and remove" });
    await page.user.keyboard("{Escape}");
    expectNoProjectInView();
    expect(rowLine("chess")).toBe("Ready to open");
    expect(await opensNext(page, "gamma")).toBe("opening");
  });

  it("B21: the answer about the held one leaves another in view that is not open", async () => {
    const page = await mount({
      removals: [stillHeld, notClosed("chess")],
      activate: (request, call) =>
        call === 1
          ? damagedData(request)
          : {
              status: "rejected",
              request,
              diagnostic: {
                code: "PROJECT_ALREADY_ACTIVE",
                message: "A Project activation already owns this harness session.",
                retryable: false,
              },
            },
    });
    await page.openProject("beta");
    await page.press("Open Project chess");
    await screen.findByText(/^PROJECT_ALREADY_ACTIVE: /);
    const block = centre().getByRole("heading", { level: 3 }).parentElement;
    await page.askRemoval("chess");
    await page.user.click(inDialog("Remove from list"));
    await page.user.click(
      await within(dialog()).findByRole("button", { name: "Close and remove" }),
    );
    await heading("chess couldn't be closed");
    expect(centre().getByRole("heading", { level: 2, name: "Project beta" })).toBeTruthy();
    // The same element: a close that failed elsewhere reads nothing of beta out again.
    expect(centre().getByRole("heading", { level: 3 }).parentElement).toBe(block);
  });

  it("B21: keeps it listed after Cancel, and its row says that it may be open", async () => {
    const page = await refusedChess({ removals: [stillHeld] });
    await page.user.keyboard("{Escape}");
    expect(page.registerProject).toHaveBeenCalledTimes(1);
    expect(rowLine("chess")).toBe(maybeOpenLine);
  });

  it("B21: keeps the earlier outcome for a refusal that had the consent", async () => {
    await closeAndRemoveChess({ removals: [stillHeld] });
    await expectOutcome({
      word: "Not removed",
      title: "chess wasn't removed",
      lines: ["Ragnarok couldn't remove it from the list.", "Your list was not changed."],
      reference: "PROJECT_ACTIVE",
      tone: "error",
      buttons: ["Back to Projects"],
    });
    expect(centre().getByRole("heading", { level: 2, name: "Project chess" })).toBeTruthy();
  });
});

describe("when nobody knows what the removal did", () => {
  const unknown = (reference: string, what: string): Outcome => ({
    word: "Unknown result",
    title: "Ragnarok couldn't confirm what happened",
    lines: [`${what} Check your Projects list before trying again.`],
    reference,
    tone: "broken",
    buttons: ["Back to Projects"],
  });
  const unexplained = (reference: string) =>
    unknown(reference, "Ragnarok got an answer it can't explain.");
  const noAnswer = unknown("NO_ANSWER", "Ragnarok got no answer for this step.");

  it("B22: claims neither a close nor an open Project when the call fails", async () => {
    const page = await mount({ removals: ["fails"] });
    await page.openProject("chess");
    await page.askRemoval("chess");
    const reads = page.listProjects.mock.calls.length;
    await page.user.click(inDialog("Close and remove"));
    await expectOutcome(noAnswer);
    await waitFor(() => expect(page.listProjects.mock.calls.length).toBe(reads + 1));
    expectNoProjectInView();
    await screen.findByRole("button", { name: "Open Project chess" });
    expect(rowLine("chess")).toBe(maybeOpenLine);
    expect(await opensNext(page, "beta", "Back to Projects")).toBe("opening");
  });

  it("B22: changes nothing in view when the plain removal gets no answer", async () => {
    const page = await mount({ removals: ["fails"] });
    await page.openProject("chess");
    await page.askRemoval("beta");
    await page.user.click(inDialog("Remove from list"));
    await expectOutcome(noAnswer);
    expect(centre().getByRole("heading", { level: 2, name: "Project chess" })).toBeTruthy();
    await screen.findByRole("button", { name: "Open Project beta" });
    expect(rowLine("beta")).toBe("Ready to open");
    expect(rowLine("chess")).toBe("Open");
    await page.user.click(inDialog("Back to Projects"));
    await page.askRemoval("chess");
    expect(questionLines()).toEqual([closingLine, ...today]);
  });

  it("B22: still says that it couldn't be closed when that was known", async () => {
    const page = await closeAndRemoveChess({ removals: [notClosed("chess"), "fails"] });
    await heading("chess couldn't be closed");
    await page.user.click(inDialog("Try again"));
    await expectOutcome(noAnswer);
    expectNoProjectInView();
    await screen.findByRole("button", { name: "Open Project chess" });
    expect(rowLine("chess")).toBe(notClosedLine);
  });

  it.each([
    { status: "broken", code: "PROJECT_REGISTRATION_TRANSPORT_FAILED" },
    { status: "unavailable", code: "PROJECT_REGISTRATION_UNAVAILABLE" },
    { status: "unavailable", code: "IDENTITY_CAPABILITY_UNAVAILABLE" },
    { status: "unavailable", code: "REPOSITORY_INACCESSIBLE" },
    { status: "unavailable", code: "REPOSITORY_TRUST_REQUIRED" },
    { status: "unavailable", code: "GIT_UNAVAILABLE" },
    { status: "unavailable", code: "GIT_CONFIRMATION_REQUIRED" },
    { status: "unavailable", code: "OBSERVATION_LIMIT_EXCEEDED" },
    { status: "unavailable", code: "GIT_QUERY_FAILED", exitCode: 128 },
    { status: "rejected", code: "REPOSITORY_NOT_FOUND" },
    { status: "rejected", code: "OBSERVATION_INVALID" },
    { status: "rejected", code: "REPOSITORY_INVALID" },
    { status: "rejected", code: "NOT_WORKING_TREE" },
    { status: "rejected", code: "BARE_REPOSITORY" },
    { status: "rejected", code: "REPOSITORY_UNSUPPORTED" },
    { status: "rejected", code: "REPOSITORY_IDENTITY_CHANGED" },
    { status: "pending-recovery", code: "REGISTRATION_INCOMPLETE" },
    { status: "pending-recovery", code: "PRIOR_STATE_WITNESS" },
    { status: "cancelled" },
    { status: "trust-recorded" },
    { status: "identity-queries-recorded" },
  ])("B22: says the same for $status $code", async (answer) => {
    const page = await closeAndRemoveChess({ removals: [answer] });
    await expectOutcome(unexplained("code" in answer ? answer.code : "UNKNOWN_RESULT"));
    expectNoProjectInView();
    await screen.findByRole("button", { name: "Open Project chess" });
    expect(rowLine("chess")).toBe(maybeOpenLine);
    expect(await opensNext(page, "beta", "Back to Projects")).toBe("opening");
  });

  it.each([
    { status: "unavailable", code: "REGISTRY_BUSY", leave: "Cancel" },
    { status: "broken", code: "REGISTRY_SCHEMA_UNKNOWN" },
    { status: "broken", code: "REGISTRY_SCHEMA_NEWER" },
    { status: "broken", code: "REGISTRY_CORRUPT" },
    { status: "broken", code: "INTERNAL_FAILURE" },
    { status: "pending-recovery", code: "REGISTRY_MISSING_WITH_WITNESS" },
    { status: "pending-recovery", code: "OBSERVER_CLEANUP_UNCONFIRMED" },
    { status: "rejected", code: "REGISTRATION_IDEMPOTENCY_CONFLICT" },
    { status: "rejected", code: "PROJECT_ACTIVE" },
    { status: "rejected", code: "PROJECT_NOT_FOUND" },
    { status: "rejected", code: "REGISTRATION_INCOMPLETE" },
  ])("B22: keeps the Project open after $status $code", async ({ leave, ...answer }) => {
    const page = await closeAndRemoveChess({ removals: [answer] });
    await within(dialog()).findByText(`Reference: ${answer.code}`);
    expect(centre().getByRole("heading", { level: 2, name: "Project chess" })).toBeTruthy();
    await screen.findByRole("button", { name: "Open Project chess" });
    expect(rowLine("chess")).toBe("Open");
    expect(await opensNext(page, "beta", leave ?? "Back to Projects")).toBe("switch from chess");
  });

  it("B22: tries the same removal again after Busy, with the consent", async () => {
    const page = await closeAndRemoveChess({ removals: [busy, closedAndRemoved("chess")] });
    await heading("chess wasn't removed");
    await page.user.click(inDialog("Try again"));
    await centre().findByText(closedNote("chess"));
    expect(page.registerProject.mock.calls).toEqual([
      [removalOf("chess", true)],
      [removalOf("chess", true)],
    ]);
  });

  it("B22: a new connection forgets it, and a late answer changes nothing", async () => {
    const answer = later();
    const page = await closeAndRemoveChess({ removals: [answer.answer] });
    await page.become({ state: "stopped" });
    await expectOutcome(noAnswer);
    await page.become({ ...readyStatus, attempt: 2 });
    await screen.findByRole("button", { name: "Open Project chess" });
    expect(rowLine("chess")).toBe("Ready to open");
    await answer.give(notClosed("chess"));
    expect(screen.getByRole("dialog", { name: noAnswer.title })).toBeTruthy();
    expect(rowLine("chess")).toBe("Ready to open");
    expectNoProjectInView();
  });

  it("B22: a late answer changes nothing once its outcome was left", async () => {
    const answer = later();
    const page = await closeAndRemoveChess({ removals: [answer.answer] });
    await page.become({ state: "stopped" });
    await expectOutcome(noAnswer);
    await page.become({ ...readyStatus, attempt: 2 });
    await screen.findByRole("button", { name: "Open Project chess" });
    await page.user.click(inDialog("Back to Projects"));
    await answer.give(notClosed("chess"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rowLine("chess")).toBe("Ready to open");
    expectNoProjectInView();
  });

  it("B22: does not say that one that may still be open is closed first", async () => {
    const page = await closeAndRemoveChess({ removals: ["fails", removed("chess")] });
    await expectOutcome(noAnswer);
    await screen.findByRole("button", { name: "Open Project chess" });
    expect(rowLine("chess")).toBe(maybeOpenLine);
    await page.user.click(inDialog("Back to Projects"));
    await page.askRemoval("chess");
    expect(questionLines()).toEqual(today);
    await page.user.click(inDialog("Remove from list"));
    await centre().findByText(plainNote("chess"));
    expect(page.registerProject).toHaveBeenLastCalledWith(removalOf("chess"));
  });

  it("B22: an answer that crosses a new connection teaches the rows nothing", async () => {
    const answer = later();
    const page = await closeAndRemoveChess({ removals: [answer.answer] });
    await page.become({ ...readyStatus, attempt: 2 });
    await screen.findByRole("button", { name: "Open Project chess" });
    await answer.give(notClosed("chess"));
    await heading("chess couldn't be closed");
    expect(rowLine("chess")).toBe("Ready to open");
    expectNoProjectInView();
  });

  it("B22: the second question of an older connection teaches the rows nothing", async () => {
    const answer = later();
    const page = await mount({ removals: [answer.answer] });
    await page.askRemoval("chess");
    await page.user.click(inDialog("Remove from list"));
    await page.become({ ...readyStatus, attempt: 2 });
    await screen.findByRole("button", { name: "Open Project chess" });
    await answer.give(stillHeld);
    await within(dialog()).findByRole("button", { name: "Close and remove" });
    await page.user.keyboard("{Escape}");
    expect(rowLine("chess")).toBe("Ready to open");
  });
});
