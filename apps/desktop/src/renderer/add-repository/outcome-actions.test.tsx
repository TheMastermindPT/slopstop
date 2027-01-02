import {
  CanonicalProjectActivationResultSchema,
  decodeStrict,
  type HarnessStatus,
  type ProjectListResult,
  ProjectListResultSchema,
  type ProjectRegistrationResult,
  type RendererRegistrationRequest,
  type RepositoryChoiceResult,
} from "@slopstop/protocol";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { SlopStopApi } from "../../shared/desktop-api.js";
import { App } from "../app.js";
import { exposeApi, readyStatus } from "../test-api.js";
import { listedRepository, projectId, registrationApi } from "./registration-fake.js";

const alphaId = "88888888-8888-4888-8888-888888888888";
const notReady = "Ragnarok isn't ready. Your Projects show here when it is.";
const opening = "A Project is being opened or updated. Try again when it finishes.";
const loading = "Loading saved Projects…";
const notShown = "This Project isn't in the list on screen. Use Refresh to read the list again.";

const busy = { status: "unavailable", code: "REGISTRY_BUSY" } as const;
const proposed: ProjectRegistrationResult = {
  status: "proposal-prepared",
  proposalId: "77777777-7777-4777-8777-777777777777",
  proposalFingerprint: "a".repeat(64),
  name: "repository",
  repositoryDirectory: "C:\\work\\repository",
  worktree: "C:/work/repository",
  gitVersion: "2.53.0.windows.1",
};
const partOfChess: ProjectRegistrationResult = {
  status: "belongs-to-project",
  projectId,
  name: "chess",
};
const selected: RepositoryChoiceResult = {
  status: "repository-selected",
  repositorySelectionId: "44444444-4444-4444-8444-444444444444",
  directory: "C:\\work\\repository",
};

/** The fake's one-Project list with these Projects in place of its own. */
function listOf(...projects: ReadonlyArray<Readonly<{ projectId: string; name: string }>>) {
  const list = listedRepository();
  const [row] = list.status === "listed" ? list.projects : [];
  return decodeStrict(ProjectListResultSchema, {
    ...list,
    projects: projects.map((project) => ({ ...row, ...project })),
  });
}
const chess = { projectId, name: "chess" };
const alpha = { projectId: alphaId, name: "alpha" };

const activated: SlopStopApi["activateProject"] = async (request) =>
  decodeStrict(CanonicalProjectActivationResultSchema, {
    status: "active",
    request,
    access: "read-write",
    activationId: request.projectId,
    writerGeneration: 1,
  });
const neverAnswers = () => new Promise<never>(() => undefined);

type Script = Readonly<{
  answers?: Parameters<typeof registrationApi>[0];
  choice?: Parameters<typeof registrationApi>[1];
  overrides?: Partial<SlopStopApi>;
}>;

/** The app over a scripted fake, and the few things a user does in these rows. */
async function openApp({ answers, choice, overrides }: Script) {
  let tell = (_status: HarnessStatus): void => undefined;
  const fake = registrationApi(answers, choice, {
    subscribeHarnessStatus: (listener) => {
      tell = listener;
      return () => undefined;
    },
    ...overrides,
  });
  exposeApi(fake.api);
  render(<App />);
  const user = userEvent.setup();
  const press = async (name: string) => user.click(await screen.findByRole("button", { name }));
  return {
    fake,
    press,
    pressTwice: async (name: string) => user.dblClick(await screen.findByRole("button", { name })),
    pressAll: async (names: readonly string[]) => {
      for (const name of names) await press(name);
    },
    stopHarness: () => act(async () => tell({ state: "stopped" })),
    restartHarness: () => act(async () => tell({ ...readyStatus, attempt: 2 })),
  };
}

const add = "Add existing repository";
const steps = ["Trust and continue", "Run version check", "Allow 6 queries"] as const;

/** An add under way while alpha is still opening: alpha is pressed before the folder is chosen. */
async function addWhileAlphaOpens(
  listed: ReadonlyArray<typeof alpha>,
  answers?: Script["answers"],
) {
  let choose = (_choice: RepositoryChoiceResult): void => undefined;
  const choice = new Promise<RepositoryChoiceResult>((resolve) => {
    choose = resolve;
  });
  const page = await openApp({
    ...(answers === undefined ? {} : { answers }),
    choice,
    overrides: { listProjects: async () => listOf(...listed), activateProject: neverAnswers },
  });
  await screen.findByRole("button", { name: "Open Project alpha" });
  await page.pressAll([add, "Open Project alpha"]);
  await act(async () => choose(selected));
  await page.pressAll(steps);
  return page;
}
const heading = (name: string) => screen.findByRole("heading", { level: 2, name });
const button = (name: string) => screen.getByRole("button", { name });

