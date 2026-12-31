import {
  type CanonicalProjectActivationResult,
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
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../app.js";
import { RunaIcon, type RunaIconName } from "../icons/runa-icon.js";
import { sheetHeadingId, workHeadingId } from "../shell/focus-headings.js";
import { exposeApi, readyStatus, watchFocus } from "../test-api.js";
import seixo from "../theme/seixo.module.css";
import {
  gitPath,
  listedRepository,
  projectId,
  registrationApi,
  wireAnswer,
} from "./registration-fake.js";

type Fake = ReturnType<typeof registrationApi>;

async function startAdding(fake: Fake = registrationApi()) {
  exposeApi(fake.api);
  render(<App />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Add existing repository" }));
  return { user, fake };
}

const heading = (name: string) => screen.findByRole("heading", { level: 2, name });
const press = (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(screen.getByRole("button", { name }));

async function reachProposal(fake?: Fake) {
  const started = await startAdding(fake);
  await heading("Do you trust this repository?");
  await press(started.user, "Trust and continue");
  await heading("Check the Git program");
  await press(started.user, "Run version check");
  await heading("Allow Git to identify repository?");
  await press(started.user, "Allow 6 queries");
  await heading("Ready to add repository");
  return started;
}

/** Trusts the folder and approves Git, up to the `prepare` step's answer. */
async function reachPreparation(user: ReturnType<typeof userEvent.setup>) {
  await heading("Do you trust this repository?");
  await press(user, "Trust and continue");
  await press(user, "Run version check");
  await heading("Allow Git to identify repository?");
  await press(user, "Allow 6 queries");
}

/** The outcome an outcome heading belongs to, found by its tone: its buttons and lines only. */
function outcomeOf(title: HTMLElement): HTMLElement {
  const outcome = title.closest<HTMLElement>("[data-tone]");
  if (outcome === null) throw new Error("The heading is not inside an outcome.");
  return outcome;
}
const buttonNames = (title: HTMLElement) =>
  within(outcomeOf(title))
    .getAllByRole("button")
    .map((button) => button.textContent);

/** Lets pending promise handlers and their effects run before an absence or a count is read. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const toneOf = (title: HTMLElement) => outcomeOf(title).getAttribute("data-tone");

const created = "Nothing was created.";
const leave = ["Back to Projects", "Choose another folder"];
type Expected = Readonly<{
  word: string;
  title: string;
  reference?: string;
  buttons: readonly string[];
  nothing?: string;
  tone: "success" | "neutral" | "warn" | "error";
  /** How often the Projects list is read by the time the outcome shows; once when not given. */
  reads?: number;
}>;
/** Every outcome with its own words at `09efd7b`, as the `prepare` step's answer (SP-B7's pin). */
const preparationOutcomes: ReadonlyArray<readonly [ProjectRegistrationResult, Expected]> = [
  [
    { status: "restored-to-list", projectId, name: "repository" },
    {
      word: "Back in your list",
      title: "repository is back in your list",
      buttons: ["Back to Projects", "Open repository"],
      tone: "success",
      reads: 2,
    },
  ],
  [
    { status: "already-registered", projectId, name: "repository" },
    {
      word: "Already registered",
      title: "repository is already registered",
      buttons: ["Back to Projects", "Open repository"],
      tone: "neutral",
      reads: 2,
    },
  ],
  [
    { status: "belongs-to-project", projectId, name: "chess" },
    {
      word: "Not added",
      title: "This worktree is part of a Project you already have",
      buttons: ["Back to Projects", "Show chess"],
      nothing: "Nothing was created or changed.",
      tone: "neutral",
      reads: 2,
    },
  ],
  [
    { status: "pending-recovery", code: "REGISTRATION_INCOMPLETE" },
    {
      word: "Needs recovery",
      title: "Adding repository was interrupted",
      reference: "REGISTRATION_INCOMPLETE",
      buttons: ["Back to Projects"],
      tone: "warn",
      reads: 2,
    },
  ],
  [
    { status: "rejected", code: "REPOSITORY_NOT_FOUND" },
    {
      word: "Not added",
      title: "The selected folder can't be found",
      reference: "REPOSITORY_NOT_FOUND",
      buttons: leave,
      nothing: created,
      tone: "error",
    },
  ],
  [
    { status: "unavailable", code: "REPOSITORY_INACCESSIBLE" },
    {
      word: "Not added",
      title: "Ragnarok can't open this folder",
      reference: "REPOSITORY_INACCESSIBLE",
      buttons: ["Choose another folder", "Try again"],
      nothing: created,
      tone: "error",
    },
  ],
  [
    { status: "rejected", code: "NOT_WORKING_TREE" },
    {
      word: "Not added",
      title: "This folder can't be added as a Project",
      reference: "NOT_WORKING_TREE",
      buttons: leave,
      nothing: created,
      tone: "error",
    },
  ],
  [
    { status: "rejected", code: "BARE_REPOSITORY" },
    {
      word: "Not added",
      title: "This folder can't be added as a Project",
      reference: "BARE_REPOSITORY",
      buttons: leave,
      nothing: created,
      tone: "error",
    },
  ],
  [
    { status: "rejected", code: "REPOSITORY_INVALID" },
    {
      word: "Not added",
      title: "This folder can't be added as a Project",
      reference: "REPOSITORY_INVALID",
      buttons: leave,
      nothing: created,
      tone: "error",
    },
  ],
  [
    { status: "unavailable", code: "GIT_QUERY_FAILED", exitCode: 128 },
    {
      word: "Not added",
      title: "Git couldn't read this folder as a repository",
      reference: "GIT_QUERY_FAILED",
      buttons: leave,
      nothing: created,
      tone: "error",
    },
  ],
  [
    { status: "unavailable", code: "IDENTITY_CAPABILITY_UNAVAILABLE" },
    {
      word: "Not supported",
      title: "Ragnarok can't identify this drive reliably",
      reference: "IDENTITY_CAPABILITY_UNAVAILABLE",
      buttons: leave,
      nothing: created,
      tone: "error",
    },
  ],
  [
    { status: "rejected", code: "REPOSITORY_IDENTITY_CHANGED" },
    {
      word: "Not added",
      title: "The folder changed since it was checked",
      reference: "REPOSITORY_IDENTITY_CHANGED",
      buttons: leave,
      nothing: created,
      tone: "error",
    },
  ],
];

describe("Add existing repository", () => {
  it("walks trust, both Git stages and confirmation, focusing each step heading", async () => {
    const { user, fake } = await startAdding();
    const trust = await heading("Do you trust this repository?");
    expect(document.activeElement).toBe(trust);
    const inSheet = () => within(sheet());
    expect(inSheet().getByText("C:\\work\\repository")).toBeTruthy();
    expect(
      inSheet().getByText("This version doesn't protect against a hostile Git configuration"),
    ).toBeTruthy();
    expect(inSheet().getByText("Step 2 of 5", { exact: false })).toBeTruthy();
    expect(inSheet().getByRole("button", { name: "Trust and continue" })).toBeTruthy();

    await press(user, "Trust and continue");
    expect(document.activeElement).toBe(await heading("Check the Git program"));
    expect(inSheet().getByText(gitPath)).toBeTruthy();
    expect(screen.queryByText(/Choose a different Git program/)).toBeNull();
    expect(inSheet().getByRole("button", { name: "Run version check" })).toBeTruthy();

    await press(user, "Run version check");
    expect(document.activeElement).toBe(await heading("Allow Git to identify repository?"));
    expect(
      inSheet()
        .getAllByRole("listitem")
        .filter((item) => item.textContent?.includes("git rev-parse")),
    ).toHaveLength(6);
    expect(inSheet().getByRole("button", { name: "Allow 6 queries" })).toBeTruthy();

    await press(user, "Allow 6 queries");
    expect(document.activeElement).toBe(await heading("Ready to add repository"));
    expect(inSheet().getByRole("button", { name: "Confirm registration" })).toBeTruthy();
    const facts = inSheet().getByText("Project name").closest("dl");
    if (facts === null) throw new Error("Proposal facts missing");
    expect(within(facts).getByText("C:\\work\\repository")).toBeTruthy();
    expect(within(facts).getByText("2.53.0.windows.1")).toBeTruthy();

    await press(user, "Confirm registration");
    const added = await heading("repository was added");
    expect(document.activeElement).toBe(added);
    expect(toneOf(added)).toBe("success");
    expect(inSheet().getByText("Added")).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: "Open Project repository, new" }),
    ).toBeTruthy();
    expect(fake.steps()).toEqual([
      "decide-trust",
      "prepare-git",
      "decide-git-version",
      "decide-identity-queries",
      "prepare",
      "confirm",
    ]);
  });

  it("reuses the approved Git for a second folder and says which Git it uses", async () => {
    const fake = registrationApi();
    const { user } = await reachProposal(fake);
    await press(user, "Confirm registration");
    await heading("repository was added");
    await press(user, "Add another repository");
    await heading("Do you trust this repository?");
    expect(
      screen.getByText(
        "Trusting runs nothing by itself. Next, Ragnarok identifies the repository with the Git program you already approved (Git 2.53.0.windows.1).",
      ),
    ).toBeTruthy();
    await press(user, "Trust and continue");
    await heading("Ready to add repository");
    expect(fake.steps().slice(6)).toEqual(["decide-trust", "prepare"]);
  });

  it.each([
    ["Trust", "Cancelled. Nothing was run.", 0],
    ["Git version", "Cancelled. Git was not run.", 1],
    ["Git access", "Cancelled. Git only read its own version; no repository query was run.", 2],
  ] as const)(
    "cancels at %s with Esc, notes what ran and returns focus to Add",
    async (_step, note, advances) => {
      const { user } = await startAdding();
      await heading("Do you trust this repository?");
      const path = [
        ["Trust and continue", "Run version check"],
        ["Run version check", "Allow 6 queries"],
      ] as const;
      for (const [name, next] of path.slice(0, advances)) {
        await press(user, name);
        await screen.findByRole("button", { name: next });
      }
      await user.keyboard("{Escape}");
      expect(await screen.findByText(note, { selector: "p[role=status]" })).toBeTruthy();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Add existing repository" }),
      );
    },
  );

  it("changes nothing when the folder dialog is cancelled", async () => {
    const fake = registrationApi({}, { status: "cancelled" });
    await startAdding(fake);
    expect(await heading("Choose a Project")).toBeTruthy();
    expect(fake.steps()).toEqual([]);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add existing repository" }),
    );
  });

  it.each(preparationOutcomes)(
    "answers preparation %j with its outcome",
    async (result, expected) => {
      const { user, fake } = await startAdding(registrationApi({ prepare: result }));
      await reachPreparation(user);
      const title = await heading(expected.title);
      expect(document.activeElement).toBe(title);
      await settled();
      expect(fake.listProjects).toHaveBeenCalledTimes(expected.reads ?? 1);
      const outcome = within(outcomeOf(title));
      expect(outcome.getByText(expected.word)).toBeTruthy();
      if (expected.reference === undefined) expect(outcome.queryByText(/^Reference:/)).toBeNull();
      else expect(outcome.getByText(`Reference: ${expected.reference}`)).toBeTruthy();
      expect(buttonNames(title)).toEqual(expected.buttons);
      if (expected.nothing === undefined) expect(outcome.queryByText(/^Nothing /)).toBeNull();
      else expect(outcome.getByText(expected.nothing)).toBeTruthy();
    },
  );

  it("tells the user to install Git when it can't be started and retries the check", async () => {
    const fake = registrationApi({
      "prepare-git": [
        { status: "unavailable", code: "GIT_UNAVAILABLE" },
        {
          status: "git-prepared",
          selectionId: "55555555-5555-4555-8555-555555555555",
          executablePath: gitPath,
        },
      ],
    });
    const { user } = await startAdding(fake);
    await heading("Do you trust this repository?");
    await press(user, "Trust and continue");
    expect(toneOf(await heading("Git can't be started"))).toBe("error");
    expect(
      screen.getByText(
        "Ragnarok couldn't find or start Git. Install Git for Windows, then try again.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Reference: GIT_UNAVAILABLE")).toBeTruthy();
    await press(user, "Try again");
    expect(await heading("Check the Git program")).toBeTruthy();
  });

  it("retries a busy confirmation", async () => {
    const fake = registrationApi({
      confirm: [
        { status: "unavailable", code: "REGISTRY_BUSY" },
        { status: "registered", projectId, name: "repository" },
      ],
    });
    const { user } = await reachProposal(fake);
    await press(user, "Confirm registration");
    expect(toneOf(await heading("Projects are busy"))).toBe("warn");
    await press(user, "Try again");
    expect(await heading("repository was added")).toBeTruthy();
  });

  it("asks to check Git again after it changed, without the old approval", async () => {
    const fake = registrationApi({
      confirm: { status: "unavailable", code: "GIT_CONFIRMATION_REQUIRED" },
    });
    const { user } = await reachProposal(fake);
    await press(user, "Confirm registration");
    expect(toneOf(await heading("Confirm Git again"))).toBe("warn");
    await press(user, "Check Git again");
    expect(await heading("Check the Git program")).toBeTruthy();
    expect(fake.steps().at(-1)).toBe("prepare-git");
  });
  // The title is sp-s1's, kept word for word so that proof stays found. Since AF-B1 the primary
  // button is drawn last: "Back to Projects" comes first, then "Choose another folder".
  it("SP-B6: keeps the hidden owner's words and offers another folder before Back", async () => {
    const fake = registrationApi({
      prepare: { status: "belongs-to-project", projectId, name: "chess", hiddenFromList: true },
    });
    const { user } = await startAdding(fake);
    await reachPreparation(user);
    const title = await heading("This worktree is part of a Project you removed from your list");
    const outcome = within(outcomeOf(title));
    expect(outcome.getByText("Not added")).toBeTruthy();
    expect(
      outcome.getByText(
        "This worktree belongs to Project chess, which is hidden from your list. Add chess's own folder again to bring it back. Adding further worktrees is not supported yet.",
      ),
    ).toBeTruthy();
    expect(outcome.getByText("Nothing was created or changed.")).toBeTruthy();
    expect(outcome.queryByText(/^Reference:/)).toBeNull();
    expect(buttonNames(title)).toEqual(["Back to Projects", "Choose another folder"]);
    expect(screen.queryByRole("button", { name: "Show chess" })).toBeNull();
    await press(user, "Choose another folder");
    await heading("Do you trust this repository?");
    expect(fake.chooseRepository).toHaveBeenCalledTimes(2);
  });
});

