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
const notConnected = "Connect to the harness to read saved Projects.";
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
    await expectHandedTo(add, notConnected);
  });

  it("FX-B1: says why and focuses Add while another Project is opening", async () => {
    const page = await addWhileAlphaOpens([alpha]);
    await page.pressAll(["Confirm registration", "Open Project"]);
    await expectHandedTo(add, opening);
  });
});

describe("FX-B2: an outcome's Show", () => {
  it("FX-B2: focuses the open Project's Remove, which says that it is open", async () => {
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
    const reason = document.getElementById(remove.getAttribute("aria-describedby") ?? "");
    expect(reason?.textContent).toBe("Open now. Switch to another Project first to remove it.");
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
    await expectHandedTo(add, notConnected);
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
    expect(screen.getByText(notConnected)).toBeTruthy();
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
  it("FX-B4: shows its row without Refresh and offers only Back to Projects", async () => {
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
    const title = await heading("Adding repository was interrupted");
    expect(await screen.findByText("Registration incomplete — recovery required")).toBeTruthy();
    const outcome = title.closest<HTMLElement>("[data-tone]");
    if (outcome === null) throw new Error("The heading is not inside an outcome.");
    expect(
      within(outcome)
        .getAllByRole("button")
        .map((control) => control.textContent),
    ).toEqual(["Back to Projects"]);
  });
});