/** The page's own hidden paragraph (it stands before the progress one): what a screen reader is told. */
const spoken = () => document.getElementById("ws-progress")?.previousElementSibling?.textContent;

/** The Sheet has gone, focus is on `control`, and the page says `words`. */
async function expectHandedTo(control: string, words: string) {
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(button(control));
  await waitFor(() => expect(spoken()).toBe(words));
}

describe("FX-B1: an outcome's Open that is refused", () => {
  it("FX-B1: says why and focuses Add when the harness stopped", async () => {
    const page = await openApp({});
    await page.pressAll([add, ...steps, "Confirm registration"]);
    await heading("repository was added");
    await page.stopHarness();
    await page.press("Open Project");
    await expectHandedTo(add, notReady);
  });

  it("FX-B1: says why and focuses Add while another Project is opening", async () => {
    const page = await addWhileAlphaOpens([alpha]);
    await page.pressAll(["Confirm registration", "Open Project"]);
    await expectHandedTo(add, opening);
  });

  it.each<{ action: string; before: readonly string[]; answers: Script["answers"] }>([
    { action: "Open Project", before: ["Confirm registration"], answers: {} },
    { action: "Show chess", before: [], answers: { prepare: partOfChess } },
  ])("B8: says at $action that Ragnarok is not ready", async ({ action, before, answers }) => {
    const page = await openApp({ answers });
    await page.pressAll([add, ...steps, ...before]);
    await screen.findByRole("button", { name: action });
    await page.stopHarness();
    await page.press(action);
    await expectHandedTo(add, "Ragnarok isn't ready. Your Projects show here when it is.");
  });
});