describe("Add existing repository: the tone of a known outcome", () => {
  const hiddenOwner: readonly [ProjectRegistrationResult, Pick<Expected, "title" | "tone">] = [
    { status: "belongs-to-project", projectId, name: "chess", hiddenFromList: true },
    { title: "This worktree is part of a Project you removed from your list", tone: "neutral" },
  ];
  it.each([...preparationOutcomes, hiddenOwner])(
    "SP-B8: carries the tone of preparation %j as data-tone, never Broken",
    async (result, expected) => {
      const { user } = await startAdding(registrationApi({ prepare: result }));
      await reachPreparation(user);
      const tone = outcomeOf(await heading(expected.title)).getAttribute("data-tone");
      expect(tone).toBe(expected.tone);
      expect(tone).not.toBe("broken");
    },
  );
});

describe("Add existing repository: the approved words of each outcome", () => {
  type Words = Readonly<{
    result: ProjectRegistrationResult;
    word: string;
    title: string;
    /** Every line under the title, in order. */
    under: readonly string[];
  }>;
  const named = { projectId, name: "chess" };
  /** Written out here, never read from the mapper: a changed word must fail a row. */
  const approved: readonly Words[] = [
    {
      result: { status: "registered", ...named },
      word: "Added",
      title: "chess was added",
      under: ["It is now in your Projects list. Opening it checks access to its local storage."],
    },
    {
      result: { status: "already-registered", ...named },
      word: "Already registered",
      title: "chess is already registered",
      under: ["This folder already belongs to Project chess. No second Project was created."],
    },
    {
      result: { status: "restored-to-list", ...named },
      word: "Back in your list",
      title: "chess is back in your list",
      under: [
        "This folder was already registered, so Ragnarok brought back the same Project with its saved data. No second Project was created.",
      ],
    },
    {
      result: { status: "belongs-to-project", ...named },
      word: "Not added",
      title: "This worktree is part of a Project you already have",
      under: [
        "This worktree belongs to Project chess. Adding further worktrees is not supported yet.",
        "Nothing was created or changed.",
      ],
    },
    {
      result: { status: "pending-recovery", code: "REGISTRATION_INCOMPLETE" },
      word: "Needs recovery",
      title: "Adding repository was interrupted",
      under: [
        "Ragnarok stopped before the Project was fully created. It appears in your list as “Registration incomplete”.",
        "Recovery is not available in this version, so this repository stays blocked for now. Nothing was deleted.",
        "Reference: REGISTRATION_INCOMPLETE",
      ],
    },
    {
      result: { status: "rejected", code: "REPOSITORY_NOT_FOUND" },
      word: "Not added",
      title: "The selected folder can't be found",
      under: [
        "It may have been moved, renamed or deleted after you chose it.",
        "Nothing was created.",
        "Reference: REPOSITORY_NOT_FOUND",
      ],
    },
    {
      result: { status: "unavailable", code: "REPOSITORY_INACCESSIBLE" },
      word: "Not added",
      title: "Ragnarok can't open this folder",
      under: [
        "Windows denied access to it. Check the folder's permissions, then try again.",
        "Nothing was created.",
        "Reference: REPOSITORY_INACCESSIBLE",
      ],
    },
    {
      result: { status: "rejected", code: "NOT_WORKING_TREE" },
      word: "Not added",
      title: "This folder can't be added as a Project",
      under: [
        "Choose the repository's working folder: the one that contains your checked-out files. A .git folder or a bare repository can't be added.",
        "Nothing was created.",
        "Reference: NOT_WORKING_TREE",
      ],
    },
    {
      result: { status: "unavailable", code: "GIT_QUERY_FAILED", exitCode: 128 },
      word: "Not added",
      title: "Git couldn't read this folder as a repository",
      under: [
        "The folder may not be a Git repository, or Git may have refused its configuration. Git's own messages are not shown here.",
        "Nothing was created.",
        "Reference: GIT_QUERY_FAILED",
      ],
    },
    {
      result: { status: "unavailable", code: "IDENTITY_CAPABILITY_UNAVAILABLE" },
      word: "Not supported",
      title: "Ragnarok can't identify this drive reliably",
      under: [
        "Projects need a local drive whose folders keep a stable identity. Network and virtual drives are not supported in this version.",
        "Nothing was created.",
        "Reference: IDENTITY_CAPABILITY_UNAVAILABLE",
      ],
    },
    {
      result: { status: "rejected", code: "REPOSITORY_IDENTITY_CHANGED" },
      word: "Not added",
      title: "The folder changed since it was checked",
      under: [
        "Something went wrong while checking it.",
        "Nothing was created.",
        "Reference: REPOSITORY_IDENTITY_CHANGED",
      ],
    },
    {
      result: { status: "unavailable", code: "GIT_CONFIRMATION_REQUIRED" },
      word: "Confirmation needed",
      title: "Confirm Git again",
      under: [
        "The Git program changed since you approved it, for example after an update. Ragnarok won't run it until you check it again.",
        "Nothing was created.",
        "Reference: GIT_CONFIRMATION_REQUIRED",
      ],
    },
    {
      result: { status: "unavailable", code: "GIT_UNAVAILABLE" },
      word: "Git unavailable",
      title: "Git can't be started",
      under: [
        "Ragnarok couldn't find or start Git. Install Git for Windows, then try again.",
        "Nothing in the repository was read.",
        "Reference: GIT_UNAVAILABLE",
      ],
    },
    {
      result: { status: "unavailable", code: "REGISTRY_BUSY" },
      word: "Busy",
      title: "Projects are busy",
      under: [
        "Another Ragnarok window is updating your Projects. Wait a moment, then try again.",
        "Nothing was created.",
        "Reference: REGISTRY_BUSY",
      ],
    },
  ];

  it.each(approved)('MG-B8: says the approved words of "$title"', async (row) => {
    const { user } = await startAdding(registrationApi({ prepare: row.result }));
    await reachPreparation(user);
    const outcome = outcomeOf(await heading(row.title));
    const lines = [...outcome.querySelectorAll("p, h2")].map((line) => line.textContent);
    expect(lines).toEqual([row.word, row.title, ...row.under]);
  });
});

