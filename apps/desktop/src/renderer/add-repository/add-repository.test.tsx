import {
  CanonicalProjectActivationResultSchema,
  decodeStrict,
  type ProjectListResult,
  type ProjectRegistrationResult,
  type RendererRegistrationRequest,
  type RepositoryChoiceResult,
} from "@slopstop/protocol";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { App } from "../app.js";
import { exposeApi } from "../test-api.js";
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

/** The outcome an outcome heading belongs to: its buttons and lines, not the sidebar's. */
function outcomeOf(title: HTMLElement): HTMLElement {
  const outcome = title.closest("div")?.parentElement;
  if (outcome == null) throw new Error("The heading is not inside an outcome.");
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
const leave = ["Choose another folder", "Back to Projects"];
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
      buttons: ["Open repository", "Back to Projects"],
      tone: "success",
      reads: 2,
    },
  ],
  [
    { status: "already-registered", projectId, name: "repository" },
    {
      word: "Already registered",
      title: "repository is already registered",
      buttons: ["Open repository", "Back to Projects"],
      tone: "neutral",
    },
  ],
  [
    { status: "belongs-to-project", projectId, name: "chess" },
    {
      word: "Not added",
      title: "This worktree is part of a Project you already have",
      buttons: ["Show chess", "Back to Projects"],
      nothing: "Nothing was created or changed.",
      tone: "neutral",
    },
  ],
  [
    { status: "pending-recovery", code: "REGISTRATION_INCOMPLETE" },
    {
      word: "Needs recovery",
      title: "Adding repository was interrupted",
      reference: "REGISTRATION_INCOMPLETE",
      buttons: ["Show it in the list", "Back to Projects"],
      tone: "warn",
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
      buttons: ["Try again", "Choose another folder"],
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
    expect(screen.getByText("C:\\work\\repository")).toBeTruthy();
    expect(
      screen.getByText("This version doesn't protect against a hostile Git configuration"),
    ).toBeTruthy();
    expect(screen.getByText("Step 2 of 5", { exact: false })).toBeTruthy();

    await press(user, "Trust and continue");
    expect(document.activeElement).toBe(await heading("Check the Git program"));
    expect(screen.getByText(gitPath)).toBeTruthy();
    expect(screen.queryByText(/Choose a different Git program/)).toBeNull();

    await press(user, "Run version check");
    expect(document.activeElement).toBe(await heading("Allow Git to identify repository?"));
    expect(
      screen.getAllByRole("listitem").filter((item) => item.textContent?.includes("git rev-parse")),
    ).toHaveLength(6);

    await press(user, "Allow 6 queries");
    expect(document.activeElement).toBe(await heading("Ready to add repository"));
    const facts = screen.getByText("Project name").closest("dl");
    if (facts === null) throw new Error("Proposal facts missing");
    expect(within(facts).getByText("C:\\work\\repository")).toBeTruthy();
    expect(within(facts).getByText("2.53.0.windows.1")).toBeTruthy();

    await press(user, "Confirm registration");
    const added = await heading("repository was added");
    expect(document.activeElement).toBe(added);
    expect(toneOf(added)).toBe("success");
    expect(screen.getByText("Added")).toBeTruthy();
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
    expect(buttonNames(title)).toEqual(["Choose another folder", "Back to Projects"]);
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
const announced = (text: string) => screen.findByText(text, { selector: "p[aria-live=polite]" });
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

  it("SP-B3: guard: announces only the cancellation for a rejected decide-trust the user cancelled", async () => {
    const call = held<ProjectRegistrationResult>();
    const fake = registrationApi({ "decide-trust": call.answer });
    const user = await reach("decide-trust", fake);
    await user.keyboard("{Escape}");
    await call.reject();
    expect(await announced("Cancelled. Nothing was run.")).toBeTruthy();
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
  await screen.findByText("Updating Project…");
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
