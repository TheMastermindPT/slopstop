import { execFileSync } from "node:child_process";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { ProjectRegistrationResult } from "@slopstop/protocol";
import { desktopIpcChannels } from "../../src/shared/desktop-api.js";
import { setZoom, sizeContent } from "./accessibility.js";
import { expectNoHarnessRequestFailure, launchBuiltDesktop } from "./electron-launch.js";
import { temporaryRoot } from "./temporary-root.js";

const installedGit = path.join(
  process.env["ProgramFiles"] ?? "C:/Program Files",
  "Git/cmd/git.exe",
);

async function launchWithFreshUserData() {
  const proof = await temporaryRoot("pc-s1-registration-");
  const userData = path.join(proof, "user-data");
  const repository = path.join(proof, "repository");
  execFileSync(installedGit, ["init", "--quiet", repository]);
  const application = await launchBuiltDesktop(proof, userData, ["--force-device-scale-factor=1"]);
  return { application, repository, userData };
}

/** Replaces the main process's native folder dialog for this launch only. */
function answerFolderDialog(application: ElectronApplication, directory: string | undefined) {
  return application.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () =>
      chosen === undefined
        ? { canceled: true, filePaths: [] }
        : { canceled: false, filePaths: [chosen] };
  }, directory);
}

/** The banner landmark: a `header` outside every sectioning element and `main`. */
const bannerSelector = "header:not(:is(article, aside, main, nav, section) header)";

/** Where focus is: inside the open sheet, on the page's body, or on something behind the sheet. */
const focusPlace = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (document.querySelector("dialog[open]")?.contains(active) === true) return "dialog";
    return active === document.body ? "body" : "behind";
  });

/** Whether the open sheet's box is inside the window, and starts below the title bar. */
const sheetFit = (page: Page) =>
  page.evaluate((banner) => {
    const sheet = document.querySelector("dialog[open]")?.getBoundingClientRect();
    const bar = document.querySelector(banner)?.getBoundingClientRect();
    if (sheet === undefined || bar === undefined) return { inside: false, belowBar: false };
    const inside =
      sheet.left >= 0 &&
      sheet.top >= 0 &&
      sheet.right <= window.innerWidth &&
      sheet.bottom <= window.innerHeight &&
      sheet.width > 0 &&
      sheet.height > 0;
    return { inside, belowBar: sheet.top >= bar.bottom };
  }, bannerSelector);

/**
 * At 640x480 and 200% zoom, turns the mouse wheel over the open sheet until the foot's button
 * `name` is whole inside the sheet's box, and answers the button's centre. The wheel, never a
 * locator's own scrolling: that one also moves a box the user cannot scroll.
 */
async function wheelToFootButton(page: Page, name: string) {
  const sheet = page.locator("dialog[open]");
  const button = sheet.locator("footer").getByRole("button", { name, exact: true });
  const boxes = async () => {
    const [outer, inner] = [await sheet.boundingBox(), await button.boundingBox()];
    if (outer === null || inner === null) throw new Error(`The sheet or its ${name} has no box.`);
    return { outer, inner };
  };
  const { outer } = await boxes();
  await page.mouse.move(outer.x + outer.width / 2, outer.y + outer.height / 2);
  await expect(async () => {
    await page.mouse.wheel(0, 400);
    const now = await boxes();
    expect(now.inner.y, `${name} starts inside the sheet`).toBeGreaterThanOrEqual(now.outer.y);
    expect(now.inner.y + now.inner.height, `${name} ends inside the sheet`).toBeLessThanOrEqual(
      now.outer.y + now.outer.height,
    );
  }).toPass({ timeout: 5_000 });
  const { inner } = await boxes();
  return [inner.x + inner.width / 2, inner.y + inner.height / 2] as const;
}

/** FX-B5 on the screen the sheet shows now: each foot button is in reach at 640x480 and 200%. */
const footInReachWhenLow = (
  application: ElectronApplication,
  page: Page,
  names: readonly string[],
) =>
  test.step(`FX-B5: ${names.join(" and ")} in reach at 640x480 and 200%`, async () => {
    await sizeContent(application, page, 640, 480);
    await setZoom(application, page, { factor: 2, width: 640, height: 480 });
    for (const name of names) await wheelToFootButton(page, name);
    await setZoom(application, page, { factor: 1, width: 640, height: 480 });
    await sizeContent(application, page, 1280, 800);
  });

