import { writeFile } from "node:fs/promises";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { setZoom, sizeContent } from "./accessibility.js";
import { conversation, fieldSelector, readyToSend, streamAtEnd } from "./conversation-window.js";
import { expectNoHarnessRequestFailure, launchBuiltDesktop } from "./electron-launch.js";
import { seedTwoProjects } from "./harness-seed.js";
import { temporaryRoot } from "./temporary-root.js";

const oneLine = 46;
const threeLines = 90;
/** The limit of the style sheet: from the window's height, and never under three lines. */
const limit = (height: number) => Math.round(Math.max(threeLines, 0.4 * height - 80));

/** The field's height, whether it scrolls inside, and whether Send is beside the text in it. */
const fieldNow = (page: Page) =>
  page.locator(fieldSelector).evaluate((field) => {
    const text = field.querySelector("textarea");
    const send = field.querySelector("button")?.getBoundingClientRect();
    if (text === null || send === undefined) throw new Error("The field is not whole.");
    const box = field.getBoundingClientRect();
    return {
      height: Math.round(box.height),
      scrolls: text.scrollHeight > text.clientHeight + 1,
      beside: send.left >= text.getBoundingClientRect().right - 0.5 && send.top >= box.top,
    };
  });

/** A picture of the page as the person sees it: `page.screenshot` does not know the zoom. */
async function picture(application: ElectronApplication, name: string) {
  const png = await application.evaluate(async ({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    if (window === undefined) throw new Error("No window.");
    return (await window.webContents.capturePage()).toPNG().toString("base64");
  });
  await writeFile(test.info().outputPath(`${name}.png`), Buffer.from(png, "base64"));
}

const views = [
  { width: 1280, height: 800, factor: 1 },
  { width: 1280, height: 800, factor: 1.5 },
  { width: 1280, height: 800, factor: 2 },
  { width: 860, height: 600, factor: 1 },
] as const;

test("the message field is one line at rest and grows with its text", async () => {
  test.setTimeout(150_000);
  const proof = await temporaryRoot("p2-s2-field-");
  const userData = path.join(proof, "user-data");
  await seedTwoProjects(userData);
  const application = await launchBuiltDesktop(proof, userData, ["--force-device-scale-factor=1"]);
  try {
    const page = await application.firstWindow();
    const { composer, region, save } = conversation(page);
    await page.getByRole("button", { name: "Open Project repository-a", exact: true }).click();
    await composer.fill("A line of the conversation.\n".repeat(40));
    await readyToSend(page);
    await save.click();
    // The code is there, inside the closed Details.
    await expect(page.getByText("Claude couldn't reply.", { exact: true })).toBeVisible();
    await expect(region).toContainText("Reference: cli-not-found");

    for (const view of views)
      await test.step(`${view.width}x${view.height} at ${view.factor * 100}%`, async () => {
        const name = `${view.width}x${view.height}-${view.factor * 100}`;
        // A size is read in the page's own pixels, so the zoom of the view before goes first.
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1),
        );
        await sizeContent(application, page, view.width, view.height);
        await setZoom(application, page, view);
        await expect.poll(() => streamAtEnd(page)).toBe(true);
        await expect
          .poll(() => fieldNow(page))
          .toEqual({ height: oneLine, scrolls: false, beside: true });
        await picture(application, `${name}-rest`);
        await composer.fill("one\ntwo\nthree");
        await expect
          .poll(() => fieldNow(page))
          .toEqual({ height: threeLines, scrolls: false, beside: true });
        await expect.poll(() => streamAtEnd(page)).toBe(true);
        await composer.fill("A line of a long draft.\n".repeat(60));
        await expect
          .poll(() => fieldNow(page))
          .toEqual({ height: limit(view.height / view.factor), scrolls: true, beside: true });
        await expect.poll(() => streamAtEnd(page)).toBe(true);
        await picture(application, `${name}-long`);
        await composer.fill("");
        await expect.poll(async () => (await fieldNow(page)).height).toBe(oneLine);
      });

    await test.step("one line again after Send", async () => {
      await composer.fill("one\ntwo\nthree");
      await readyToSend(page);
      await save.click();
      await expect.poll(async () => (await fieldNow(page)).height).toBe(oneLine);
      await expect(composer).toBeFocused();
      await picture(application, "after-send");
    });
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});
