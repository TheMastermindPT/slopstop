import path from "node:path";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { conversation, readyToSend, regionSelector } from "./conversation-window.js";
import { harnessPids } from "./crashed-harness.js";
import {
  builtDesktopCommand,
  expectNoHarnessRequestFailure,
  launchBuiltDesktop,
} from "./electron-launch.js";
import { installFakeClaude } from "./fake-claude.js";
import { seedTwoProjects } from "./harness-seed.js";
import { claudeProgramsIn } from "./sealed-environment.js";
import { temporaryRoot } from "./temporary-root.js";

/** The whole text of what stands under the messages, with the spaces of its layout left out. */
const replies = (page: Page) => page.locator(`${regionSelector} ol > li:not(:has(time))`);
const lastReply = (page: Page) => replies(page).last();

async function openProject(page: Page, name: "repository-a" | "repository-b") {
  await page.getByRole("button", { name: `Open Project ${name}`, exact: true }).click();
  await expect(page.getByRole("heading", { name: `Project ${name}`, exact: true })).toBeVisible();
}

async function send(page: Page, text: string) {
  const { composer, save } = conversation(page);
  await composer.fill(text);
  await readyToSend(page);
  await save.click();
}

/** Runs `use` in the window of a launched app, which is closed after it, with no page error. */
async function inWindow(
  application: ElectronApplication,
  use: (page: Page, application: ElectronApplication) => Promise<void>,
) {
  try {
    const page = await application.firstWindow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await use(page, application);
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
}

test.describe.configure({ mode: "serial" });

let proof = "";
let userData = "";
test.beforeAll(async () => {
  test.setTimeout(150_000);
  proof = await temporaryRoot("p2-s2-reply-");
  userData = path.join(proof, "user-data");
  await seedTwoProjects(userData);
});

// These two come first, and nothing after them runs when one fails: they prove that an app that a
// journey starts cannot reach the Claude of the person who runs it.
for (const [earlier, launch] of ["by the shared launcher", "by a path"].entries())
  test(`D22: an app started ${launch} finds no Claude`, async () => {
    test.setTimeout(60_000);
    expect(claudeProgramsIn(process.env)).toEqual([]);
    const application =
      launch === "by a path"
        ? await electron.launch({
            ...(await builtDesktopCommand(proof, userData)),
            env: { ...(process.env as Record<string, string>), SLOPSTOP_E2E: "1" },
          })
        : await launchBuiltDesktop(proof, userData);
    await inWindow(application, async (page) => {
      // Before anything is sent: the environment that the app itself has.
      const seen = await application.evaluate(() => ({ ...process.env }));
      expect(claudeProgramsIn({ ...seen, PATH: seen["PATH"] ?? seen["Path"] })).toEqual([]);
      await openProject(page, "repository-b");
      await expect(replies(page)).toHaveCount(earlier);
      await send(page, `Started ${launch}`);
      // Not the reply that the test before this one left in the same Project.
      await expect(replies(page)).toHaveCount(earlier + 1);
      await expect(lastReply(page)).toContainText("Claude couldn't reply.");
      await expect(lastReply(page)).toContainText("Reference: cli-not-found");
    });
  });

test("B2, B5, B14, B16, B18 to B20: real replies in the window, from a fake program", async () => {
  test.setTimeout(150_000);
  const claude = await installFakeClaude(proof, { first: "Olá 🙂 Hel", rest: "lo\n**bold**" });
  const launch = () => launchBuiltDesktop(proof, userData, [], { USERPROFILE: claude.profile });
  const noProcessLeft = () => expect.poll(claude.alive, { timeout: 2_000 }).toEqual([]);
  /** Reply number `count` is there with its first text, and the program runs with its child. */
  const writing = async (page: Page, count: number) => {
    await expect(replies(page)).toHaveCount(count);
    await expect(lastReply(page)).toContainText("Olá 🙂 Hel");
    await expect(lastReply(page)).toContainText("Claude is replying…");
    expect(await claude.alive()).toHaveLength(2);
  };

  await inWindow(await launch(), async (page, application) => {
    const { save } = conversation(page);
    await openProject(page, "repository-a");

    await test.step("the text shows before the end, and Send waits for it", async () => {
      await send(page, "See @C:\\notes\\a.txt");
      await writing(page, 1);
      await expect(save).toHaveAttribute("aria-disabled", "true");
      await expect(page.getByText("Wait for the reply to end, or stop it.")).toBeVisible();
      await claude.finish();
      // While the reply runs, its line is a paragraph too; after the end only the text is left.
      await expect(lastReply(page).locator("p")).toHaveCount(1);
      await expect(lastReply(page).locator("p")).toHaveText("Olá 🙂 Hello\n**bold**", {
        useInnerText: true,
      });
      await noProcessLeft();
      const received = await claude.received();
      expect(received).toHaveLength(1);
      expect(received[0]).toContain("@C:");
    });

    await test.step("Stop keeps the text and ends the program with its child", async () => {
      await send(page, "Stop this one");
      await writing(page, 2);
      await page.getByRole("button", { name: "Stop", exact: true }).click();
      await expect(lastReply(page)).toContainText("Stopped.");
      await expect(lastReply(page)).toContainText("Olá 🙂 Hel");
      await noProcessLeft();
    });

    await test.step("a switch stops the reply, and the text stays in its Project", async () => {
      await send(page, "Switch during this one");
      await writing(page, 3);
      await openProject(page, "repository-b");
      await noProcessLeft();
      await openProject(page, "repository-a");
      await expect(replies(page)).toHaveCount(3);
      await expect(lastReply(page)).toContainText("Stopped.");
    });

    await test.step("a killed harness takes the program and its child with it", async () => {
      await send(page, "The harness dies during this one");
      await writing(page, 4);
      const [harness] = await harnessPids(application);
      if (harness === undefined) throw new Error("No harness runs.");
      await application.evaluate((_electron, pid) => process.kill(pid), harness);
      await noProcessLeft();
      await openProject(page, "repository-a");
      await expect(lastReply(page)).toContainText("This reply was cut off before it ended.");
      await expect(lastReply(page)).toContainText("Reference: interrupted");
    });

    await test.step("the app closes during a reply of a program that never answers", async () => {
      await claude.answerNoStop();
      await page.getByRole("button", { name: "Try again" }).click();
      await writing(page, 5);
    });
  });
  await noProcessLeft();
  expect(await claude.starts()).toBe(5);

  await inWindow(await launch(), (page) =>
    test.step("after a restart every reply is there", async () => {
      await openProject(page, "repository-a");
      await expect(replies(page)).toHaveCount(5);
      await expect(replies(page).first()).toHaveText(/^Claude\s*Olá 🙂 Hello\s+\*\*bold\*\*$/);
      await expect(lastReply(page)).toContainText("Olá 🙂 Hel");
      await expect(lastReply(page)).toContainText("Stopped.");
    }),
  );
  await expectNoHarnessRequestFailure(userData);
});