describe("Add existing repository consents", () => {
  it("sends each consent under its own name", async () => {
    const { user, fake } = await reachProposal();
    await press(user, "Confirm registration");
    await heading("repository was added");
    const sent = (step: string): Record<string, unknown> => {
      const found = fake.calls.find((call) => call.step === step);
      if (found === undefined) throw new Error(`No ${step} call`);
      return Object.fromEntries(Object.entries(found));
    };
    const version = sent("decide-git-version");
    const queries = sent("decide-identity-queries");
    expect(version["executableConsentId"]).toEqual(expect.any(String));
    expect(version).not.toHaveProperty("consentId");
    expect(queries["identityQueryConsentId"]).toEqual(expect.any(String));
    expect(queries).not.toHaveProperty("consentId");
    expect(queries["identityQueryConsentId"]).not.toBe(version["executableConsentId"]);
    expect(sent("prepare")["identityQueryConsentId"]).toBe(queries["identityQueryConsentId"]);
    expect(sent("confirm")["identityQueryConsentId"]).toBe(queries["identityQueryConsentId"]);
  });
});

/** An answer that ends a flow at any call site: every step, and the folder choice, can give it. */
type Ending = Exclude<RepositoryChoiceResult, { status: "repository-selected" }>;
type Site = "the folder choice" | Exclude<RendererRegistrationRequest["step"], "remove-from-list">;

/** The seven call sites of the flow, each with the presses that lead to its answer. */
const sites: ReadonlyArray<readonly [Site, number]> = [
  ["the folder choice", 0],
  ["decide-trust", 1],
  ["prepare-git", 1],
  ["decide-git-version", 2],
  ["decide-identity-queries", 3],
  ["prepare", 3],
  ["confirm", 4],
];
const presses = [
  "Trust and continue",
  "Run version check",
  "Allow 6 queries",
  "Confirm registration",
] as const;
const pressesTo = (site: Site) => sites.find(([name]) => name === site)?.[1] ?? 0;

/** A fake whose call site `site` gives `answer` (an ending, or a held promise of one). */
const answering = (site: Site, answer: Ending | Promise<Ending>) =>
  site === "the folder choice" ? registrationApi({}, answer) : registrationApi({ [site]: answer });

/** Starts adding and presses forward until the call site `site` has been asked. */
async function reach(site: Site, fake: Fake) {
  const { user } = await startAdding(fake);
  for (const name of presses.slice(0, pressesTo(site)))
    await user.click(await screen.findByRole("button", { name }));
  return user;
}

const gitMissing = { status: "unavailable", code: "GIT_UNAVAILABLE" } as const;
/**
 * Trusts the folder, tries a Git that could not be started again and cancels while that second
 * `prepare-git` waits: a running step takes no Cancel, this outcome still does.
 */
async function cancelGitRetry(user: ReturnType<typeof userEvent.setup>) {
  await heading("Do you trust this repository?");
  await press(user, "Trust and continue");
  await heading("Git can't be started");
  await press(user, "Try again");
  await press(user, "Cancel");
  expect(screen.queryByRole("dialog")).toBeNull();
}

/** A held answer: the call stays pending until the test rejects it. */
function held<Answer>() {
  const call = { fail: (_reason: Error): void => undefined };
  const answer = new Promise<Answer>((_resolve, reject) => {
    call.fail = reject;
  });
  /** Rejects the call, waits for the rejection to settle and lets the handlers run. */
  const reject = async () => {
    call.fail(new Error("The preload call rejected."));
    await answer.catch(() => undefined);
    await settled();
  };
  return { answer, reject };
}

const unexplained =
  "Ragnarok got an answer it can't explain. Check your Projects list before trying again.";
/** A polite live paragraph holding `text`: the workspace's, or the open sheet's. */
const announced = async (text: string) =>
  (await screen.findAllByText(text, { selector: "p[aria-live=polite]" }))[0];
const busyWords = "A Project is being opened or updated. Try again when it finishes.";

/** The "Unknown result" outcome, whole: words, Broken tone, reference, one way out, a re-read. */
async function expectUnknownResult(fake: Fake, reference: string, body = unexplained) {
  const title = await heading("Ragnarok couldn't confirm what happened");
  expect(document.activeElement).toBe(title);
  const outcome = within(outcomeOf(title));
  expect(outcome.getByText("Unknown result")).toBeTruthy();
  expect(outcome.getByText(body)).toBeTruthy();
  expect(outcome.queryByText(/^Nothing /)).toBeNull();
  expect(outcome.getByText(`Reference: ${reference}`)).toBeTruthy();
  expect(buttonNames(title)).toEqual(["Back to Projects"]);
  expect(outcomeOf(title).getAttribute("data-tone")).toBe("broken");
  expect(screen.queryByText("Ragnarok couldn't add this repository")).toBeNull();
  expect(await announced("Unknown result. Ragnarok couldn't confirm what happened")).toBeTruthy();
  await waitFor(() => expect(fake.listProjects).toHaveBeenCalledTimes(2));
  return title;
}

describe("Add existing repository: results nobody can explain", () => {
  it("SP-B1: reads a coded answer with no words of its own as Unknown result, in the Broken tone", async () => {
    const fake = answering("prepare", { status: "broken", code: "INTERNAL_FAILURE" });
    await reach("prepare", fake);
    await expectUnknownResult(fake, "INTERNAL_FAILURE");
  });

  it.each(sites)("SP-B1: reads an unexplained code at %s as Unknown result", async (site) => {
    const fake = answering(site, {
      status: "unavailable",
      code: "PROJECT_REGISTRATION_UNAVAILABLE",
    });
    await reach(site, fake);
    const title = await expectUnknownResult(fake, "PROJECT_REGISTRATION_UNAVAILABLE");
    // No folder was chosen at the folder choice, and the outcome names none anywhere.
    expect(within(outcomeOf(title)).queryByText(/repository|work/)).toBeNull();
  });

  const unexplainedCodes: ReadonlyArray<readonly [Site, Ending]> = [
    ["confirm", { status: "broken", code: "PROJECT_REGISTRATION_TRANSPORT_FAILED" }],
    ["prepare", { status: "rejected", code: "PROJECT_ACTIVE" }],
    ["decide-trust", { status: "unavailable", code: "REPOSITORY_TRUST_REQUIRED" }],
  ];
  it.each(unexplainedCodes)(
    "SP-B1: gives the unexplained answer of %s %j its own code as the reference",
    async (site, answer) => {
      const fake = answering(site, answer);
      await reach(site, fake);
      await expectUnknownResult(fake, "code" in answer ? answer.code : "");
    },
  );

  it("SP-B1: reads an untyped wire answer with an unknown code as Unknown result", async () => {
    const fake = registrationApi({
      prepare: wireAnswer({ status: "broken", code: "SOMETHING_NEW" }),
    });
    await reach("prepare", fake);
    await expectUnknownResult(fake, "SOMETHING_NEW");
  });

  const uncoded: ReadonlyArray<readonly [Site, ProjectRegistrationResult]> = [
    ["confirm", { status: "cancelled" }],
    ["prepare", { status: "cancelled" }],
    ["prepare-git", { status: "trust-recorded" }],
  ];
  it.each(uncoded)(
    "SP-B2: reads the answer of %s %j, which has no code and is not waited for, as Unknown result",
    async (site, answer) => {
      const fake = registrationApi({ [site]: answer });
      await reach(site, fake);
      await expectUnknownResult(fake, "UNKNOWN_RESULT");
    },
  );

  it("SP-B2: guard: returns to the Projects view when the folder choice answers cancelled", async () => {
    const fake = answering("the folder choice", { status: "cancelled" });
    await reach("the folder choice", fake);
    expect(await heading("Choose a Project")).toBeTruthy();
    expect(screen.queryByText("Unknown result")).toBeNull();
    expect(screen.queryByText(/^Reference:/)).toBeNull();
    expect(fake.listProjects).toHaveBeenCalledTimes(1);
  });
});