/**
 * From now on the main process answers each registration step itself: the steps in `answers` at
 * once, any other when {@link answerHeldStep} is called. A real step is too short to measure.
 */
const holdSteps = (
  application: ElectronApplication,
  answers: Readonly<Record<string, ProjectRegistrationResult>>,
) =>
  application.evaluate(
    ({ ipcMain }, { channel, given }) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(
        channel,
        (_event, request: Readonly<{ step: string }>) =>
          given[request.step] ??
          new Promise((resolve) => Reflect.set(globalThis, "answerHeldStep", resolve)),
      );
    },
    { channel: desktopIpcChannels.registerProject, given: answers },
  );

/** Answers the step that {@link holdSteps} keeps waiting. */
const answerHeldStep = (application: ElectronApplication, answer: ProjectRegistrationResult) =>
  application.evaluate((_electron, given) => {
    Reflect.get(globalThis, "answerHeldStep")(given);
  }, answer);

/**
 * Whether the open sheet's running line `words` is whole inside the sheet's box and under nothing,
 * once the step's heading took focus and the user scrolled nothing.
 */
async function runningLineSeen(page: Page, words: string) {
  const line = page.locator("dialog[open]").getByText(words, { exact: true });
  await expect(line).toBeAttached();
  await expect(page.locator("dialog[open] h2")).toBeFocused();
  return line.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const sheet = element.closest("dialog")?.getBoundingClientRect();
    if (sheet === undefined) return { inside: false, uncovered: false };
    const top = document.elementFromPoint(box.left + 8, box.top + box.height / 2);
    return {
      inside: box.top >= sheet.top && box.bottom <= sheet.bottom,
      uncovered: top === element,
    };
  });
}

/**
 * Runs every registration step from the renderer through the preload API; serialised into
 * the page, so it uses only page globals.
 */
async function registerThroughPreload() {
  const api = window.slopstop;
  const selected = await api.chooseRepository();
  if (selected.status !== "repository-selected") return selected;
  const trustId = crypto.randomUUID();
  await api.registerProject({
    step: "decide-trust",
    repositorySelectionId: selected.repositorySelectionId,
    trustId,
    decision: "accepted",
  });
  const git = await api.registerProject({ step: "prepare-git" });
  if (git.status !== "git-prepared") return git;
  const version = await api.registerProject({
    step: "decide-git-version",
    selectionId: git.selectionId,
    executableConsentId: crypto.randomUUID(),
    decision: "accepted",
  });
  if (version.status !== "git-version-observed") return version;
  const consent = {
    selectionId: git.selectionId,
    observationId: version.observationId,
    identityQueryConsentId: crypto.randomUUID(),
  };
  await api.registerProject({
    step: "decide-identity-queries",
    ...consent,
    decision: "accepted",
  });
  const preparation = {
    preparationRequestId: crypto.randomUUID(),
    ...consent,
    repositorySelectionId: selected.repositorySelectionId,
    trustId,
  };
  const proposal = await api.registerProject({ step: "prepare", ...preparation });
  if (proposal.status !== "proposal-prepared") return proposal;
  return {
    selected,
    result: await api.registerProject({
      step: "confirm",
      requestId: crypto.randomUUID(),
      ...preparation,
      proposalId: proposal.proposalId,
      proposalFingerprint: proposal.proposalFingerprint,
    }),
    list: await api.listProjects(),
  };
}