describe("FX-B2: an outcome's Show", () => {
  it("FX-B2: focuses the open Project's Remove, which is free and gives no reason", async () => {
    const page = await openApp({
      answers: { prepare: partOfChess },
      overrides: { listProjects: async () => listOf(chess), activateProject: activated },
    });
    await page.press("Open Project chess");
    await screen.findByRole("textbox", { name: "Message" });
    await page.pressAll([add, ...steps, "Show chess"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    const remove = button("Remove chess from list");
    expect(document.activeElement).toBe(remove);
    expect(remove.getAttribute("aria-disabled")).toBeNull();
    expect(remove.getAttribute("aria-describedby")).toBeNull();
    expect(button("Open Project chess").textContent).toBe("chessOpen");
  });

  it("FX-B2: focuses the row's Remove while another Project is opening", async () => {
    const page = await addWhileAlphaOpens([chess, alpha], { prepare: partOfChess });
    await page.press("Show chess");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button("Remove chess from list"));
  });

  it("FX-B2: says why and focuses Add when the harness stopped", async () => {
    const page = await openApp({
      answers: { prepare: partOfChess },
      overrides: { listProjects: async () => listOf(chess) },
    });
    await page.pressAll([add, ...steps]);
    await heading("This worktree is part of a Project you already have");
    await page.stopHarness();
    await page.press("Show chess");
    await expectHandedTo(add, notReady);
  });

  it("FX-B2: says why and focuses Add while the list is still being read", async () => {
    const page = await openApp({
      answers: { prepare: partOfChess },
      overrides: { listProjects: () => new Promise<ProjectListResult>(() => undefined) },
    });
    await page.pressAll([add, ...steps, "Show chess"]);
    await expectHandedTo(add, loading);
  });

  it.each([
    { why: "could not be read", listProjects: () => Promise.reject(new Error("No list.")) },
    { why: "is an old one, without it", listProjects: async () => listOf(alpha) },
  ])("FX-B2: says why and focuses Add when the list $why", async ({ listProjects }) => {
    const page = await openApp({ answers: { prepare: partOfChess }, overrides: { listProjects } });
    await page.pressAll([add, ...steps, "Show chess"]);
    await expectHandedTo(add, notShown);
  });
});

describe("FX-B3: Try again repeats the step that gave the answer", () => {
  type Step = Exclude<RendererRegistrationRequest["step"], "remove-from-list">;
  const rows: ReadonlyArray<
    Readonly<{ step: Step; presses: readonly string[]; answer: object; next: string }>
  > = [
    {
      step: "decide-trust",
      presses: steps.slice(0, 1),
      answer: { status: "trust-recorded" },
      next: "Check the Git program",
    },
    {
      step: "prepare-git",
      presses: steps.slice(0, 1),
      answer: {
        status: "git-prepared",
        selectionId: "55555555-5555-4555-8555-555555555555",
        executablePath: "C:\\Program Files\\Git\\cmd\\git.exe",
      },
      next: "Check the Git program",
    },
    {
      step: "decide-git-version",
      presses: steps.slice(0, 2),
      answer: {
        status: "git-version-observed",
        selectionId: "55555555-5555-4555-8555-555555555555",
        observationId: "66666666-6666-4666-8666-666666666666",
        version: "2.53.0.windows.1",
      },
      next: "Allow Git to identify repository?",
    },
    {
      step: "decide-identity-queries",
      presses: steps,
      answer: { status: "identity-queries-recorded" },
      next: "Ready to add repository",
    },
    {
      step: "prepare",
      presses: steps,
      answer: proposed,
      next: "Ready to add repository",
    },
    {
      step: "confirm",
      presses: [...steps, "Confirm registration"],
      answer: { status: "registered", projectId, name: "repository" },
      next: "repository was added",
    },
  ];
  /** The one id each step makes anew for every call; all its other values are the add's own. */
  const newIds: Readonly<Partial<Record<RendererRegistrationRequest["step"], string>>> = {
    "decide-git-version": "executableConsentId",
    "decide-identity-queries": "identityQueryConsentId",
    prepare: "preparationRequestId",
    confirm: "requestId",
  };
  const ownValues = (request: RendererRegistrationRequest | undefined) =>
    Object.entries(request ?? {}).filter(([name]) => name !== newIds[request?.step ?? "confirm"]);

  it.each(rows)("FX-B3: sends $step again after Busy", async ({ step, presses, answer, next }) => {
    const page = await openApp({
      answers: { [step]: [busy, answer as ProjectRegistrationResult] },
    });
    await page.pressAll([add, ...presses]);
    await heading("Projects are busy");
    const sent = page.fake.steps().length;
    await page.press("Try again");
    await heading(next);
    expect(page.fake.steps()[sent]).toBe(step);
    expect(ownValues(page.fake.calls[sent])).toEqual(ownValues(page.fake.calls[sent - 1]));
    expect(page.fake.chooseRepository).toHaveBeenCalledTimes(1);
  });

  it("FX-B3: repeats the step with the same values after the harness restarted", async () => {
    const page = await openApp({ answers: { prepare: [busy, proposed] } });
    await page.pressAll([add, ...steps]);
    await heading("Projects are busy");
    await page.stopHarness();
    await page.restartHarness();
    const sent = page.fake.calls.length;
    const reads = page.fake.listProjects.mock.calls.length;
    await page.press("Try again");
    await heading("Ready to add repository");
    expect(page.fake.steps().slice(sent)).toEqual(["prepare"]);
    expect(ownValues(page.fake.calls[sent])).toEqual(ownValues(page.fake.calls[sent - 1]));
    expect(page.fake.listProjects).toHaveBeenCalledTimes(reads);
  });

  it("FX-B3: gives the buttons back when the repeated step is busy again", async () => {
    const page = await openApp({ answers: { "decide-trust": [busy, busy] } });
    await page.pressAll([add, "Trust and continue"]);
    await heading("Projects are busy");
    await page.press("Try again");
    await waitFor(() => expect(page.fake.steps()).toEqual(["decide-trust", "decide-trust"]));
    await waitFor(() => expect(button("Try again").getAttribute("aria-disabled")).toBeNull());
    await page.press("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("FX-B3: reads no list when the harness stopped before Try again", async () => {
    const page = await openApp({ answers: { confirm: [busy, busy] } });
    await page.pressAll([add, ...steps, "Confirm registration"]);
    await heading("Projects are busy");
    await page.stopHarness();
    const sent = page.fake.steps();
    const reads = page.fake.listProjects.mock.calls.length;
    await page.press("Try again");
    expect(await screen.findByText("Reference: NO_ANSWER")).toBeTruthy();
    expect(page.fake.steps()).toEqual(sent);
    expect(page.fake.listProjects).toHaveBeenCalledTimes(reads);
    expect(screen.getByText(notReady)).toBeTruthy();
  });

  it("FX-B3: sends the step once when Try again is pressed twice", async () => {
    const page = await openApp({
      answers: { "decide-identity-queries": [busy, new Promise(() => undefined)] },
    });
    await page.pressAll([add, ...steps]);
    await heading("Projects are busy");
    const sent = page.fake.steps();
    await page.pressTwice("Try again");
    expect(page.fake.steps()).toEqual([...sent, "decide-identity-queries"]);
    const hint = screen.getByText("Running — cannot be cancelled");
    for (const name of ["Cancel", "Try again"]) {
      expect(button(name).getAttribute("aria-disabled")).toBe("true");
      expect(button(name).getAttribute("aria-describedby")).toBe(hint.id);
    }
    await page.press("Cancel");
    expect(screen.getByRole("dialog", { name: "Projects are busy" })).toBeTruthy();
  });

  it.each([
    { code: "REGISTRY_BUSY", title: "Projects are busy" },
    { code: "REPOSITORY_INACCESSIBLE", title: "Ragnarok can't open this folder" },
  ] as const)("FX-B3: asks for a folder again after a choice ends $code", async (row) => {
    const page = await openApp({
      choice: [{ status: "unavailable", code: row.code }, selected],
    });
    await page.press(add);
    await heading(row.title);
    await page.press("Try again");
    await heading("Do you trust this repository?");
    expect(page.fake.chooseRepository).toHaveBeenCalledTimes(2);
  });
});

describe("FX-B4: an interrupted add", () => {
  /** Adds a repository whose add is interrupted; the list holds it then. Answers the title. */
  async function interruptAdd() {
    let interrupted = false;
    const code = "REGISTRATION_INCOMPLETE" as const;
    const incomplete = { projectId, name: "repository", registration: "incomplete", code };
    const page = await openApp({
      answers: { confirm: { status: "pending-recovery", code } },
      overrides: {
        listProjects: async () => (interrupted ? listOf(incomplete) : listOf()),
      },
    });
    await page.pressAll([add, ...steps]);
    await heading("Ready to add repository");
    interrupted = true;
    await page.press("Confirm registration");
    return heading("Adding repository was interrupted");
  }

  it("FX-B4: shows its row without Refresh and offers only Back to Projects", async () => {
    const title = await interruptAdd();
    expect(await screen.findByText("Adding was interrupted")).toBeTruthy();
    const outcome = title.closest<HTMLElement>("[data-tone]");
    if (outcome === null) throw new Error("The heading is not inside an outcome.");
    expect(
      within(outcome)
        .getAllByRole("button")
        .map((control) => control.textContent),
    ).toEqual(["Back to Projects"]);
  });

  it("B10: is named in the outcome in the words that its row shows", async () => {
    await interruptAdd();
    expect(
      screen.getByText(
        "Ragnarok stopped before the Project was fully created. It appears in your list as “Adding was interrupted”.",
      ),
    ).toBeTruthy();
    expect(await screen.findByText("Adding was interrupted")).toBeTruthy();
    expect(
      screen.getByText(
        "Can't be removed: adding it was interrupted, and this version can't repair it.",
      ),
    ).toBeTruthy();
  });
});

const uncertain = "The Project may already be in your list.";
const createdNothing = "Nothing was created.";
const repository = { projectId, name: "repository" };
/** Every note the centre shows now. */
const pageNote = () =>
  within(screen.getByRole("region", { name: "Project workspace" }))
    .queryAllByRole("status")
    .map((note) => note.textContent);

describe("FY-B1: a failure after the confirmation", () => {
  /** Adds up to a confirmation that answers `answer`, over a list that then holds the Project. */
  async function confirmEnding(answer: ProjectRegistrationResult) {
    let created = false;
    const page = await openApp({
      answers: { confirm: answer },
      overrides: { listProjects: async () => (created ? listOf(repository) : listOf()) },
    });
    await page.pressAll([add, ...steps]);
    await heading("Ready to add repository");
    created = true;
    await page.press("Confirm registration");
    expect(await screen.findByRole("button", { name: "Open Project repository" })).toBeTruthy();
    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.queryByText(/Nothing was/)).toBeNull();
    expect(sheet.queryByText("Not added")).toBeNull();
    return { page, sheet };
  }

  const unknown = "Unknown result";
  const failures: ReadonlyArray<
    readonly [code: string, word: string, answer: ProjectRegistrationResult]
  > = [
    ["REGISTRY_BUSY", "Busy", busy],
    ["GIT_UNAVAILABLE", "Git unavailable", { status: "unavailable", code: "GIT_UNAVAILABLE" }],
    [
      "GIT_CONFIRMATION_REQUIRED",
      "Confirmation needed",
      { status: "unavailable", code: "GIT_CONFIRMATION_REQUIRED" },
    ],
    [
      "IDENTITY_CAPABILITY_UNAVAILABLE",
      "Not supported",
      { status: "unavailable", code: "IDENTITY_CAPABILITY_UNAVAILABLE" },
    ],
    [
      "GIT_QUERY_FAILED",
      unknown,
      { status: "unavailable", code: "GIT_QUERY_FAILED", exitCode: 128 },
    ],
    [
      "REPOSITORY_INACCESSIBLE",
      unknown,
      { status: "unavailable", code: "REPOSITORY_INACCESSIBLE" },
    ],
    [
      "REPOSITORY_IDENTITY_CHANGED",
      unknown,
      { status: "rejected", code: "REPOSITORY_IDENTITY_CHANGED" },
    ],
    ["REPOSITORY_NOT_FOUND", unknown, { status: "rejected", code: "REPOSITORY_NOT_FOUND" }],
    ["REPOSITORY_INVALID", unknown, { status: "rejected", code: "REPOSITORY_INVALID" }],
    ["NOT_WORKING_TREE", unknown, { status: "rejected", code: "NOT_WORKING_TREE" }],
    ["BARE_REPOSITORY", unknown, { status: "rejected", code: "BARE_REPOSITORY" }],
  ];
  it.each(failures)(
    "FY-B1: says after %s that the Project may exist",
    async (code, word, answer) => {
      const { page, sheet } = await confirmEnding(answer);
      expect(sheet.getByText(uncertain)).toBeTruthy();
      expect(sheet.getByText(word)).toBeTruthy();
      expect(sheet.getByText(`Reference: ${code}`)).toBeTruthy();
      if (sheet.queryByRole("button", { name: "Cancel" }) === null) return;
      await page.press("Cancel");
      expect(pageNote()).toEqual([`Cancelled. ${uncertain}`]);
    },
  );

  it.each(["REGISTRY_CORRUPT", "REGISTRY_SCHEMA_UNKNOWN", "REGISTRY_SCHEMA_NEWER"] as const)(
    "FY-B1: does not say after %s that nothing was changed",
    async (code) => {
      const { page, sheet } = await confirmEnding({ status: "broken", code });
      expect(sheet.getByText(unknown)).toBeTruthy();
      const title = sheet.getByRole("heading", { name: "Ragnarok couldn't confirm what happened" });
      expect(title.closest("[data-tone]")?.getAttribute("data-tone")).toBe("broken");
      expect(
        sheet.getByText(
          "The saved list is damaged, or a newer Ragnarok wrote it. Check your Projects list before trying again.",
        ),
      ).toBeTruthy();
      expect(sheet.getByText(`Reference: ${code}`)).toBeTruthy();
      expect(sheet.getAllByRole("button").map((control) => control.textContent)).toEqual([
        "Back to Projects",
      ]);
      // MG-B7: nobody cancelled, so no note says so.
      await page.press("Back to Projects");
      expect(pageNote()).toEqual([]);
    },
  );

  it("B8: names the saved list when it is damaged after the confirmation", async () => {
    const { sheet } = await confirmEnding({ status: "broken", code: "REGISTRY_CORRUPT" });
    expect(
      sheet.getByText(
        "The saved list is damaged, or a newer Ragnarok wrote it. Check your Projects list before trying again.",
      ),
    ).toBeTruthy();
  });

  const gitMissing = { status: "unavailable", code: "GIT_UNAVAILABLE" } as const;
  const gitFound: ProjectRegistrationResult = {
    status: "git-prepared",
    selectionId: "55555555-5555-4555-8555-555555555555",
    executablePath: "C:\\Program Files\\Git\\cmd\\git.exe",
  };
  const versionSeen: ProjectRegistrationResult = {
    status: "git-version-observed",
    selectionId: "55555555-5555-4555-8555-555555555555",
    observationId: "66666666-6666-4666-8666-666666666666",
    version: "2.53.0.windows.1",
  };
  /** An add whose confirmation found no Git, tried again: `prepare-git` then answers `again`. */
  async function retryGitAfterConfirm(
    again: ProjectRegistrationResult,
    later: NonNullable<Script["answers"]> = {},
  ) {
    const page = await openApp({
      answers: { ...later, confirm: gitMissing, "prepare-git": [gitFound, again] },
    });
    await page.pressAll([add, ...steps, "Confirm registration"]);
    await heading("Git can't be started");
    await page.press("Try again");
    return page;
  }
  const footCancel = async () => {
    const cancel = screen.getAllByRole("button", { name: "Cancel" }).at(-1);
    if (cancel === undefined) throw new Error("The Sheet has no Cancel.");
    await userEvent.click(cancel);
  };

  it("FY-B1: still says so when the next step of the same add fails", async () => {
    const page = await retryGitAfterConfirm(gitMissing);
    await waitFor(() => expect(page.fake.steps().at(-1)).toBe("prepare-git"));
    await waitFor(() => expect(screen.getByText(uncertain)).toBeTruthy());
    expect(screen.queryByText(/Nothing /)).toBeNull();
    await footCancel();
    expect(pageNote()).toEqual([`Cancelled. ${uncertain}`]);
  });

  it.each([
    { step: "decide-git-version", presses: steps.slice(1, 2), first: versionSeen },
    {
      step: "decide-identity-queries",
      presses: steps.slice(1),
      first: { status: "identity-queries-recorded" },
    },
    { step: "prepare", presses: steps.slice(1), first: proposed },
  ] as const)("FY-B1: still says so when $step of the same add is busy", async (row) => {
    const page = await retryGitAfterConfirm(gitFound, { [row.step]: [row.first, busy] });
    await page.pressAll(row.presses);
    await heading("Projects are busy");
    expect(page.fake.steps().at(-1)).toBe(row.step);
    expect(screen.getByText(uncertain)).toBeTruthy();
    expect(screen.queryByText(/Nothing was/)).toBeNull();
    await page.press("Cancel");
    expect(pageNote()).toEqual([`Cancelled. ${uncertain}`]);
  });

  it("FY-B1: still says so when a later step of the same add is cancelled", async () => {
    await retryGitAfterConfirm(gitFound);
    await heading("Check the Git program");
    await footCancel();
    expect(pageNote()).toEqual([`Cancelled. ${uncertain}`]);
  });

  it("FY-B1: says that nothing was created again once a new proposal settles it", async () => {
    const page = await retryGitAfterConfirm(gitFound);
    await page.pressAll(["Run version check", "Allow 6 queries"]);
    await heading("Ready to add repository");
    await footCancel();
    expect(pageNote()).toEqual([`Cancelled. ${createdNothing}`]);
  });

  it("FY-B1: says that nothing was created in the add after an uncertain one", async () => {
    const page = await openApp({ answers: { confirm: busy, prepare: [proposed, busy] } });
    await page.pressAll([add, ...steps, "Confirm registration"]);
    await screen.findByText(uncertain);
    await page.pressAll(["Cancel", add, "Trust and continue"]);
    await heading("Projects are busy");
    expect(screen.getByText(createdNothing)).toBeTruthy();
    expect(screen.queryByText(uncertain, { selector: "dialog *" })).toBeNull();
    await page.press("Cancel");
    expect(pageNote()).toEqual([`Cancelled. ${createdNothing}`]);
  });

  it("FY-B1: still says that nothing was created when an earlier step is busy", async () => {
    const page = await openApp({ answers: { prepare: busy } });
    await page.pressAll([add, ...steps]);
    await heading("Projects are busy");
    expect(screen.getByText(createdNothing)).toBeTruthy();
    expect(page.fake.listProjects).toHaveBeenCalledTimes(1);
    await page.press("Cancel");
    expect(pageNote()).toEqual([`Cancelled. ${createdNothing}`]);
  });
});

describe("FY-B2: an outcome that names a Project the list lacked", () => {
  /** An add over a list with no Project; every later read waits for `arrive`. */
  async function addOverOldList(answers: NonNullable<Script["answers"]>) {
    let arrive = (_list: ProjectListResult): void => undefined;
    const later = new Promise<ProjectListResult>((resolve) => {
      arrive = resolve;
    });
    let reads = 0;
    const page = await openApp({
      answers,
      overrides: {
        listProjects: async () => {
          reads += 1;
          return reads === 1 ? listOf() : later;
        },
        activateProject: activated,
      },
    });
    await page.pressAll([add, ...steps]);
    return { ...page, listArrives: (list: ProjectListResult) => act(async () => arrive(list)) };
  }
  const message = { name: "Message" };
  const known = { status: "already-registered", ...repository } as const;

  it("FY-B2: keeps the Project open that was opened before the new list arrived", async () => {
    const page = await addOverOldList({ prepare: known });
    await page.press("Open repository");
    expect(await screen.findByRole("textbox", message)).toBeTruthy();
    await page.listArrives(listOf(repository));
    expect(button("Open Project repository").getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("textbox", message)).toBeTruthy();
  });

  it("FY-B2: keeps the Project open when the new read of the list fails", async () => {
    let reads = 0;
    const page = await openApp({
      answers: { prepare: known },
      overrides: {
        listProjects: async () => {
          reads += 1;
          if (reads > 1) throw new Error("No list.");
          return listOf();
        },
        activateProject: activated,
      },
    });
    await page.pressAll([add, ...steps, "Open repository"]);
    expect(await screen.findByText("Projects could not be read")).toBeTruthy();
    expect(await screen.findByRole("textbox", message)).toBeTruthy();
  });

  it("FY-B2: keeps the Project open that was opened after the new list arrived", async () => {
    const page = await addOverOldList({ prepare: known });
    await heading("repository is already registered");
    await page.listArrives(listOf(repository));
    await page.press("Open repository");
    expect(await screen.findByRole("textbox", message)).toBeTruthy();
    expect(button("Open Project repository").getAttribute("aria-current")).toBe("true");
  });

  it("FY-B2: shows the row of the Project a worktree belongs to", async () => {
    const page = await addOverOldList({ prepare: partOfChess });
    await heading("This worktree is part of a Project you already have");
    await page.listArrives(listOf(chess));
    await page.press("Show chess");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button("Open Project chess"));
  });

  it("FY-B2: shows at once a row the list has already, and reads no new list", async () => {
    let reads = 0;
    const page = await openApp({
      answers: { prepare: partOfChess },
      overrides: {
        listProjects: async () => {
          reads += 1;
          return reads === 1 ? listOf(chess) : neverAnswers();
        },
      },
    });
    await page.pressAll([add, ...steps, "Show chess"]);
    expect(document.activeElement).toBe(button("Open Project chess"));
    expect(reads).toBe(1);
  });

  it("FY-B2: keeps a Project open that the confirmation brought back", async () => {
    const page = await addOverOldList({
      confirm: { status: "restored-to-list", ...repository },
    });
    await page.pressAll(["Confirm registration", "Open repository"]);
    expect(await screen.findByRole("textbox", message)).toBeTruthy();
    await page.listArrives(listOf(repository));
    expect(screen.getByRole("textbox", message)).toBeTruthy();
  });
});