describe("Add existing repository: a step call that rejects", () => {
  const noAnswer =
    "Ragnarok got no answer for this step. Check your Projects list before trying again.";

  it("SP-B3: ends the wait of a rejected confirm as Unknown result and reads the list again", async () => {
    const call = held<Ending>();
    const fake = answering("confirm", call.answer);
    const user = await reach("confirm", fake);
    expect(await screen.findByText("Checking again and creating the Project…")).toBeTruthy();
    const workspace = screen.getByRole("region", { name: "Project workspace" });
    expect(workspace.getAttribute("aria-busy")).toBe("true");
    await call.reject();
    await expectUnknownResult(fake, "NO_ANSWER", noAnswer);
    expect(workspace.getAttribute("aria-busy")).toBe("false");
    await press(user, "Back to Projects");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add existing repository" }),
    );
  });

  it.each(sites.filter(([site]) => site !== "confirm"))(
    "SP-B3: ends the wait of a rejected call at %s as Unknown result",
    async (site) => {
      const call = held<Ending>();
      const fake = answering(site, call.answer);
      await reach(site, fake);
      await call.reject();
      await expectUnknownResult(fake, "NO_ANSWER", noAnswer);
    },
  );

  it("SP-B3: guard: shows nothing for a rejected prepare whose run the user left for a new one", async () => {
    const call = held<ProjectRegistrationResult>();
    const fake = registrationApi({ prepare: call.answer }, [
      {
        status: "repository-selected",
        repositorySelectionId: "44444444-4444-4444-8444-444444444444",
        directory: "C:\\work\\repository",
      },
      { status: "cancelled" },
    ]);
    const user = await reach("prepare", fake);
    await press(user, "Add existing repository");
    expect(await heading("Choose a Project")).toBeTruthy();
    await call.reject();
    expect(
      screen.queryByRole("heading", { name: "Ragnarok couldn't confirm what happened" }),
    ).toBeNull();
    expect(screen.queryByText(/NO_ANSWER/)).toBeNull();
    // An unguarded rejection handler would end the flow and read the list again at once.
    expect(fake.listProjects).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { level: 2, name: "Choose a Project" })).toBeTruthy();
  });

  it("SP-B3: guard: announces only the cancellation for a rejected prepare-git the user cancelled", async () => {
    const call = held<ProjectRegistrationResult>();
    const fake = registrationApi({ "prepare-git": [gitMissing, call.answer] });
    const { user } = await startAdding(fake);
    await cancelGitRetry(user);
    await call.reject();
    expect(await announced("Cancelled. Nothing was created.")).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Ragnarok couldn't confirm what happened" }),
    ).toBeNull();
    expect(screen.queryByText(/NO_ANSWER/)).toBeNull();
    // An unguarded rejection handler would end the flow and read the list again at once.
    expect(fake.listProjects).toHaveBeenCalledTimes(1);
  });
});

/**
 * Adds "repository", then opens it into an update that never answers, so a Project stays "being
 * updated". `afterAdd` answers the workspace's own list read after the registration.
 */
async function addThenStayUpdating(afterAdd: ProjectListResult | Promise<ProjectListResult>) {
  const fake = registrationApi(undefined, undefined, {
    activateProject: async (request) =>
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
          status: "migration-required",
          diagnostic: { code: "DATABASE_MIGRATION_REQUIRED", message: "Migration required." },
        },
        runtimeHealth: { status: "healthy" },
      }),
    upgradeProject: () => new Promise(() => undefined),
  });
  const { user } = await reachProposal(fake);
  fake.listProjects.mockReturnValueOnce(Promise.resolve(afterAdd));
  await press(user, "Confirm registration");
  await heading("repository was added");
  await press(user, "Open Project");
  await screen.findByText("Updating Project…", { selector: "#ws-progress" });
  return { user, fake };
}

describe("Add existing repository: reading the Projects list again", () => {
  it("SP-B4: shows what the list holds after an Unknown result, without Refresh", async () => {
    const fake = answering("confirm", { status: "broken", code: "INTERNAL_FAILURE" });
    fake.listProjects
      .mockResolvedValueOnce({ status: "listed", projects: [], hiddenCount: 0 })
      .mockResolvedValueOnce(listedRepository());
    await reach("confirm", fake);
    await heading("Ragnarok couldn't confirm what happened");
    expect(await screen.findByRole("button", { name: "Open Project repository" })).toBeTruthy();
    expect(screen.getByText("Unknown result")).toBeTruthy();
    expect(fake.listProjects).toHaveBeenCalledTimes(2);
  });

  it("SP-B4: guard: asks for no new list read after a known failure", async () => {
    const fake = answering("prepare", { status: "rejected", code: "REPOSITORY_NOT_FOUND" });
    await reach("prepare", fake);
    await heading("The selected folder can't be found");
    await settled();
    expect(fake.listProjects).toHaveBeenCalledTimes(1);
  });

  it("SL-B10: marks the Project just added as New inside its button", async () => {
    const { user } = await reachProposal();
    await press(user, "Confirm registration");
    const added = await screen.findByRole("button", { name: "Open Project repository, new" });
    expect(within(added).getByText("New")).toBeTruthy();
  });

  it("SL-B10: shows a Project registered while the list is still loading", async () => {
    const { user, fake } = await reachProposal();
    // A list read that never answers: the list stays loading while the registration completes.
    fake.listProjects.mockReturnValueOnce(new Promise(() => undefined));
    await press(user, "Refresh");
    await screen.findByText("Loading saved Projects…");
    await press(user, "Confirm registration");
    expect(
      await screen.findByRole("button", { name: "Open Project repository, new" }),
    ).toBeTruthy();
  });

  it("SL-B5: Refresh says a Project is being updated, even while the list loads", async () => {
    const { user, fake } = await addThenStayUpdating(new Promise(() => undefined));
    expect(screen.getByText("Loading saved Projects…")).toBeTruthy();
    const refresh = screen.getByRole("button", { name: "Refresh" });
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    await user.click(refresh);
    expect(await announced(busyWords)).toBeTruthy();
    expect(fake.listProjects).toHaveBeenCalledTimes(2);
  });

  it("SL-B6: the read-failure notice's button waits while a Project is being updated", async () => {
    const { user, fake } = await addThenStayUpdating({
      status: "broken",
      code: "INTERNAL_FAILURE",
    });
    const alert = (await screen.findByText("Projects could not be read")).closest("[role=alert]");
    if (!(alert instanceof HTMLElement)) throw new Error("The read-failure notice is missing.");
    const retry = within(alert).getByRole("button", { name: "Refresh to try again" });
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    await user.click(retry);
    expect(await announced(busyWords)).toBeTruthy();
    expect(fake.listProjects).toHaveBeenCalledTimes(2);
  });
});

describe("Add existing repository: a damaged Project registry", () => {
  const damaged: ReadonlyArray<readonly [Extract<Ending, { status: "broken" }>]> = [
    [{ status: "broken", code: "REGISTRY_CORRUPT" }],
    [{ status: "broken", code: "REGISTRY_SCHEMA_UNKNOWN" }],
    [{ status: "broken", code: "REGISTRY_SCHEMA_NEWER" }],
  ];
  it.each(damaged)(
    "SP-B5: answers preparation %j with the list's own words and reads the list again",
    async (answer) => {
      const fake = answering("prepare", answer);
      fake.listProjects
        .mockResolvedValueOnce({ status: "listed", projects: [], hiddenCount: 0 })
        .mockResolvedValueOnce({ status: "broken", code: "REGISTRY_CORRUPT" });
      await reach("prepare", fake);
      const title = await heading("Saved Projects can't be read");
      expect(document.activeElement).toBe(title);
      const outcome = within(outcomeOf(title));
      expect(outcome.getByText("Not added")).toBeTruthy();
      expect(
        outcome.getByText(
          "The Project registry is damaged or was written by a newer Ragnarok. Nothing was changed or reset.",
        ),
      ).toBeTruthy();
      expect(outcome.queryByText("Nothing was created.")).toBeNull();
      expect(outcome.getByText(`Reference: ${answer.code}`)).toBeTruthy();
      expect(buttonNames(title)).toEqual(["Back to Projects"]);
      expect(outcomeOf(title).getAttribute("data-tone")).toBe("error");
      const alert = await screen.findByRole("alert");
      expect(within(alert).getByText("Saved Projects can't be read")).toBeTruthy();
      expect(fake.listProjects).toHaveBeenCalledTimes(2);
    },
  );
});

/** A folder choice that answers `C:\\work\\chess`. */
const chessChoice: RepositoryChoiceResult = {
  status: "repository-selected",
  repositorySelectionId: "44444444-4444-4444-8444-444444444444",
  directory: "C:\\work\\chess",
};
/** The one dialog in the page. */
const sheet = () => screen.getByRole("dialog");
/** A fake whose list holds "repository" and whose activation answers active, read-write. */
const withRepositoryOpenable = (answers: Parameters<typeof registrationApi>[0] = {}) =>
  registrationApi(answers, undefined, {
    listProjects: async () => listedRepository(),
    activateProject: async (request) =>
      decodeStrict(CanonicalProjectActivationResultSchema, {
        status: "active",
        request,
        access: "read-write",
        activationId: projectId,
        writerGeneration: 1,
      }),
  });