test("registers a repository chosen in the main-process dialog through the preload API", async () => {
  test.setTimeout(120_000);
  const { application, repository, userData } = await launchWithFreshUserData();
  try {
    const page = await application.firstWindow();
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.slopstop.getRegistrationCapability())).toEqual({
      status: "available",
    });

    await answerFolderDialog(application, undefined);
    expect(await page.evaluate(() => window.slopstop.chooseRepository())).toEqual({
      status: "cancelled",
    });

    await answerFolderDialog(application, repository);
    const registered = await page.evaluate(registerThroughPreload);
    expect(registered).toMatchObject({
      selected: { status: "repository-selected", directory: repository },
      result: { status: "registered", name: "repository" },
      list: { status: "listed", projects: [{ registration: "registered", name: "repository" }] },
    });
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

test("refuses a renderer-supplied directory without reaching the harness", async () => {
  test.setTimeout(60_000);
  const { application, repository, userData } = await launchWithFreshUserData();
  try {
    const page = await application.firstWindow();
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    const attempt = await page.evaluate(async (directory) => {
      try {
        await Reflect.apply(window.slopstop.registerProject, window.slopstop, [
          { step: "select-repository", directory },
        ]);
        return "accepted";
      } catch {
        return "refused";
      }
    }, repository);
    expect(attempt).toBe("refused");
    expect(await page.evaluate(() => window.slopstop.listProjects())).toEqual({
      status: "listed",
      projects: [],
      hiddenCount: 0,
    });
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

test("adds a repository through the add flow in the real window and opens it", async () => {
  test.setTimeout(180_000);
  const { application, repository, userData } = await launchWithFreshUserData();
  try {
    const page = await application.firstWindow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const add = page.getByRole("button", { name: "Add existing repository", exact: true });
    await expect(add).toBeVisible();
    const sheet = page.locator("dialog");
    const heading = (name: string) => page.getByRole("heading", { level: 2, name, exact: true });

    await test.step("AS-B1: a sheet that opens on an outcome focuses its heading", async () => {
      await application.evaluate(({ dialog }) => {
        dialog.showOpenDialog = async () => {
          throw new Error("The folder dialog failed.");
        };
      });
      await add.click();
      const outcome = page.locator('dialog[open][data-kind="outcome"]');
      await expect(outcome.getByRole("heading", { level: 2 })).toBeFocused();
      await outcome.getByRole("button", { name: "Back to Projects" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(add).toBeFocused();
    });

    await answerFolderDialog(application, repository);
    await add.click();
    await expect(heading("Do you trust this repository?")).toBeFocused();
    await expect(page.getByText(repository, { exact: true })).toBeVisible();

    await test.step("AS-B9: the sheet is modal and the page behind cannot be reached", async () => {
      expect(await sheet.evaluate((element) => element.matches(":modal"))).toBe(true);
      const controls = await sheet.locator("button, summary, a[href], input, textarea").count();
      const places: string[] = [];
      for (let press = 0; press < controls + 2; press += 1) {
        await page.keyboard.press("Tab");
        places.push(await focusPlace(page));
      }
      expect(places.filter((place) => place === "behind")).toEqual([]);
      expect(places.at(-1)).toBe("dialog");
      await page.keyboard.press("F6");
      expect(await focusPlace(page)).toBe("dialog");
      // The mouse by coordinates: a locator click would wait for the covered button.
      const attention = page
        .getByRole("navigation", { name: "Activity" })
        .getByRole("button", { name: "Attention" });
      const box = await attention.boundingBox();
      if (box === null) throw new Error("The rail's Attention button has no box.");
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(attention).toHaveAttribute("aria-pressed", "false");
      await expect(sheet).toBeVisible();
    });

    await test.step("AS-B10: the sheet's box is inside the window, below the title bar", async () => {
      await sizeContent(application, page, 1280, 800);
      expect(await sheetFit(page), "zoom 100%").toEqual({ inside: true, belowBar: true });
      await setZoom(application, page, { factor: 2, width: 1280, height: 800 });
      expect(await sheetFit(page), "zoom 200%").toEqual({ inside: true, belowBar: true });
      // The foot is not clipped at 200%: its Cancel takes a mouse click at its own centre.
      const cancel = await sheet
        .locator("footer")
        .getByRole("button", { name: "Cancel", exact: true })
        .boundingBox();
      if (cancel === null) throw new Error("The foot's Cancel has no box.");
      await page.mouse.click(cancel.x + cancel.width / 2, cancel.y + cancel.height / 2);
      await expect(sheet).toHaveCount(0);
      await expect(add).toBeFocused();
      await setZoom(application, page, { factor: 1, width: 1280, height: 800 });
      await add.click();
      await expect(heading("Do you trust this repository?")).toBeFocused();
    });

    await test.step("FX-B5 (AS-B10): every button is in reach at 640x480 and 200%", async () => {
      await sizeContent(application, page, 640, 480);
      await setZoom(application, page, { factor: 2, width: 640, height: 480 });
      expect(await sheetFit(page)).toEqual({ inside: true, belowBar: true });
      await wheelToFootButton(page, "Trust and continue");
      await page.mouse.click(...(await wheelToFootButton(page, "Cancel")));
      await expect(sheet).toHaveCount(0);
      await expect(add).toBeFocused();
      await setZoom(application, page, { factor: 1, width: 640, height: 480 });
      await sizeContent(application, page, 1280, 800);
      await add.click();
      await expect(heading("Do you trust this repository?")).toBeFocused();
    });

    await test.step("AS-B5: Esc on the trust step closes the sheet onto Add", async () => {
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
      await expect(add).toBeFocused();
    });

    await add.click();
    await expect(heading("Do you trust this repository?")).toBeFocused();
    await page.getByRole("button", { name: "Trust and continue" }).click();
    await expect(heading("Check the Git program")).toBeFocused();
    await footInReachWhenLow(application, page, ["Cancel", "Run version check"]);
    await page.getByRole("button", { name: "Run version check" }).click();
    await expect(heading("Allow Git to identify repository?")).toBeFocused();
    await footInReachWhenLow(application, page, ["Cancel", "Allow 6 queries"]);
    await page.getByRole("button", { name: "Allow 6 queries" }).click();
    await expect(heading("Ready to add repository")).toBeFocused();
    await footInReachWhenLow(application, page, ["Cancel", "Confirm registration"]);
    await page.getByRole("button", { name: "Confirm registration" }).click();
    await expect(heading("repository was added")).toBeFocused();
    await footInReachWhenLow(application, page, ["Add another repository", "Open Project"]);
    await expect(page.getByRole("button", { name: "Open Project repository, new" })).toBeVisible();

    await test.step("AS-B9: Esc twice leaves an outcome open", async () => {
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(sheet).toBeVisible();
      await expect(heading("repository was added")).toBeVisible();
    });

    await test.step("AS-B5: Add another repository, the folder choice cancelled, closes onto Add", async () => {
      await answerFolderDialog(application, undefined);
      await page.getByRole("button", { name: "Add another repository" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(add).toBeFocused();
    });

    await test.step("AS-B5: Open Project closes the sheet onto the Message box", async () => {
      const second = path.join(path.dirname(repository), "second");
      execFileSync(installedGit, ["init", "--quiet", second]);
      await answerFolderDialog(application, second);
      await add.click();
      // This window already approved Git, so trust leads straight to the proposal.
      await page.getByRole("button", { name: "Trust and continue" }).click();
      await expect(heading("Ready to add second")).toBeFocused();
      await page.getByRole("button", { name: "Confirm registration" }).click();
      await expect(heading("second was added")).toBeFocused();
      await page.getByRole("button", { name: "Open Project", exact: true }).click();
      await expect(sheet).toHaveCount(0);
      await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
      await expect(heading("Project second")).toBeVisible();
      await expect(page.getByText("Read-write", { exact: true })).toBeVisible();
    });

    await answerFolderDialog(application, repository);
    await add.click();
    await page.getByRole("button", { name: "Trust and continue" }).click();
    await expect(heading("repository is already registered")).toBeFocused();
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

test("FY-B5: shows that an add step runs at 640x480 and 200%", async () => {
  test.setTimeout(90_000);
  const { application, repository, userData } = await launchWithFreshUserData();
  try {
    const page = await application.firstWindow();
    const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const add = page.getByRole("button", { name: "Add existing repository", exact: true });
    await expect(add).toBeVisible();
    await answerFolderDialog(application, repository);
    await add.click();
    await press("Trust and continue");
    await expect(page.getByRole("heading", { name: "Check the Git program" })).toBeFocused();
    await holdSteps(application, {
      "decide-identity-queries": { status: "identity-queries-recorded" },
      prepare: {
        status: "proposal-prepared",
        proposalId: "77777777-7777-4777-8777-777777777777",
        proposalFingerprint: "a".repeat(64),
        name: "repository",
        repositoryDirectory: repository,
        worktree: repository,
        gitVersion: "2.53.0.windows.1",
      },
    });
    await sizeContent(application, page, 640, 480);
    await setZoom(application, page, { factor: 2, width: 640, height: 480 });

    await press("Run version check");
    const versionCheck = await runningLineSeen(page, "Checking the Git version…");
    await answerHeldStep(application, {
      status: "git-version-observed",
      selectionId: "55555555-5555-4555-8555-555555555555",
      observationId: "66666666-6666-4666-8666-666666666666",
      version: "2.53.0.windows.1",
    });
    await press("Allow 6 queries");
    await press("Confirm registration");
    const confirmation = await runningLineSeen(page, "Checking again and creating the Project…");
    const seen = { inside: true, uncovered: true };
    expect({ versionCheck, confirmation }).toEqual({ versionCheck: seen, confirmation: seen });
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

test("removes the open Project in the real window, brings it back by re-adding and opens it", async () => {
  test.setTimeout(120_000);
  const { application, repository, userData } = await launchWithFreshUserData();
  try {
    const page = await application.firstWindow();
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    await answerFolderDialog(application, repository);
    expect(await page.evaluate(registerThroughPreload)).toMatchObject({
      result: { status: "registered" },
    });
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const heading = (name: string) => page.getByRole("heading", { level: 2, name, exact: true });

    const remove = page.getByRole("button", { name: "Remove repository from list" });
    const removal = page.locator("dialog[open]");
    const message = page.getByRole("textbox", { name: "Message" });
    await page.getByRole("button", { name: /^Open Project repository/ }).click();
    await message.fill("Draft");
    await remove.click();

    await test.step("B12 and B23: the question says that it is closed, and what happens to the message", async () => {
      await expect(removal.getByRole("listitem")).toHaveCount(6);
      await expect(removal.getByRole("listitem").first()).toHaveText(
        "It's open now, so Ragnarok closes it first.",
      );
      await expect(removal.getByRole("listitem").last()).toHaveText(
        "Your unsaved message is kept only until Ragnarok closes.",
      );
    });

    await test.step("RS-B1: the removal is one modal dialog with focus on its question", async () => {
      await expect(removal).toHaveCount(1);
      expect(await removal.evaluate((element) => element.matches(":modal"))).toBe(true);
      await expect(heading("Remove repository from the list?")).toBeFocused();
    });

    await test.step("RS-B2: Esc closes the removal and focus returns to the row's Remove button", async () => {
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog")).toHaveCount(0);
      await expect(remove).toBeFocused();
    });

    await remove.click();
    await test.step("FX-B5: every button of the removal is in reach at 640x480 and 200%", async () => {
      await sizeContent(application, page, 640, 480);
      await setZoom(application, page, { factor: 2, width: 640, height: 480 });
      expect(await sheetFit(page)).toEqual({ inside: true, belowBar: true });
      await wheelToFootButton(page, "Close and remove");
      await page.mouse.click(...(await wheelToFootButton(page, "Cancel")));
      await expect(page.locator("dialog")).toHaveCount(0);
      await expect(remove).toBeFocused();
      await setZoom(application, page, { factor: 1, width: 640, height: 480 });
      await sizeContent(application, page, 1280, 800);
    });

    await remove.click();
    await expect(heading("Remove repository from the list?")).toBeFocused();
    await removal.getByRole("button", { name: "Close and remove", exact: true }).click();
    // RS-B2: a removal that empties the list leaves no dialog; Add takes focus (asserted below).
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(
      page.locator("p[role=status]", {
        hasText:
          "repository was closed and removed from the list. Its data is still saved; adding its folder again brings it back.",
      }),
    ).toBeVisible();
    await expect(heading("Choose a Project")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Open Project repository/ })).toHaveCount(0);
    await expect(
      page.getByText(
        "No Projects in your list. Removed Projects come back when you add their folder again.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Add existing repository" })).toBeFocused();

    await answerFolderDialog(application, repository);
    await page.getByRole("button", { name: "Add existing repository" }).click();
    await page.getByRole("button", { name: "Trust and continue" }).click();
    // The earlier registration used the preload API, so this window approves Git first.
    await page.getByRole("button", { name: "Run version check" }).click();
    await page.getByRole("button", { name: "Allow 6 queries" }).click();
    await expect(heading("repository is back in your list")).toBeFocused();
    await expect(page.getByRole("button", { name: /^Open Project repository/ })).toBeVisible();
    await page.getByRole("button", { name: "Open repository", exact: true }).click();
    await expect(heading("Project repository")).toBeVisible();
    await expect(page.getByText("Read-write", { exact: true })).toBeVisible();
    await expect(message).toHaveValue("Draft");
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});
