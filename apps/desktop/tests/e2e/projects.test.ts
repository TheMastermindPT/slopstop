import { rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { computedValue } from "./computed-style.js";
import { expectNoHarnessRequestFailure, launchBuiltDesktop } from "./electron-launch.js";
import { seedTwoProjects } from "./harness-seed.js";
import { temporaryRoot } from "./temporary-root.js";

test("lists and switches real saved Projects through the sandboxed Electron preload", async () => {
  test.setTimeout(150_000);
  const proof = await temporaryRoot("pc-ui-proof-");
  const userData = path.join(proof, "user-data");
  const [first] = await seedTwoProjects(userData);
  const application = await launchBuiltDesktop(proof, userData);
  try {
    expect(await application.evaluate(({ app }) => app.getPath("userData"))).toBe(userData);
    const page = await application.firstWindow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Open Project repository-a", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Project repository-a", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Read-write", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Open Project repository-b", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Project repository-b", exact: true }),
    ).toBeVisible();
    // A is released after switching to B. Remove only its disposable runtime database.
    const runtimeDatabase = path.join(
      userData,
      "storage",
      "projects",
      first.projectId,
      first.generationId,
      "runtime.db",
    );
    await rename(runtimeDatabase, path.join(proof, "held-runtime.db"));
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const safeProject = page.getByRole("button", {
      name: "Open Project repository-a",
      exact: true,
    });
    await expect(safeProject).toContainText("Some saved data is missing");
    await expect(safeProject).toHaveAccessibleDescription(
      "Some saved data is missing. This version can't restore it. Open it to see the details.",
    );
    // A broken row: its words in blood and its diamond hollow, so a lost style never looks calm.
    const parts = safeProject.locator(":scope > span");
    const blood = await computedValue(page, "backgroundColor", "var(--blood)");
    await expect(parts.last()).toHaveCSS("color", blood);
    await expect(parts.first()).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await safeProject.click();
    const workspace = page.getByRole("region", { name: "Project workspace" });
    await expect(
      workspace.getByRole("heading", { level: 3, name: "Some saved data is missing" }),
    ).toBeVisible();
    await expect(workspace.getByText("Reference: DATABASE_MISSING", { exact: true })).toBeVisible();
    await expect(workspace).not.toContainText("Read-write");
    await expect(workspace).not.toContainText("are connected");
    expect(
      await page.evaluate(() => ({
        node: typeof globalThis.process,
        require: typeof globalThis.require,
      })),
    ).toEqual({ node: "undefined", require: "undefined" });
    await page.screenshot({ path: path.join(proof, "projects-wide.png"), fullPage: false });
    await writeFile(
      path.join(proof, "projects-accessibility.txt"),
      await page.locator("main").ariaSnapshot(),
    );
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(640, 480),
    );
    // A narrow window with a Project in view has no sidebar until the rail opens it.
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toHaveCount(0);
    await page
      .getByRole("navigation", { name: "Activity" })
      .getByRole("button", { name: "Projects", exact: true })
      .click();
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({ path: path.join(proof, "projects-narrow.png"), fullPage: false });
    expect(errors).toEqual([]);
    console.log(`Project entry Electron proof: ${proof}`);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});