describe("Add existing repository: the sheet", () => {
  it("AS-B1: opens as one modal dialog named by its step heading, with the folder in its head", async () => {
    await startAdding(registrationApi({}, chessChoice));
    const trust = await heading("Do you trust this repository?");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    const dialog = screen.getByRole("dialog", { name: "Do you trust this repository?" });
    expect(dialog.tagName).toBe("DIALOG");
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(dialog.getAttribute("closedby")).toBe("none");
    expect(trust.id).toBe(sheetHeadingId);
    expect(document.activeElement).toBe(trust);
    const head = dialog.querySelector("header");
    if (head === null) throw new Error("The dialog has no head.");
    expect(within(head).getByText("Add existing repository")).toBeTruthy();
    expect(within(head).getByText("chess")).toBeTruthy();
    expect(within(head).getByText("C:\\work\\chess")).toBeTruthy();
    const behind = screen.getByRole("heading", { level: 2, name: "Choose a Project" });
    expect(behind.id).toBe(workHeadingId);
    expect(dialog.contains(behind)).toBe(false);
  });

  it("AS-B1: keeps the open Project's conversation behind the dialog", async () => {
    exposeApi(withRepositoryOpenable().api);
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Open Project repository" }));
    const conversation = await heading("Project repository");
    await press(user, "Add existing repository");
    await heading("Do you trust this repository?");
    expect(conversation.isConnected).toBe(true);
    expect(sheet().contains(conversation)).toBe(false);
  });

  it("AS-B1: names the folder once, in the head", async () => {
    await startAdding();
    await heading("Do you trust this repository?");
    const labels = screen.getAllByText("Selected folder");
    expect(labels).toHaveLength(1);
    expect(
      sheet()
        .querySelector("header")
        ?.contains(labels[0] ?? null),
    ).toBe(true);
    expect(screen.getAllByText("C:\\work\\repository")).toHaveLength(1);
  });

  it("AS-B2: keeps the Git version step's words, progress and heading focus in the dialog", async () => {
    const { user } = await startAdding();
    await heading("Do you trust this repository?");
    await press(user, "Trust and continue");
    const title = await heading("Check the Git program");
    expect(document.activeElement).toBe(title);
    expect(sheet().contains(title)).toBe(true);
    const items = within(within(sheet()).getByRole("list", { name: "Progress" })).getAllByRole(
      "listitem",
    );
    expect(items.map((item) => item.textContent)).toEqual([
      "Folder (done)",
      "Trust (done)",
      "Git version (current, step 3 of 5)",
      "Git access",
      "Confirm",
    ]);
    expect(items.map((item) => item.getAttribute("aria-current"))).toEqual([
      null,
      null,
      "step",
      null,
      null,
    ]);
    expect(
      within(sheet()).getByText(
        "Ragnarok will run this Git program once, only to read its version.",
      ),
    ).toBeTruthy();
    expect(within(sheet()).getByText("git --version")).toBeTruthy();
  });

  const markedSteps: ReadonlyArray<
    Readonly<{ step: string; presses: readonly string[]; marks: readonly string[] }>
  > = [
    { step: "trust", presses: [], marks: ["done", "current", "upcoming", "upcoming", "upcoming"] },
    {
      step: "Git version",
      presses: ["Trust and continue"],
      marks: ["done", "done", "current", "upcoming", "upcoming"],
    },
    {
      step: "proposal",
      presses: ["Trust and continue", "Run version check", "Allow 6 queries"],
      marks: ["done", "done", "done", "done", "current"],
    },
  ];
  it.each(markedSteps)(
    "AL-B1: marks the progress steps on the $step step",
    async ({ presses, marks }) => {
      const { user } = await startAdding();
      for (const name of presses) await user.click(await screen.findByRole("button", { name }));
      await waitFor(() => {
        const items = within(within(sheet()).getByRole("list", { name: "Progress" })).getAllByRole(
          "listitem",
        );
        expect(items.map((item) => item.getAttribute("data-mark"))).toEqual(marks);
        expect(items.findIndex((item) => item.getAttribute("aria-current") === "step")).toBe(
          marks.indexOf("current"),
        );
      });
    },
  );

  /** The names of the buttons in `foot`, in page order, and of those with the primary look. */
  const footButtons = (foot: HTMLElement) => {
    const buttons = within(foot).getAllByRole("button");
    return {
      names: buttons.map((button) => button.textContent),
      primary: buttons
        .filter((button) => button.classList.contains(seixo["primary"] ?? ""))
        .map((button) => button.textContent),
    };
  };
  const primaryLast: ReadonlyArray<
    Readonly<{
      word: string;
      site: Site;
      answer: ProjectRegistrationResult;
      title: string;
      names: readonly string[];
    }>
  > = [
    {
      word: "Added",
      site: "confirm",
      answer: { status: "registered", projectId, name: "repository" },
      title: "repository was added",
      names: ["Add another repository", "Open Project"],
    },
    {
      word: "Not added",
      site: "prepare",
      answer: { status: "rejected", code: "NOT_WORKING_TREE" },
      title: "This folder can't be added as a Project",
      names: ["Back to Projects", "Choose another folder"],
    },
    {
      word: "Busy",
      site: "confirm",
      answer: { status: "unavailable", code: "REGISTRY_BUSY" },
      title: "Projects are busy",
      names: ["Cancel", "Try again"],
    },
    {
      word: "Unknown result",
      site: "prepare",
      answer: { status: "broken", code: "INTERNAL_FAILURE" },
      title: "Ragnarok couldn't confirm what happened",
      names: ["Back to Projects"],
    },
  ];
  it.each(primaryLast)(
    "AF-B1: draws the primary button of the $word outcome last",
    async ({ site, answer, title, names }) => {
      await reach(site, registrationApi({ [site]: answer }));
      const buttons = footButtons(outcomeOf(await heading(title)));
      expect(buttons.names).toEqual(names);
      expect(buttons.primary).toEqual(names.slice(-1));
    },
  );

  it("AF-B1: keeps a step's foot as Cancel, then the primary button", async () => {
    await startAdding();
    await heading("Do you trust this repository?");
    const foot = sheet().querySelector("footer");
    if (foot === null) throw new Error("The step has no foot.");
    expect(footButtons(foot)).toEqual({
      names: ["Cancel", "Trust and continue"],
      primary: ["Trust and continue"],
    });
  });

  it("AS-B1: leaves no dialog after the flow closes", async () => {
    const { user } = await startAdding();
    await heading("Do you trust this repository?");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("AS-B3: folds the six queries until asked for", async () => {
    const { user } = await startAdding();
    await press(user, "Trust and continue");
    await press(user, "Run version check");
    await heading("Allow Git to identify repository?");
    const summary = within(sheet()).getByText("The six read-only queries");
    const folded = summary.closest("details");
    if (folded === null) throw new Error("The queries are not in a details element.");
    expect(folded.hasAttribute("open")).toBe(false);
    expect(
      within(folded)
        .getAllByRole("listitem")
        .filter((item) => item.textContent?.includes("git rev-parse")),
    ).toHaveLength(6);
    await user.click(summary);
    expect(folded.hasAttribute("open")).toBe(true);
  });

  it("AS-B3: opens the queries while they run", async () => {
    const fake = registrationApi({ prepare: held<ProjectRegistrationResult>().answer });
    await reach("prepare", fake);
    await heading("Identifying repository…");
    const running = within(sheet()).getByText("The six read-only queries").closest("details");
    expect(running?.hasAttribute("open")).toBe(true);
  });

  /** The dialog's two Cancel buttons: the head's, then the foot's. */
  const cancels = () => within(sheet()).getAllByRole("button", { name: "Cancel" });
  const cancelNote = "Cancelled. Nothing was run.";

  it("AS-B4: cancels an idle step from the head's Cancel", async () => {
    const { user } = await startAdding();
    await heading("Do you trust this repository?");
    expect(cancels()).toHaveLength(2);
    expect(
      sheet()
        .querySelector("header")
        ?.contains(cancels()[0] ?? null),
    ).toBe(true);
    expect(within(sheet()).getByText("Esc cancels")).toBeTruthy();
    await user.click(cancels()[0] as HTMLElement);
    expect(screen.queryByRole("dialog")).toBeNull();
    const centre = within(screen.getByRole("region", { name: "Project workspace" }));
    expect(centre.getByText(cancelNote)).toBeTruthy();
  });

  it("AS-B4: cancels an idle step with Esc", async () => {
    const { user } = await startAdding();
    await heading("Do you trust this repository?");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    const centre = within(screen.getByRole("region", { name: "Project workspace" }));
    expect(centre.getByText(cancelNote)).toBeTruthy();
  });

  it.each([
    {
      name: "the version check running",
      site: "decide-git-version",
      title: "Check the Git program",
      primary: "Run version check",
    },
    {
      name: "the queries running",
      site: "prepare",
      title: "Identifying repository…",
      primary: "Confirm registration",
    },
    {
      name: "the confirmation running",
      site: "confirm",
      title: "Ready to add repository",
      primary: "Confirm registration",
    },
  ] as const)(
    "AS-B4: keeps a running step's controls focusable, unavailable and deaf ($name)",
    async ({ site, title, primary }) => {
      const fake = registrationApi({ [site]: held<ProjectRegistrationResult>().answer });
      const user = await reach(site, fake);
      await waitFor(() =>
        expect(within(sheet()).getByText("Running — cannot be cancelled")).toBeTruthy(),
      );
      const hint = within(sheet()).getByText("Running — cannot be cancelled");
      expect(hint.id).not.toBe("");
      const asked = fake.steps();
      const controls = [within(sheet()).getByRole("button", { name: primary }), ...cancels()];
      expect(controls).toHaveLength(3);
      for (const control of controls) {
        expect(control.getAttribute("aria-disabled")).toBe("true");
        expect(control.hasAttribute("disabled")).toBe(false);
        expect(control.getAttribute("aria-describedby")).toBe(hint.id);
        await user.click(control);
      }
      await user.keyboard("{Escape}{Escape}");
      await settled();
      expect(screen.getByRole("dialog", { name: title })).toBeTruthy();
      expect(fake.steps()).toEqual(asked);
    },
  );

  it("AS-B4: gives an outcome no close button and no Esc", async () => {
    const { user } = await reachProposal();
    await press(user, "Confirm registration");
    await heading("repository was added");
    expect(within(sheet()).queryByRole("button", { name: "Cancel" })).toBeNull();
    await user.keyboard("{Escape}{Escape}");
    expect(screen.getByRole("dialog", { name: "repository was added" })).toBeTruthy();
  });

  it("AS-B10: says the centre is busy while the version check runs, and not on the trust step", async () => {
    const fake = registrationApi({
      "decide-git-version": held<ProjectRegistrationResult>().answer,
    });
    const { user } = await startAdding(fake);
    await heading("Do you trust this repository?");
    const centre = screen.getByRole("region", { name: "Project workspace" });
    expect(sheet().contains(centre)).toBe(false);
    expect(within(centre).getByRole("heading", { name: "Choose a Project" })).toBeTruthy();
    expect(centre.getAttribute("aria-busy")).toBe("false");
    await press(user, "Trust and continue");
    await press(user, "Run version check");
    await within(sheet()).findByText("Running — cannot be cancelled");
    expect(centre.getAttribute("aria-busy")).toBe("true");
  });

  it("AS-B6: shows the Added outcome inside the dialog, with its tone and kind", async () => {
    const { user } = await reachProposal();
    await press(user, "Confirm registration");
    const title = await heading("repository was added");
    const dialog = screen.getByRole("dialog", { name: "repository was added" });
    expect(document.activeElement).toBe(title);
    expect(within(dialog).getByText("Added")).toBeTruthy();
    expect(outcomeOf(title).getAttribute("data-tone")).toBe("success");
    expect(dialog.contains(outcomeOf(title))).toBe(true);
    expect(dialog.getAttribute("data-kind")).toBe("outcome");
    expect(buttonNames(title)).toEqual(["Add another repository", "Open Project"]);
  });

  /** The path the icon component draws for the stave `name`. */
  function staveOf(name: RunaIconName) {
    // No JSX here: Odin's test scanner reads a self-closing tag after `}` as a regular expression.
    const drawn = render(createElement(RunaIcon, { name }));
    const path = drawn.container.querySelector("path")?.getAttribute("d");
    drawn.unmount();
    return path;
  }
  const seals: ReadonlyArray<
    Readonly<{
      word: string;
      stave: RunaIconName;
      answer: ProjectRegistrationResult;
      /** The step that gives the answer; the confirmation when not given. */
      site?: "confirm" | "prepare";
    }>
  > = [
    {
      word: "Added",
      stave: "circle-check",
      answer: { status: "registered", projectId, name: "x" },
    },
    {
      word: "Unknown result",
      stave: "triangle-alert",
      answer: wireAnswer({ status: "broken", code: "NEW" }),
    },
    {
      word: "Already registered",
      stave: "info",
      answer: { status: "already-registered", projectId, name: "x" },
    },
    {
      word: "Not added",
      stave: "git-branch",
      answer: { status: "belongs-to-project", projectId, name: "chess" },
    },
    {
      word: "Not supported",
      stave: "ban",
      answer: wireAnswer({ status: "broken", code: "IDENTITY_CAPABILITY_UNAVAILABLE" }),
    },
    {
      word: "Not added",
      stave: "circle-x",
      answer: { status: "rejected", code: "REPOSITORY_NOT_FOUND" },
      site: "prepare",
    },
    {
      word: "Busy",
      stave: "clock",
      answer: wireAnswer({ status: "broken", code: "REGISTRY_BUSY" }),
    },
    {
      word: "Confirmation needed",
      stave: "shield-check",
      answer: wireAnswer({ status: "broken", code: "GIT_CONFIRMATION_REQUIRED" }),
    },
    {
      word: "Needs recovery",
      stave: "triangle-alert",
      answer: wireAnswer({ status: "broken", code: "REGISTRATION_INCOMPLETE" }),
    },
  ];
  it.each(seals)(
    "AS-B6: seals the $word outcome with the $stave stave",
    async ({ word, stave, answer, site = "confirm" }) => {
      const expected = staveOf(stave);
      await reach(site, registrationApi({ [site]: answer }));
      const outcome = await waitFor(() => {
        const found = sheet().querySelector<HTMLElement>("[data-tone]");
        if (found === null) throw new Error("No outcome yet.");
        return found;
      });
      expect(within(outcome).getByText(word)).toBeTruthy();
      expect(expected).toBeTruthy();
      expect(outcome.querySelector("svg path")?.getAttribute("d")).toBe(expected);
    },
  );

  it("AS-B6: shows an answer nobody can explain as Broken inside the dialog", async () => {
    const fake = registrationApi({
      confirm: wireAnswer({ status: "broken", code: "UNKNOWN_RESULT" }),
    });
    const { user } = await reachProposal(fake);
    await press(user, "Confirm registration");
    const title = await heading("Ragnarok couldn't confirm what happened");
    expect(outcomeOf(title).getAttribute("data-tone")).toBe("broken");
    expect(within(sheet()).getByText("Unknown result")).toBeTruthy();
    expect(within(sheet()).getByText("Reference: UNKNOWN_RESULT")).toBeTruthy();
    expect(sheet().getAttribute("data-kind")).toBe("outcome");
  });

  it("AS-B6: shows no folder in the head when the folder choice failed", async () => {
    await startAdding(
      registrationApi({}, { status: "unavailable", code: "PROJECT_REGISTRATION_UNAVAILABLE" }),
    );
    await heading("Ragnarok couldn't confirm what happened");
    const head = sheet().querySelector("header");
    expect(head?.textContent).toBe("Add existing repository");
    expect(head?.querySelector("code")).toBeNull();
  });

  const cancelledChoice: RepositoryChoiceResult = { status: "cancelled" };
  const selectedChoice: RepositoryChoiceResult = {
    status: "repository-selected",
    repositorySelectionId: "44444444-4444-4444-8444-444444444444",
    directory: "C:\\work\\repository",
  };
  const addButton = () => screen.getByRole("button", { name: "Add existing repository" });
  type User = ReturnType<typeof userEvent.setup>;
  const closings: ReadonlyArray<
    Readonly<{
      way: string;
      control: string;
      fake?: () => Fake;
      /** Brings the flow to where it closes, and closes it. */
      close(user: User): Promise<void>;
      target?: () => HTMLElement;
    }>
  > = [
    {
      way: "Add another repository, the folder choice cancelled",
      control: "Add existing repository",
      fake: () => registrationApi({}, [selectedChoice, cancelledChoice]),
      close: async (user) => {
        await reachPreparation(user);
        await press(user, "Confirm registration");
        await heading("repository was added");
        await press(user, "Add another repository");
      },
    },
    {
      way: "Choose another folder, the folder choice cancelled",
      control: "Add existing repository",
      fake: () =>
        registrationApi({ prepare: { status: "rejected", code: "REPOSITORY_NOT_FOUND" } }, [
          selectedChoice,
          cancelledChoice,
        ]),
      close: async (user) => {
        await reachPreparation(user);
        await heading("The selected folder can't be found");
        await press(user, "Choose another folder");
      },
    },
    { way: "Esc", control: "Add existing repository", close: (user) => user.keyboard("{Escape}") },
    {
      way: "the foot's Cancel",
      control: "Add existing repository",
      close: (user) => user.click(cancels()[1] as HTMLElement),
    },
    {
      way: "the head's Cancel",
      control: "Add existing repository",
      close: (user) => user.click(cancels()[0] as HTMLElement),
    },
    {
      way: "an outcome's Back to Projects",
      control: "Add existing repository",
      fake: () =>
        registrationApi({ prepare: { status: "rejected", code: "REPOSITORY_NOT_FOUND" } }),
      close: async (user) => {
        await reachPreparation(user);
        await heading("The selected folder can't be found");
        await press(user, "Back to Projects");
      },
    },
    {
      way: "an outcome's Show chess",
      control: "the Project's row",
      fake: () =>
        registrationApi(
          { prepare: { status: "belongs-to-project", projectId, name: "chess" } },
          undefined,
          { listProjects: async () => listedRepository() },
        ),
      close: async (user) => {
        await reachPreparation(user);
        await heading("This worktree is part of a Project you already have");
        await press(user, "Show chess");
      },
      target: () => screen.getByRole("button", { name: "Open Project repository" }),
    },
  ];

  it.each(closings)(
    "AS-B5: hands focus to $control with no dialog in the page ($way)",
    async ({ fake, close, target }) => {
      const { user } = await startAdding(fake?.());
      await heading("Do you trust this repository?");
      const control = (target ?? addButton)();
      const watch = watchFocus();
      try {
        await close(user);
        await waitFor(() => expect(document.activeElement).toBe(control));
        expect(watch.on(control)).toEqual([false]);
        expect(screen.queryByRole("dialog")).toBeNull();
      } finally {
        watch.stop();
      }
    },
  );

  /** The dialog's own polite live paragraph. */
  function liveOf(dialog: HTMLElement): HTMLElement {
    const live = dialog.querySelectorAll<HTMLElement>("[aria-live=polite]");
    if (live.length !== 1) throw new Error(`The dialog has ${live.length} live elements.`);
    return live[0] as HTMLElement;
  }
  /** Every change in the page from now on, in order, as the observer recorded it. */
  function recordPage() {
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => {
      records.push(...observer.takeRecords());
      observer.disconnect();
      return records;
    };
  }
  const holdsDialog = (nodes: NodeList) =>
    [...nodes].some((node) => node instanceof HTMLElement && node.matches("dialog"));
  const unknownWords = "Unknown result. Ragnarok couldn't confirm what happened";

  it("AS-B7: announces an outcome in the dialog's own live paragraph, empty when the sheet opened", async () => {
    const { user } = await startAdding();
    await heading("Do you trust this repository?");
    const live = liveOf(sheet());
    expect(live.textContent).toBe("");
    await reachPreparation(user);
    await press(user, "Confirm registration");
    await heading("repository was added");
    await waitFor(() => expect(live.textContent).toBe("Added. repository was added"));
    expect(liveOf(sheet())).toBe(live);
  });

  it("AS-B7: announces the proposal in the same paragraph", async () => {
    const { user } = await startAdding();
    await heading("Do you trust this repository?");
    const live = liveOf(sheet());
    await reachPreparation(user);
    await heading("Ready to add repository");
    await waitFor(() => expect(live.textContent).toBe("Ready to add repository."));
  });

  it("AS-B7: gives a sheet that opens on an outcome its words after it is in the page", async () => {
    exposeApi(
      registrationApi({}, { status: "unavailable", code: "PROJECT_REGISTRATION_UNAVAILABLE" }).api,
    );
    render(<App />);
    const add = await screen.findByRole("button", { name: "Add existing repository" });
    const stop = recordPage();
    await userEvent.setup().click(add);
    await heading("Ragnarok couldn't confirm what happened");
    const live = liveOf(sheet());
    await waitFor(() => expect(live.textContent).toBe(unknownWords));
    const records = stop();
    const inserted = records.findIndex((record) => holdsDialog(record.addedNodes));
    const spoken = records.findIndex((record) => live.contains(record.target));
    expect(inserted).toBeGreaterThan(-1);
    // The paragraph was inserted with the dialog, empty: its words are a later change of its own.
    expect(spoken).toBeGreaterThan(inserted);
  });

  /** An add that ends as Unknown result at the first step and goes back to Projects. */
  async function addEndingUnknown(user: User) {
    await press(user, "Add existing repository");
    await heading("Do you trust this repository?");
    const live = liveOf(sheet());
    const emptyAtOpen = live.textContent === "";
    await press(user, "Trust and continue");
    await heading("Ragnarok couldn't confirm what happened");
    await waitFor(() => expect(live.textContent).toBe(unknownWords));
    await press(user, "Back to Projects");
    return emptyAtOpen;
  }
  const unknownAtTrust = () =>
    registrationApi({
      "decide-trust": { status: "unavailable", code: "PROJECT_REGISTRATION_UNAVAILABLE" },
    });

  it("AS-B7: opens a second add with an empty paragraph", async () => {
    const { user } = await startAdding();
    await heading("Do you trust this repository?");
    await user.keyboard("{Escape}");
    await press(user, "Add existing repository");
    await heading("Do you trust this repository?");
    expect(liveOf(sheet()).textContent).toBe("");
    await settled();
    expect(liveOf(sheet()).textContent).toBe("");
  });

  it("AS-B7: announces the same outcome again in a second run", async () => {
    exposeApi(unknownAtTrust().api);
    render(<App />);
    const user = userEvent.setup();
    await screen.findByRole("button", { name: "Add existing repository" });
    expect(await addEndingUnknown(user)).toBe(true);
    expect(await addEndingUnknown(user)).toBe(true);
  });

  /**
   * Presses "Add existing repository" and, while the folder choice has not answered, makes the
   * page announce "Loading saved Projects…" (Refresh pressed during a list read that is held);
   * then the folder choice answers and the sheet opens on the trust step.
   */
  async function openAfterPageAnnouncement() {
    const folder = { choose: (_choice: RepositoryChoiceResult): void => undefined };
    const choice = new Promise<RepositoryChoiceResult>((resolve) => {
      folder.choose = resolve;
    });
    const fake = registrationApi({}, choice);
    exposeApi(fake.api);
    render(<App />);
    const user = userEvent.setup();
    const add = await screen.findByRole("button", { name: "Add existing repository" });
    await waitFor(() => expect(fake.listProjects).toHaveBeenCalledTimes(1));
    await settled();
    fake.listProjects.mockReturnValueOnce(new Promise<ProjectListResult>(() => undefined));
    await user.click(add);
    await press(user, "Refresh");
    await press(user, "Refresh");
    expect(await announced("Loading saved Projects…")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    folder.choose({
      status: "repository-selected",
      repositorySelectionId: "44444444-4444-4444-8444-444444444444",
      directory: "C:\\work\\repository",
    });
    await heading("Do you trust this repository?");
    return user;
  }

  it("AF-B2: keeps an announcement made while the folder is being chosen out of the sheet", async () => {
    await openAfterPageAnnouncement();
    const live = liveOf(sheet());
    await settled();
    expect(live.textContent).toBe("");
  });

  it("AF-B2: still copies what the flow announces after such an announcement", async () => {
    const user = await openAfterPageAnnouncement();
    const live = liveOf(sheet());
    await reachPreparation(user);
    await heading("Ready to add repository");
    await waitFor(() => expect(live.textContent).toBe("Ready to add repository."));
  });

  it("AS-B7: announces the same outcome again when a retry in the same sheet ends the same way", async () => {
    const busy = { status: "unavailable", code: "REGISTRY_BUSY" } as const;
    const fake = registrationApi({ confirm: [busy, busy] });
    const { user } = await reachProposal(fake);
    await press(user, "Confirm registration");
    await heading("Projects are busy");
    const live = liveOf(sheet());
    await waitFor(() => expect(live.textContent).not.toBe(""));
    const words = live.textContent;
    const confirms = () => fake.steps().filter((step) => step === "confirm");
    const stop = recordPage();
    await press(user, "Try again");
    await waitFor(() => expect(confirms()).toHaveLength(2));
    await heading("Projects are busy");
    await settled();
    const again = stop().filter((record) => live.contains(record.target));
    // The same words are a new message: the paragraph changes in the page a second time.
    expect(again.length).toBeGreaterThan(0);
    expect(live.textContent).toBe(words);
    expect(liveOf(sheet())).toBe(live);
  });

  it("AS-B7: writes the opening progress after the dialog has left", async () => {
    const { user } = await reachProposal();
    await press(user, "Confirm registration");
    await heading("repository was added");
    const progress = document.getElementById("ws-progress");
    if (progress === null) throw new Error("The progress paragraph is missing.");
    const stop = recordPage();
    await press(user, "Open Project");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await settled();
    const records = stop();
    const removed = records.findIndex((record) => holdsDialog(record.removedNodes));
    const written = records.findIndex((record) => progress.contains(record.target));
    expect(removed).toBeGreaterThan(-1);
    expect(written).toBeGreaterThan(removed);
  });

  it("AS-B7: announces a cancel's note after the dialog has left", async () => {
    const { user } = await startAdding();
    await heading("Do you trust this repository?");
    const workspaceLive = document.querySelector<HTMLElement>(
      "main p[aria-live=polite]:not(#ws-progress)",
    );
    if (workspaceLive === null || sheet().contains(workspaceLive))
      throw new Error("The workspace's live paragraph is missing.");
    const stop = recordPage();
    await user.click(cancels()[1] as HTMLElement);
    await waitFor(() => expect(workspaceLive.textContent).toBe(cancelNote));
    const records = stop();
    const removed = records.findIndex((record) => holdsDialog(record.removedNodes));
    const spoken = records.findIndex((record) => workspaceLive.contains(record.target));
    expect(removed).toBeGreaterThan(-1);
    expect(spoken).toBeGreaterThan(removed);
  });
});

describe("Add existing repository: the harness stops being ready", () => {
  const diagnostic = { code: "HARNESS_PROCESS_EXITED", message: "Harness exited." } as const;
  const degraded: HarnessStatus = { state: "degraded", attempt: 2, diagnostic };
  const notReady: HarnessStatus[] = [
    degraded,
    { state: "starting", attempt: 2 },
    { state: "crashed", attempt: 3, canRetry: true, diagnostic },
    { state: "stopped" },
  ];

  /** An answer the test gives when it chooses, after the call was made. */
  function deferred() {
    const call = { answer: (_result: ProjectRegistrationResult): void => undefined };
    const answer = new Promise<ProjectRegistrationResult>((resolve) => {
      call.answer = resolve;
    });
    /** Gives the late answer and lets its handlers run. */
    const arrive = async (result: ProjectRegistrationResult) => {
      call.answer(result);
      await act(async () => settled());
    };
    return { answer, arrive };
  }

  /** A fake over a harness whose status the test changes, with `site`'s call held if given. */
  function drivenFake(site?: Site, ...first: ProjectRegistrationResult[]) {
    let listener: ((status: HarnessStatus) => void) | undefined;
    const late = deferred();
    const answers = site === undefined ? {} : { [site]: [...first, late.answer] };
    const fake = registrationApi(answers, undefined, {
      subscribeHarnessStatus: (next) => {
        listener = next;
        return () => undefined;
      },
    });
    const becomes = (status: HarnessStatus) => act(() => listener?.(status));
    return { fake, becomes, late };
  }

  /** Starts adding and presses forward until `site`'s call is made; it stays unanswered. */
  async function addWithHeld(site: Site) {
    const driven = drivenFake(site);
    const user = await reach(site, driven.fake);
    await waitFor(() => expect(driven.fake.steps().at(-1)).toBe(site));
    return { user, ...driven };
  }

  const noAnswerTitle = "Ragnarok couldn't confirm what happened";

  /** The no-answer outcome, whole, inside the dialog. */
  async function expectNoAnswer() {
    const title = await heading(noAnswerTitle);
    const outcome = within(outcomeOf(title));
    expect(sheet().contains(title)).toBe(true);
    expect(outcome.getByText("Unknown result")).toBeTruthy();
    expect(outcomeOf(title).getAttribute("data-tone")).toBe("broken");
    expect(outcome.getByText(/^Ragnarok got no answer for this step\./)).toBeTruthy();
    expect(outcome.getByText("Reference: NO_ANSWER")).toBeTruthy();
    expect(buttonNames(title)).toEqual(["Back to Projects"]);
    return title;
  }

  it.each(notReady)(
    "AS-B8: ends a running confirmation as no answer when the harness is $state",
    async (status) => {
      const { becomes, late } = await addWithHeld("confirm");
      await within(sheet()).findByText("Running — cannot be cancelled");
      await becomes(status);
      const title = await expectNoAnswer();
      await late.arrive({ status: "registered", projectId, name: "repository" });
      expect(title.isConnected).toBe(true);
      expect(title.textContent).toBe(noAnswerTitle);
      expect(screen.queryByRole("heading", { name: "repository was added" })).toBeNull();
    },
  );

  it.each([
    { name: "a running version check", site: "decide-git-version", late: "git-version" },
    { name: "the running queries", site: "prepare", late: "prepare" },
    { name: "an unanswered Trust and continue", site: "decide-trust", late: "trust" },
  ] as const)(
    "AS-B8: ends $name as no answer when the harness degrades",
    async ({ site, late }) => {
      const held = await addWithHeld(site);
      await waitFor(() => expect(held.fake.steps().at(-1)).toBe(site));
      const asked = held.fake.steps();
      await held.becomes(degraded);
      const title = await expectNoAnswer();
      const answers = {
        "git-version": {
          status: "git-version-observed",
          selectionId: "55555555-5555-4555-8555-555555555555",
          observationId: "66666666-6666-4666-8666-666666666666",
          version: "2.53.0.windows.1",
        },
        prepare: { status: "already-registered", projectId, name: "repository" },
        trust: { status: "trust-recorded" },
      } as const satisfies Record<string, ProjectRegistrationResult>;
      await held.late.arrive(answers[late]);
      expect(title.isConnected).toBe(true);
      expect(title.textContent).toBe(noAnswerTitle);
      expect(held.fake.steps()).toEqual(asked);
    },
  );

  it("AS-B8: leaves a cancelled run's unanswered call out of the next harness stop", async () => {
    const { fake, becomes } = drivenFake("prepare-git", gitMissing);
    const { user } = await startAdding(fake);
    await cancelGitRetry(user);
    expect(fake.steps()).toEqual(["decide-trust", "prepare-git", "prepare-git"]);
    await becomes(degraded);
    await settled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add existing repository" }),
    );
  });

  it("AS-B8: ends a step pressed while the harness is not ready as no answer, and makes no call", async () => {
    const { fake, becomes } = drivenFake();
    const { user } = await reachProposal(fake);
    await becomes(degraded);
    expect(screen.getByRole("dialog", { name: "Ready to add repository" })).toBeTruthy();
    const asked = fake.steps();
    await press(user, "Confirm registration");
    await expectNoAnswer();
    expect(fake.steps()).toEqual(asked);
  });

  const headWays: ReadonlyArray<Readonly<{ way: string; end(): Promise<void> }>> = [
    {
      way: "a rejected confirmation",
      end: async () => {
        const call = held<ProjectRegistrationResult>();
        await reach("confirm", registrationApi({ confirm: call.answer }));
        await within(sheet()).findByText("Running — cannot be cancelled");
        await call.reject();
      },
    },
    {
      way: "a step pressed while the harness is not ready",
      end: async () => {
        const { fake, becomes } = drivenFake();
        const { user } = await reachProposal(fake);
        await becomes(degraded);
        await press(user, "Confirm registration");
      },
    },
    {
      way: "a harness stop with the call in flight",
      end: async () => {
        const { becomes } = await addWithHeld("confirm");
        await becomes(degraded);
      },
    },
  ];
  it.each(headWays)(
    "AS-B8: keeps the folder in the head of a no-answer outcome ($way)",
    async ({ end }) => {
      await end();
      await expectNoAnswer();
      const head = sheet().querySelector("header");
      if (head === null) throw new Error("The sheet has no head.");
      expect(within(head).getByText("repository")).toBeTruthy();
      expect(within(head).getByText("C:\\work\\repository")).toBeTruthy();
    },
  );

  it("AS-B8: leaves a step with no call in flight as it is", async () => {
    const { fake, becomes } = drivenFake();
    await reachProposal(fake);
    await becomes(degraded);
    await settled();
    expect(screen.getByRole("dialog", { name: "Ready to add repository" })).toBeTruthy();
  });

  it("AS-B8: reads the list once when the harness is ready again", async () => {
    const { fake, becomes } = await addWithHeld("confirm");
    await within(sheet()).findByText("Running — cannot be cancelled");
    expect(fake.listProjects).toHaveBeenCalledTimes(1);
    await becomes(degraded);
    await becomes({ ...readyStatus, attempt: 2 });
    await waitFor(() => expect(fake.listProjects).toHaveBeenCalledTimes(2));
    await settled();
    expect(fake.listProjects).toHaveBeenCalledTimes(2);
  });

  it("TG-B4: ends the second add when the harness stops after the first one's late answer", async () => {
    const first = unanswered<ProjectRegistrationResult>();
    const second = unanswered<ProjectRegistrationResult>();
    let listener: ((status: HarnessStatus) => void) | undefined;
    const answers = {
      "decide-trust": [{ status: "trust-recorded" } as const, second.answer],
      "prepare-git": [gitMissing, first.answer],
    };
    const fake = registrationApi(answers, undefined, {
      subscribeHarnessStatus: (next) => {
        listener = next;
        return () => undefined;
      },
    });
    const { user } = await startAdding(fake);
    await cancelGitRetry(user);
    await press(user, "Add existing repository");
    await heading("Do you trust this repository?");
    await press(user, "Trust and continue");
    expect(fake.steps()).toEqual(["decide-trust", "prepare-git", "prepare-git", "decide-trust"]);
    await first.give(gitMissing);
    act(() => listener?.(degraded));
    await expectNoAnswer();
  });
});

/** A call that stays unanswered until the test gives its answer or rejects it. */
function unanswered<Answer>() {
  const call = {
    resolve: (_answer: Answer): void => undefined,
    reject: (_reason: Error): void => undefined,
  };
  const answer = new Promise<Answer>((resolve, reject) => {
    call.resolve = resolve;
    call.reject = reject;
  });
  /** Settles the call and lets its handlers run. */
  const settle = (how: () => void) =>
    act(async () => {
      how();
      await settled();
    });
  return {
    answer,
    give: (value: Answer) => settle(() => call.resolve(value)),
    fail: () => settle(() => call.reject(new Error("The preload call rejected."))),
  };
}

describe("Add existing repository: what a later step keeps from an earlier one", () => {
  it.each([
    ["GIT_CONFIRMATION_REQUIRED", "Confirm Git again"],
    ["GIT_UNAVAILABLE", "Git can't be started"],
  ] as const)(
    "TG-B1: asks for Git approval again in the next add after %s",
    async (code, title) => {
      const fake = registrationApi({ confirm: { status: "unavailable", code } });
      const { user } = await reachProposal(fake);
      await press(user, "Confirm registration");
      await heading(title);
      const asked = fake.steps().length;
      await press(user, "Cancel");
      await press(user, "Add existing repository");
      await heading("Do you trust this repository?");
      expect(
        screen.getByText("Trusting runs nothing by itself. Next, you'll approve the Git program."),
      ).toBeTruthy();
      await press(user, "Trust and continue");
      await heading("Check the Git program");
      expect(fake.steps().slice(asked)).toEqual(["decide-trust", "prepare-git"]);
    },
  );

  it("TG-B2: sends each approval as accepted", async () => {
    const { user, fake } = await reachProposal();
    await press(user, "Confirm registration");
    await heading("repository was added");
    const decisions = fake.calls.flatMap((call) =>
      "decision" in call ? [[call.step, call.decision]] : [],
    );
    expect(decisions).toEqual([
      ["decide-trust", "accepted"],
      ["decide-git-version", "accepted"],
      ["decide-identity-queries", "accepted"],
    ]);
  });

  const denied: ProjectRegistrationResult = {
    status: "unavailable",
    code: "REPOSITORY_INACCESSIBLE",
  };
  const folderRetries: ReadonlyArray<
    Readonly<{
      approved: string;
      site: "prepare" | "prepare-git";
      next: ProjectRegistrationResult;
      title: string;
    }>
  > = [
    {
      approved: "an approved Git",
      site: "prepare",
      next: {
        status: "proposal-prepared",
        proposalId: "77777777-7777-4777-8777-777777777777",
        proposalFingerprint: "a".repeat(64),
        name: "repository",
        repositoryDirectory: "C:\\work\\repository",
        worktree: "C:/work/repository",
        gitVersion: "2.53.0.windows.1",
      },
      title: "Ready to add repository",
    },
    {
      approved: "no approved Git",
      site: "prepare-git",
      next: {
        status: "git-prepared",
        selectionId: "55555555-5555-4555-8555-555555555555",
        executablePath: gitPath,
      },
      title: "Check the Git program",
    },
  ];
  it.each(folderRetries)(
    "TG-B3: tries a denied folder again from $approved",
    async ({ site, next, title }) => {
      const fake = registrationApi({ [site]: [denied, next] });
      const user = await reach(site, fake);
      await heading("Ragnarok can't open this folder");
      const asked = fake.steps().length;
      await press(user, "Try again");
      await heading(title);
      expect(fake.steps().slice(asked)).toEqual([site]);
    },
  );
});

describe("Add existing repository: the workspace behind the sheet", () => {
  type OlderRead = ReturnType<typeof unanswered<ProjectListResult>>;
  it.each([
    {
      settles: "answers with an empty list",
      settle: (read: OlderRead) => read.give({ status: "listed", projects: [], hiddenCount: 0 }),
    },
    { settles: "is rejected", settle: (read: OlderRead) => read.fail() },
  ])("TG-B5: keeps the newer list when an older read $settles", async ({ settle }) => {
    const fake = registrationApi();
    exposeApi(fake.api);
    render(<App />);
    const user = userEvent.setup();
    await screen.findByText(/No saved Projects yet/);
    const older = unanswered<ProjectListResult>();
    fake.listProjects.mockReturnValueOnce(older.answer);
    await press(user, "Refresh");
    await press(user, "Add existing repository");
    await reachPreparation(user);
    await heading("Ready to add repository");
    await press(user, "Confirm registration");
    const added = { name: "Open Project repository, new" };
    await screen.findByRole("button", added);
    await settle(older);
    expect(screen.getByRole("button", added)).toBeTruthy();
    expect(screen.queryByText("Projects could not be read")).toBeNull();
  });

  it("TG-B6: opens one Project at a time", async () => {
    const alphaId = "88888888-8888-4888-8888-888888888888";
    const listedAlpha = decodeStrict(ProjectListResultSchema, {
      status: "listed",
      projects: [
        {
          registration: "registered",
          projectId: alphaId,
          name: "alpha",
          repositoryBindingId: alphaId,
          workspaceId: alphaId,
          access: "not-assessed",
          repositoryLocation: { status: "present" },
          storage: { status: "healthy", storageId: alphaId, generationId: alphaId },
        },
      ],
      hiddenCount: 0,
    });
    const choice = unanswered<RepositoryChoiceResult>();
    const opening = unanswered<CanonicalProjectActivationResult>();
    const activateProject = vi.fn((_request: object) => opening.answer);
    const { user } = await startAdding(
      registrationApi({}, choice.answer, {
        listProjects: async () => listedAlpha,
        activateProject,
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Open Project alpha" }));
    await choice.give({
      status: "repository-selected",
      repositorySelectionId: "44444444-4444-4444-8444-444444444444",
      directory: "C:\\work\\repository",
    });
    await reachPreparation(user);
    await heading("Ready to add repository");
    await press(user, "Confirm registration");
    await heading("repository was added");
    await press(user, "Open Project");
    await opening.give(
      decodeStrict(CanonicalProjectActivationResultSchema, {
        status: "active",
        request: { projectId: alphaId },
        access: "read-write",
        activationId: projectId,
        writerGeneration: 1,
      }),
    );
    expect(await heading("Project alpha")).toBeTruthy();
    expect(activateProject.mock.calls).toEqual([[{ projectId: alphaId }]]);
  });
});