describe("FY-B3: a consent step that waits for its answer", () => {
  const never = neverAnswers();

  it.each([
    { held: "decide-trust", before: [], name: "Trust and continue" },
    { held: "prepare-git", before: [], name: "Trust and continue" },
    { held: "decide-identity-queries", before: steps.slice(0, 2), name: "Allow 6 queries" },
  ] as const)("FY-B3: sends $held once and waits", async ({ held, before, name }) => {
    const page = await openApp({ answers: { [held]: never } });
    await page.pressAll([add, ...before]);
    await page.pressTwice(name);
    await page.press(name);
    expect(page.fake.steps().filter((step) => step === held)).toHaveLength(1);
    expect(page.fake.steps().filter((step) => step === "decide-trust")).toHaveLength(1);
    const sheet = within(screen.getByRole("dialog"));
    const hint = sheet.getByText("Running — cannot be cancelled");
    const waiting = [
      ...sheet.getAllByRole("button", { name: "Cancel" }),
      sheet.getByRole("button", { name }),
    ];
    expect(waiting).toHaveLength(3);
    for (const control of waiting) {
      expect(control.getAttribute("aria-disabled")).toBe("true");
      expect(control.getAttribute("aria-describedby")).toBe(hint.id);
      await userEvent.click(control);
    }
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeTruthy();
    const centre = screen.getByRole("region", { name: "Project workspace" });
    expect(centre.getAttribute("aria-busy")).toBe("true");
  });

  it.each([
    { held: "decide-trust", presses: steps.slice(0, 1) },
    { held: "prepare-git", presses: steps.slice(0, 1) },
    { held: "decide-identity-queries", presses: steps },
  ] as const)("FY-B3: ends $held when the harness stops, and can be left", async (row) => {
    const page = await openApp({ answers: { [row.held]: never } });
    await page.pressAll([add, ...row.presses]);
    await screen.findByText("Running — cannot be cancelled");
    await page.stopHarness();
    expect(await screen.findByText("Reference: NO_ANSWER")).toBeTruthy();
    await page.press("Back to Projects");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button(add));
  });

  it.each([
    { step: "decide-trust", presses: steps.slice(0, 1) },
    { step: "decide-identity-queries", presses: steps },
  ] as const)("FY-B3: keeps the outcome while Try again repeats $step", async (row) => {
    const page = await openApp({ answers: { [row.step]: [busy, never] } });
    await page.pressAll([add, ...row.presses]);
    await heading("Projects are busy");
    await page.pressTwice("Try again");
    expect(page.fake.steps().filter((step) => step === row.step)).toHaveLength(2);
    expect(screen.getByRole("dialog", { name: "Projects are busy" })).toBeTruthy();
    expect(button("Try again").getAttribute("aria-disabled")).toBe("true");
  });

  it("MG-B3: focuses the new outcome's heading when Try again ends in another one", async () => {
    const page = await openApp({ answers: { "decide-trust": [busy, never] } });
    await page.pressAll([add, "Trust and continue"]);
    await heading("Projects are busy");
    await page.press("Try again");
    expect(document.activeElement).toBe(button("Try again"));
    await page.stopHarness();
    const title = await heading("Ragnarok couldn't confirm what happened");
    expect(document.activeElement).toBe(title);
  });
});

describe("MG-B5: an outcome of a step before the preparation", () => {
  const gitChanged = { status: "unavailable", code: "GIT_CONFIRMATION_REQUIRED" } as const;
  const gitMissing = { status: "unavailable", code: "GIT_UNAVAILABLE" } as const;
  const trusted = { status: "trust-recorded" } as const;
  const version = { step: "decide-git-version", presses: steps.slice(0, 2) } as const;
  const permission = { step: "decide-identity-queries", presses: steps } as const;

  it.each([
    { step: "decide-trust", presses: steps.slice(0, 1), answer: busy, name: "Try again" },
    { ...version, answer: gitChanged, name: "Check Git again" },
    { ...version, answer: gitMissing, name: "Try again" },
    { ...permission, answer: gitChanged, name: "Check Git again" },
    { ...permission, answer: gitMissing, name: "Try again" },
  ] as const)("MG-B5: keeps the folder after $step ends $answer.code", async (row) => {
    // Only the trust step is repeated: its second answer lets the add go on.
    const page = await openApp({ answers: { [row.step]: [row.answer, trusted] } });
    await page.pressAll([add, ...row.presses]);
    expect(await screen.findByText(`Reference: ${row.answer.code}`)).toBeTruthy();
    const head = screen.getByRole("dialog").querySelector("header");
    if (head === null) throw new Error("The Sheet has no head.");
    expect(within(head).getByText("repository")).toBeTruthy();
    expect(within(head).getByText("C:\\work\\repository")).toBeTruthy();
    await page.press(row.name);
    await heading("Check the Git program");
    expect(page.fake.chooseRepository).toHaveBeenCalledTimes(1);
  });
});

describe("FY-B4: focus after an outcome's Open in a wide window", () => {
  const safeMode: SlopStopApi["activateProject"] = async (request) =>
    decodeStrict(CanonicalProjectActivationResultSchema, {
      status: "safe-mode",
      request,
      identity: {
        storageId: null,
        generationId: null,
        canonicalDatabaseLineageId: null,
        runtimeDatabaseLineageId: null,
      },
      canonicalHealth: {
        status: "recovery-required",
        diagnostic: { code: "DATABASE_RECOVERY_REQUIRED", message: "Recovery required." },
      },
      runtimeHealth: { status: "healthy" },
    });
  const failed: SlopStopApi["activateProject"] = async (request) =>
    decodeStrict(CanonicalProjectActivationResultSchema, {
      status: "unavailable",
      request,
      diagnostic: {
        code: "PROJECT_STORAGE_UNAVAILABLE",
        message: "Storage is unavailable.",
        retryable: true,
      },
    });
  /** Adds a Project and presses its outcome's Open; `answer` lets the held open end. */
  async function openAdded(activateProject: SlopStopApi["activateProject"]) {
    let answer = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const page = await openApp({
      overrides: {
        activateProject: async (request) => {
          await gate;
          return activateProject(request);
        },
      },
    });
    await page.pressAll([add, ...steps, "Confirm registration", "Open Project"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    return () => act(async () => answer());
  }

  it("FY-B4: is on the Project's heading when it opens in safe mode", async () => {
    const answer = await openAdded(safeMode);
    expect(document.activeElement).toBe(await heading("Choose a Project"));
    await answer();
    expect(document.activeElement).toBe(await heading("Project repository"));
  });

  it("FY-B4: is on the centre's heading when the open fails", async () => {
    const answer = await openAdded(failed);
    await answer();
    await screen.findByText(/^PROJECT_STORAGE_UNAVAILABLE/);
    expect(document.activeElement).toBe(await heading("Choose a Project"));
  });

  it("FY-B4: is on the Message box when the Project opens", async () => {
    const answer = await openAdded(activated);
    await answer();
    const box = await screen.findByRole("textbox", { name: "Message" });
    await waitFor(() => expect(document.activeElement).toBe(box));
  });

  it("FY-B4: stays where the user moved it while the open runs", async () => {
    const answer = await openAdded(safeMode);
    act(() => button("Refresh").focus());
    await answer();
    await heading("Project repository");
    expect(document.activeElement).toBe(button("Refresh"));
  });
});
