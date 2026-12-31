import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { axeViolations, forcedTextColours, setZoom, sizeContent } from "./accessibility.js";
import { computedValue } from "./computed-style.js";
import { expectNoHarnessRequestFailure, launchBuiltDesktop } from "./electron-launch.js";
import { seedTwoProjects } from "./harness-seed.js";
import { temporaryRoot } from "./temporary-root.js";

/** The banner landmark: a `header` outside every sectioning element and `main`. */
const bannerSelector = "header:not(:is(article, aside, main, nav, section) header)";
const railSelector = 'nav[aria-label="Activity"]';

/** Runs `journey` on the built desktop at display scale 1, then checks the desktop log. */
async function inShellWindow(
  journey: (application: ElectronApplication, page: Page) => Promise<void>,
  seed?: (userData: string) => Promise<unknown>,
) {
  const proof = await temporaryRoot("sh-frame-");
  const userData = path.join(proof, "user-data");
  await seed?.(userData);
  const application = await launchBuiltDesktop(proof, userData, ["--force-device-scale-factor=1"]);
  try {
    const page = await application.firstWindow();
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    // A connection that turns ready opens a narrow window's sidebar again, so it comes first.
    await expect(page.getByRole("status")).toContainText("Harness ready");
    await journey(application, page);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
}

/** The banner, the rail, `<main>`, the Projects sidebar and the centre, as boxes in CSS px. */
function frameBoxes(page: Page) {
  return page.evaluate(
    ({ banner, rail }) => {
      // A missing element reads as NaN, which no comparison below accepts.
      const box = (element: Element | null) => {
        if (element === null)
          return { left: Number.NaN, top: Number.NaN, right: Number.NaN, bottom: Number.NaN };
        const { left, top, right, bottom } = element.getBoundingClientRect();
        return { left, top, right, bottom };
      };
      const main = document.querySelector("main");
      const railElement = document.querySelector(rail);
      return {
        banner: box(document.querySelector(banner)),
        rail: box(document.querySelector(rail)),
        main: box(main),
        railOutsideMain: railElement !== null && main !== null && !main.contains(railElement),
        sidebar: box(document.querySelector('aside[aria-label="Projects"]')),
        centre: box(document.querySelector('[aria-label="Project workspace"]')),
        viewport: { width: innerWidth, height: innerHeight },
        document: {
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight,
        },
      };
    },
    { banner: bannerSelector, rail: railSelector },
  );
}

type Boxes = Awaited<ReturnType<typeof frameBoxes>>;
type Box = Boxes["rail"];

const near = (actual: number, expected: number) => Math.abs(actual - expected) <= 1;
const width = (box: Box) => box.right - box.left;

/** Where the rail, `<main>`, the sidebar and the centre sit against the banner and the viewport. */
function frameLayout(boxes: Boxes) {
  const { banner, rail, main, sidebar, centre, viewport } = boxes;
  return {
    railAtLeftEdge: near(rail.left, 0),
    railUnderBanner: near(rail.top, banner.bottom),
    railToBottom: near(rail.bottom, viewport.height),
    mainUnderBanner: near(main.top, banner.bottom),
    railOutsideMain: boxes.railOutsideMain,
    sidebarAfterRail: near(sidebar.left, rail.right),
    centreAfterSidebar: near(centre.left, sidebar.right),
    centreToRightEdge: near(centre.right, viewport.width),
    documentFits:
      boxes.document.width <= viewport.width && boxes.document.height <= viewport.height,
  };
}

const placed = {
  railAtLeftEdge: true,
  railUnderBanner: true,
  railToBottom: true,
  mainUnderBanner: true,
  railOutsideMain: true,
  sidebarAfterRail: true,
  centreAfterSidebar: true,
  centreToRightEdge: true,
  documentFits: true,
};

const frameRows = [
  { name: "1280 by 800", size: { width: 1280, height: 800 }, rail: 72, sidebar: 272, labels: true },
  {
    name: "1279 by 800",
    size: { width: 1279, height: 800 },
    rail: 56,
    sidebar: 248,
    labels: false,
  },
  // The last width at which the sidebar has its column.
  { name: "860 by 800", size: { width: 860, height: 800 }, rail: 56, sidebar: 248, labels: false },
] as const;

/** Waits two frames, so the page has answered its new width before a row reads that nothing moved. */
const framePainted = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

for (const row of frameRows) {
  test(`SH-B4: lays out the rail, the sidebar and the centre: ${row.name}`, async () => {
    test.setTimeout(150_000);
    await inShellWindow(async (application, page) => {
      const rail = page.getByRole("navigation", { name: "Activity" });
      await expect(rail).toBeVisible();
      await sizeContent(application, page, row.size.width, row.size.height);
      await framePainted(page);
      const boxes = await frameBoxes(page);
      expect(frameLayout(boxes)).toEqual(placed);
      expect({ rail: width(boxes.rail), sidebar: width(boxes.sidebar) }).toEqual({
        rail: row.rail,
        sidebar: row.sidebar,
      });
      for (const name of ["Projects", "Attention"]) {
        await expect(rail.getByRole("button", { name, exact: true })).toBeVisible();
        const label = rail.getByText(name, { exact: true });
        await (row.labels ? expect(label).toBeVisible() : expect(label).toBeHidden());
        expect(await rail.getByRole("button", { name }).getAttribute("aria-expanded")).toBeNull();
      }
    });
  });
}

/**
 * Waits until the frame is drawn for a narrow window. The viewport has its new size a moment before
 * the page hears of it, so a read right after a resize or a zoom can still find the wide frame.
 */
const drawnNarrow = (page: Page) => expect(page.locator("[data-sidebar]")).toHaveCount(1);

const railProjects = (page: Page) =>
  page
    .getByRole("navigation", { name: "Activity" })
    .getByRole("button", { name: "Projects", exact: true });

/** What is drawn at a point: the sidebar, the dimmed area, the centre, or something else. */
const drawnAt = (page: Page, point: Readonly<{ x: number; y: number }>) =>
  page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    if (element?.closest("aside")) return "sidebar";
    if (element?.closest("[data-frame-dim]")) return "dimmed";
    if (element?.closest('section[aria-label="Project workspace"]')) return "centre";
    return element?.tagName ?? "nothing";
  }, point);

const centreSelector = 'section[aria-label="Project workspace"]';
/** The centre's box: the work area's section fills its place. */
const centrePlace = async (page: Page) => {
  const box = await page.locator(centreSelector).boundingBox();
  if (box === null) throw new Error("The centre has no box.");
  return box;
};

/** Where a narrow window's sidebar and centre sit against the rail and the viewport. */
async function narrowLayout(page: Page) {
  const boxes = await frameBoxes(page);
  const centre = await centrePlace(page);
  return {
    sidebarAtRail: near(boxes.sidebar.left, boxes.rail.right),
    sidebarWidth: Math.round(width(boxes.sidebar)),
    centreAtRail: near(centre.x, boxes.rail.right),
    centreToRightEdge: near(centre.x + centre.width, boxes.viewport.width),
    documentFits:
      boxes.document.width <= boxes.viewport.width &&
      boxes.document.height <= boxes.viewport.height,
  };
}

const overCentre = {
  sidebarAtRail: true,
  sidebarWidth: 248,
  centreAtRail: true,
  centreToRightEdge: true,
  documentFits: true,
};

test("NW-B7: draws the sidebar over the centre below 860, and a press on the dimmed centre closes it", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    await sizeContent(application, page, 859, 800);
    await expect.poll(() => narrowLayout(page)).toEqual(overCentre);
    const { sidebar, viewport } = await frameBoxes(page);
    const beside = { x: (sidebar.right + viewport.width) / 2, y: viewport.height / 2 };
    expect([
      await drawnAt(page, { x: (sidebar.left + sidebar.right) / 2, y: viewport.height / 2 }),
      await drawnAt(page, beside),
    ]).toEqual(["sidebar", "dimmed"]);
    const before = await centrePlace(page);
    await page.mouse.click(beside.x, beside.y);
    await expect(page.locator("aside")).toHaveCount(0);
    expect(await centrePlace(page)).toEqual(before);
    await expect(railProjects(page)).toBeFocused();
    // 859.33 CSS px, still below 860: a `max-width: 859px` query would call it wide.
    await sizeContent(application, page, 1289, 800);
    await expect(page.locator('aside[aria-label="Projects"]')).toBeVisible();
    await setZoom(application, page, { factor: 1.5, width: 1289, height: 800 });
    await expect.poll(() => narrowLayout(page)).toEqual(overCentre);
  });
});

/** Presses the mouse at the middle of the message box, reading the box's place as it is held. */
async function pressMessage(page: Page) {
  const box = page.getByRole("textbox", { name: "Message" });
  await box.scrollIntoViewIfNeeded();
  const place = () => box.boundingBox();
  const before = await place();
  if (before === null) throw new Error("The message box has no box.");
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  const held = await place();
  await page.mouse.up();
  return { before, held };
}

test("NW-B7: keeps the message box out of reach under the dimmed centre, and in reach when stacked", async () => {
  test.setTimeout(240_000);
  await inShellWindow(async (application, page) => {
    const message = page.getByRole("textbox", { name: "Message" });
    const sidebar = page.locator('aside[aria-label="Projects"]');
    await sizeContent(application, page, 859, 800);
    await drawnNarrow(page);
    await page.getByRole("button", { name: "Open Project repository-a", exact: true }).click();
    await expect(message).toBeVisible();
    await expect(page.locator("aside")).toHaveCount(0);
    await railProjects(page).click();
    await expect(sidebar).toBeVisible();
    await pressMessage(page);
    await expect(page.locator("aside")).toHaveCount(0);
    await expect(railProjects(page)).toBeFocused();
    // The minimum window, closed: the centre has the whole width beside the rail.
    await application.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(640, 480);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(640);
    const boxes = await frameBoxes(page);
    const centre = await centrePlace(page);
    expect({
      sidebars: await page.locator("aside").count(),
      middle: await drawnAt(page, {
        x: centre.x + centre.width / 2,
        y: centre.y + centre.height / 2,
      }),
      centreAtRail: near(centre.x, boxes.rail.right),
      centreToRightEdge: near(centre.x + centre.width, boxes.viewport.width),
      rail: width(boxes.rail),
    }).toEqual({
      sidebars: 0,
      middle: "centre",
      centreAtRail: true,
      centreToRightEdge: true,
      rail: 56,
    });
    for (const name of ["Projects", "Attention"])
      await expect(
        page
          .getByRole("navigation", { name: "Activity" })
          .getByRole("button", { name, exact: true }),
      ).toBeVisible();
    // 320 CSS px, closed: the centre is directly under the strip's place.
    await sizeContent(application, page, 640, 480);
    await setZoom(application, page, { factor: 2, width: 640, height: 480 });
    expect(await page.locator("aside").count()).toBe(0);
    expect(
      await page.evaluate(() => {
        const strip = document.querySelector("main > div")?.getBoundingClientRect().bottom;
        const place = document
          .querySelector('section[aria-label="Project workspace"]')
          ?.getBoundingClientRect().top;
        return (place ?? Number.NaN) - (strip ?? Number.NaN);
      }),
    ).toBe(0);
    // Stacked, the sidebar covers nothing: the box takes the press and the sidebar stays (D61).
    await railProjects(page).click();
    await expect(sidebar).toBeVisible();
    const press = await pressMessage(page);
    expect(press.held).toEqual(press.before);
    await expect(message).toBeFocused();
    await expect(sidebar).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator("aside")).toHaveCount(0);
  }, seedTwoProjects);
});

test("NW-B8: closes a stacked sidebar that a zoom would draw over the focused message box", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    const message = page.getByRole("textbox", { name: "Message" });
    await page.getByRole("button", { name: "Open Project repository-a", exact: true }).click();
    await expect(message).toBeVisible();
    await sizeContent(application, page, 640, 480);
    await setZoom(application, page, { factor: 2, width: 640, height: 480 });
    await drawnNarrow(page);
    await railProjects(page).click();
    await message.click();
    await expect(message).toBeFocused();
    await expect(page.locator("aside")).toHaveCount(1);
    await setZoom(application, page, { factor: 1, width: 640, height: 480 });
    await expect(page.locator("aside")).toHaveCount(0);
    await expect(message).toBeFocused();
  }, seedTwoProjects);
});

/** Notes the width and the frame's mark as each `resize` event arrives; the answer reads them. */
async function resizeArrivals(page: Page) {
  const log = await page.evaluateHandle(() => {
    const seen: string[] = [];
    window.addEventListener("resize", () => {
      const mark = document.querySelector("[data-sidebar]")?.getAttribute("data-sidebar");
      seen.push(`${innerWidth} ${mark ?? "wide"}`);
    });
    return seen;
  });
  return () => log.jsonValue();
}

test("NL-B1: leaves focus in the centre of a window that becomes wide in one jump", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    const jump = async (content: number, cssWidth: number) => {
      await application.evaluate(({ BrowserWindow }, contentWidth) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(contentWidth, 800);
      }, content);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(cssWidth);
    };
    const work = page.getByRole("heading", { name: "Choose a Project", exact: true });
    // A render between the new width and the `resize` event hides the fault, so the app is at rest.
    await expect(page.getByRole("status")).toContainText("Harness ready");
    await expect(page.getByText("No saved Projects yet.")).toBeVisible();
    const arrivals = await resizeArrivals(page);
    const stackWithFocusInTheCentre = async () => {
      await sizeContent(application, page, 640, 480);
      await setZoom(application, page, { factor: 2, width: 640, height: 480 });
      await drawnNarrow(page);
      await work.evaluate((heading: HTMLElement) => heading.focus());
      await expect(page.locator('[data-sidebar="overlay"]')).toHaveCount(1);
      await expect(page.locator("[data-frame-dim]")).toBeHidden();
      await expect(work).toBeFocused();
    };
    for (let round = 1; round <= 3; round += 1) {
      await stackWithFocusInTheCentre();
      await jump(1800, 900);
      await expect(page.locator("[data-sidebar]")).toHaveCount(0);
      await framePainted(page);
      const seen = (await arrivals()).join(", ");
      await expect(work, `round ${round}; the page at each resize: ${seen}`).toBeFocused();
      await setZoom(application, page, { factor: 1, width: 1800, height: 800 });
    }
    // At least one resize came while the sidebar was still drawn over the centre: the fault's order.
    expect(
      await arrivals(),
      "no focus was lost, but the fault's order never came, so the rounds prove nothing",
    ).toContain("900 overlay");
    // Still narrow, the sidebar covers the centre, so its heading takes the focus (NW-B8).
    await stackWithFocusInTheCentre();
    await jump(1200, 600);
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeFocused();
    expect(await arrivals()).toContain("600 overlay");
  });
});

/** The open sidebar's own plane and right edge, as the page computes them. */
const sidebarPlane = (page: Page, name: string) =>
  page.locator(`aside[aria-label="${name}"]`).evaluate((sidebar) => {
    const style = getComputedStyle(sidebar);
    return {
      background: style.backgroundColor,
      edge: `${style.borderRightWidth} ${style.borderRightStyle}`,
    };
  });

test("NL-B5: draws the sidebar on the iron plane only while it is over the centre", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    const rail = page.getByRole("navigation", { name: "Activity" });
    const iron = await computedValue(page, "backgroundColor", "var(--iron)");
    const canvas = await computedValue(page, "backgroundColor", "var(--canvas)");
    const edge = "1px solid";
    for (const name of ["Projects", "Attention"]) {
      const selector = `aside[aria-label="${name}"]`;
      await sizeContent(application, page, 1280, 800);
      await rail.getByRole("button", { name, exact: true }).click();
      await expect(page.locator(selector)).toBeVisible();
      await expect(page.locator("[data-sidebar]")).toHaveCount(0);
      await expect.poll(() => sidebarPlane(page, name)).toEqual({ background: canvas, edge });
      await sizeContent(application, page, 853, 800);
      await drawnNarrow(page);
      expect(await sidebarPlane(page, name)).toEqual({ background: iron, edge });
      expect(await axeViolations(page, { selector })).toEqual([]);
      // Forced colours paint no shadow: the border is the open sidebar's one edge.
      await page.emulateMedia({ forcedColors: "active" });
      expect((await sidebarPlane(page, name)).edge).toBe(edge);
      const edgeColour = await page
        .locator(selector)
        .evaluate((sidebar) => getComputedStyle(sidebar).borderRightColor);
      expect(edgeColour).not.toBe("rgba(0, 0, 0, 0)");
      expect(await axeViolations(page, { selector, forcedColors: true })).toEqual([]);
      await page.emulateMedia({ forcedColors: "none" });
      // Stacked, it covers nothing.
      await sizeContent(application, page, 640, 480);
      await setZoom(application, page, { factor: 2, width: 640, height: 480 });
      await expect.poll(() => sidebarPlane(page, name)).toEqual({ background: canvas, edge });
      await setZoom(application, page, { factor: 1, width: 640, height: 480 });
    }
  });
});

test("NW-B7: scrolls nothing sideways at 640 by 480 and zoom 300%", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    await sizeContent(application, page, 640, 480);
    await setZoom(application, page, { factor: 3, width: 640, height: 480 });
    await drawnNarrow(page);
    expect(
      await page.evaluate(() => {
        const overflow = (element: Element | null) =>
          element === null ? Number.NaN : element.scrollWidth - element.clientWidth;
        const add = document.querySelector("#add-repository")?.getBoundingClientRect();
        return {
          document: overflow(document.documentElement),
          work: overflow(document.querySelector("main")),
          sidebar: overflow(document.querySelector('aside[aria-label="Projects"]')),
          addWhole: add !== undefined && add.left >= 0 && add.right <= innerWidth,
        };
      }),
    ).toEqual({ document: 0, work: 0, sidebar: 0, addWhole: true });
  });
});

/** The rail's two buttons, top to bottom, as boxes in CSS px. */
function railButtonBoxes(page: Page) {
  return page
    .getByRole("navigation", { name: "Activity" })
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const { top, bottom } = button.getBoundingClientRect();
        return { top, bottom };
      }),
    );
}

test("SH-B4: lays out the rail, the sidebar and the centre: 640 by 480 at zoom 200%", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    await expect(page.getByRole("navigation", { name: "Activity" })).toBeVisible();
    await sizeContent(application, page, 640, 480);
    await setZoom(application, page, { factor: 2, width: 640, height: 480 });
    await drawnNarrow(page);
    const boxes = await frameBoxes(page);
    const [projects, attention] = await railButtonBoxes(page);
    expect({
      railOutsideMain: boxes.railOutsideMain,
      mainUnderBanner: near(boxes.main.top, boxes.banner.bottom),
      sidebarBesideRail: near(boxes.sidebar.left, boxes.rail.right),
      sidebarToRightEdge: near(boxes.sidebar.right, boxes.viewport.width),
      noSidewaysScroll: boxes.document.width <= boxes.viewport.width,
      sidebarAboveCentre: boxes.sidebar.bottom <= boxes.centre.top,
      workFits: await page.evaluate(() => {
        const work = document.querySelector("main");
        return work !== null && work.scrollWidth <= work.clientWidth;
      }),
      dimmedTakesNoRoom: await page.evaluate(
        () => document.querySelector("[data-frame-dim]")?.getClientRects().length === 0,
      ),
      railColumn:
        near(boxes.rail.left, 0) &&
        projects !== undefined &&
        attention !== undefined &&
        attention.top >= projects.bottom,
    }).toEqual({
      railOutsideMain: true,
      mainUnderBanner: true,
      sidebarBesideRail: true,
      sidebarToRightEdge: true,
      noSidewaysScroll: true,
      sidebarAboveCentre: true,
      workFits: true,
      dimmedTakesNoRoom: true,
      railColumn: true,
    });
  });
});

/** The computed look of one rail button. */
function railButtonLook(page: Page, name: string) {
  return page
    .getByRole("navigation", { name: "Activity" })
    .getByRole("button", { name, exact: true })
    .evaluate((button) => {
      const style = getComputedStyle(button);
      return {
        background: style.backgroundColor,
        radius: style.borderTopLeftRadius,
        shadow: style.boxShadow,
        borderStyle: style.borderTopStyle,
        borderColor: style.borderTopColor,
      };
    });
}

/** The Projects rail button's computed transition duration. */
function railTransition(page: Page) {
  return page
    .getByRole("navigation", { name: "Activity" })
    .getByRole("button", { name: "Projects", exact: true })
    .evaluate((button) => getComputedStyle(button).transitionDuration);
}

/** Presses Tab until the rail button `name` has keyboard focus. */
async function tabTo(page: Page, name: string) {
  const button = page
    .getByRole("navigation", { name: "Activity" })
    .getByRole("button", { name, exact: true });
  for (let press = 0; press < 40; press += 1) {
    if (await button.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(button).toBeFocused();
}

test("SH-B5: gives the current rail item the forged look, the ring under focus and a forced-colour border", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    await expect(page.getByRole("navigation", { name: "Activity" })).toBeVisible();
    await sizeContent(application, page, 1280, 800);
    const forged = await computedValue(page, "backgroundColor", "var(--forged)");
    const rowLift = await computedValue(page, "boxShadow", "var(--shadow-row-lift)");
    const ring = await computedValue(page, "boxShadow", "var(--focus-ring)");
    const ringAndLift = await computedValue(
      page,
      "boxShadow",
      "var(--focus-ring), var(--shadow-row-lift)",
    );
    const projects = await railButtonLook(page, "Projects");
    expect([projects.background, projects.radius, projects.shadow]).toEqual([
      forged,
      "12px",
      rowLift,
    ]);
    expect((await railButtonLook(page, "Attention")).background).not.toBe(forged);
    await tabTo(page, "Attention");
    expect((await railButtonLook(page, "Attention")).shadow).toBe(ring);
    await tabTo(page, "Projects");
    expect((await railButtonLook(page, "Projects")).shadow).toBe(ringAndLift);
    expect(await axeViolations(page, { selector: railSelector })).toEqual([]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await railTransition(page)).toBe("0s");
    await page.emulateMedia({ reducedMotion: "no-preference", forcedColors: "active" });
    const highlight = await computedValue(page, "borderTopColor", "Highlight");
    const marked = await railButtonLook(page, "Projects");
    expect([marked.borderStyle, marked.borderColor]).toEqual(["solid", highlight]);
    expect((await railButtonLook(page, "Attention")).borderStyle).toBe("none");
    const forcedText = await forcedTextColours(page, railSelector);
    expect(forcedText.checked).toBeGreaterThan(0);
    expect(forcedText.failures).toEqual([]);
    expect(await axeViolations(page, { selector: railSelector, forcedColors: true })).toEqual([]);
  });
});

test("NL-B4: draws the current rail item as an outline while its sidebar is closed", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    const look = async () => {
      const { background, shadow } = await railButtonLook(page, "Projects");
      return { background, shadow };
    };
    const outline = () =>
      railProjects(page).evaluate((button) => getComputedStyle(button).outlineStyle);
    const shadowOf = (value: string) => computedValue(page, "boxShadow", value);
    const none = await computedValue(page, "backgroundColor", "transparent");
    const closed = {
      background: none,
      shadow: await shadowOf("inset 0 0 0 1px var(--line-strong)"),
    };
    const forged = {
      background: await computedValue(page, "backgroundColor", "var(--forged)"),
      shadow: await shadowOf("var(--shadow-row-lift)"),
    };
    await page.getByRole("button", { name: "Open Project repository-a", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
    await sizeContent(application, page, 853, 800);
    await drawnNarrow(page);
    await expect(page.locator("aside")).toHaveCount(0);
    // The item's background has a transition, so each look is read until it settles.
    await expect.poll(look).toEqual(closed);
    await tabTo(page, "Projects");
    await expect
      .poll(look)
      .toEqual({ background: none, shadow: await shadowOf("var(--focus-ring)") });
    expect(await axeViolations(page, { selector: railSelector })).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(page.locator("aside")).toHaveCount(1);
    await expect.poll(look).toEqual(forged);
    await page.keyboard.press("Escape");
    await expect(railProjects(page)).toBeFocused();
    await page.emulateMedia({ forcedColors: "active" });
    const highlight = await computedValue(page, "borderTopColor", "Highlight");
    const marked = await railButtonLook(page, "Projects");
    expect([marked.borderStyle, marked.borderColor]).toEqual(["solid", highlight]);
    expect(await outline()).toBe("solid");
    expect(await axeViolations(page, { selector: railSelector, forcedColors: true })).toEqual([]);
    await page.getByRole("textbox", { name: "Message" }).focus();
    expect(await outline()).toBe("none");
    await page.emulateMedia({ forcedColors: "none" });
    await sizeContent(application, page, 640, 480);
    await setZoom(application, page, { factor: 2, width: 640, height: 480 });
    await expect.poll(look).toEqual(closed);
    await setZoom(application, page, { factor: 1, width: 640, height: 480 });
    await sizeContent(application, page, 1280, 800);
    await expect(page.locator("[data-sidebar]")).toHaveCount(0);
    await expect.poll(look).toEqual(forged);
  }, seedTwoProjects);
});

test("SH-B13: hands focus to the next Project after a removal is confirmed", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (_application, page) => {
    const rail = page.getByRole("navigation", { name: "Activity" });
    await page.getByRole("button", { name: "Remove repository-a from list", exact: true }).click();
    await expect(
      page.getByRole("heading", { level: 2, name: "Remove repository-a from the list?" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Remove from list", exact: true }).click();
    const next = page.getByRole("button", { name: "Open Project repository-b", exact: true });
    await expect(next).toBeFocused();
    await expect(rail.getByRole("button", { name: "Projects", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  }, seedTwoProjects);
});

test("SH-B20: moves focus to the next zone with F6 in the real window", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    await sizeContent(application, page, 1280, 800);
    const projects = page
      .getByRole("navigation", { name: "Activity" })
      .getByRole("button", { name: "Projects", exact: true });
    await projects.focus();
    await page.keyboard.press("F6");
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeFocused();
  });
});

const skipSelector = "#skip-to-attention";

/**
 * The skip button's box, its look, the bar's box, where the native buttons begin (the bar's
 * content edge), the brand's inset, and the banner's `no-drag` elements.
 */
function skipLayout(page: Page) {
  return page.evaluate(
    ({ banner, skip }) => {
      const bar = document.querySelector(banner);
      if (bar === null) return null;
      const button = document.querySelector(skip);
      if (button === null) return null;
      const mark = bar.querySelector("svg");
      if (mark === null) return null;
      const rect = (element: Element) => {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        return { left, top, right, bottom };
      };
      const style = getComputedStyle(button);
      const barBox = rect(bar);
      return {
        skip: rect(button),
        shadow: style.boxShadow,
        appRegion: style.getPropertyValue("app-region"),
        outline: [style.outlineStyle, style.outlineColor],
        bar: barBox,
        nativeStart: barBox.right - Number.parseFloat(getComputedStyle(bar).paddingRight),
        inset: mark.getBoundingClientRect().left - barBox.left,
        mark: rect(mark),
        wordmark: rect(bar.querySelector("h1") ?? mark),
        brand: rect(mark.parentElement ?? mark),
        nameLeft: bar.querySelector("button")?.getBoundingClientRect().left ?? Number.NaN,
        noDrag: [...bar.querySelectorAll("*")]
          .filter(
            (element) => getComputedStyle(element).getPropertyValue("app-region") === "no-drag",
          )
          .map((element) =>
            element.contains(mark) ? `${element.tagName}:brand` : element.tagName,
          ),
        viewport: { width: innerWidth, height: innerHeight },
      };
    },
    { banner: bannerSelector, skip: skipSelector },
  );
}

type SkipLayout = NonNullable<Awaited<ReturnType<typeof skipLayout>>>;

/** Whether `inner` lies wholly inside `outer`. */
const holdsBox = (outer: SkipLayout["skip"], inner: SkipLayout["skip"]) =>
  inner.left >= outer.left &&
  inner.top >= outer.top &&
  inner.right <= outer.right &&
  inner.bottom <= outer.bottom;

/**
 * While focused, the skip button covers the whole brand (mark and wordmark), up to the name, and
 * the brand's `no-drag` box holds the whole button, so no edge of it drags the window.
 */
const coversBrand = (layout: SkipLayout) => ({
  markCovered: holdsBox(layout.skip, layout.mark),
  wordmarkCovered: holdsBox(layout.skip, layout.wordmark),
  clearOfName: layout.skip.right <= layout.nameLeft,
  brandHoldsSkip: holdsBox(layout.brand, layout.skip),
});

const brandCovered = {
  markCovered: true,
  wordmarkCovered: true,
  clearOfName: true,
  brandHoldsSkip: true,
};

/** The mark's and the wordmark's boxes, to compare focused and unfocused. */
const brandBoxes = (layout: SkipLayout | null) => layout && [layout.mark, layout.wordmark];

/** Whether the skip button is unseen: its box lies above the window or has no area. */
const unseen = (layout: SkipLayout) =>
  layout.skip.bottom <= 0 || layout.skip.right - layout.skip.left <= 0;

/** Whether the skip button is unseen in the page as it is now. */
async function unseenNow(page: Page) {
  const layout = await skipLayout(page);
  return layout !== null && unseen(layout);
}

/** Opens `repository-a` from the seeded list and moves focus back to the page's start. */
async function openAndRestart(page: Page) {
  await page.getByRole("button", { name: "Open Project repository-a", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Project repository-a", exact: true }),
  ).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

/**
 * Reaches the skip button with Tab, then proves it is the page's first stop: Tab goes on to the
 * name button (repository-a is open); Shift+Tab from the skip button lands on the page's last
 * tabbable stop, and Tab from there returns to the skip button, which keeps keyboard focus.
 */
async function tabToSkipAsFirstStop(page: Page) {
  const skip = page.locator(skipSelector);
  for (let press = 0; press < 60; press += 1) {
    if (await skip.evaluate((button) => button === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(skip).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.locator(bannerSelector).getByRole("button", { name: "Project repository-a", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(skip).toBeFocused();
  // An Electron window has no browser UI around the page, so focus wraps inside it: from the
  // first stop, Shift+Tab goes to the page's last stop, found here on its own, in document order.
  const stops = await page.evaluate(() => {
    const candidates = [
      ...document.querySelectorAll<HTMLElement>(
        "a[href], button, input, select, textarea, [tabindex]",
      ),
    ];
    const tabbable = candidates.filter(
      (element) =>
        element.tabIndex >= 0 &&
        !element.matches(":disabled") &&
        element.getClientRects().length > 0 &&
        getComputedStyle(element).visibility !== "hidden",
    );
    const last = tabbable.at(-1);
    if (last !== undefined) last.setAttribute("data-last-stop", "");
    return {
      positive: candidates.filter((element) => element.tabIndex > 0).length,
      found: last !== undefined,
    };
  });
  expect(stops).toEqual({ positive: 0, found: true });
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator("[data-last-stop]")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(skip).toBeFocused();
  await page.evaluate(() =>
    document.querySelector("[data-last-stop]")?.removeAttribute("data-last-stop"),
  );
}

test("SH-B22: shows the skip button over the bar only under focus, ringed: 1280 by 800", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    await sizeContent(application, page, 1280, 800);
    await openAndRestart(page);
    const before = await skipLayout(page);
    expect(before !== null && [unseen(before), before.noDrag]).toEqual([true, ["BUTTON"]]);
    await tabToSkipAsFirstStop(page);
    const focused = await skipLayout(page);
    expect(
      focused && {
        inBar: focused.skip.top >= 0 && focused.skip.bottom <= 44,
        leftOfNativeButtons: focused.skip.right <= focused.nativeStart,
        ring: focused.shadow === (await computedValue(page, "boxShadow", "var(--focus-ring)")),
        appRegion: focused.appRegion,
        barUnchanged: JSON.stringify(focused.bar) === JSON.stringify(before?.bar),
        insetUnchanged: focused.inset === before?.inset,
        noDrag: focused.noDrag,
      },
    ).toEqual({
      inBar: true,
      leftOfNativeButtons: true,
      ring: true,
      appRegion: "no-drag",
      barUnchanged: true,
      insetUnchanged: true,
      // While the skip button has focus the brand under it stops dragging too (Pedro, V1).
      noDrag: ["DIV:brand", "BUTTON"],
    });
    expect(focused && coversBrand(focused)).toEqual(brandCovered);
    expect(brandBoxes(focused)).toEqual(brandBoxes(before));
    expect(await axeViolations(page, { selector: skipSelector })).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(
      page
        .getByRole("navigation", { name: "Activity" })
        .getByRole("button", { name: "Attention", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("heading", { name: "Attention", exact: true })).toBeFocused();
    const after = await skipLayout(page);
    expect(after !== null && unseen(after)).toBe(true);
    // Hidden by its own box, so it stays unseen at the lowest page zoom too.
    await setZoom(application, page, { factor: 0.25, width: 1280, height: 800 });
    expect(await unseenNow(page)).toBe(true);
  }, seedTwoProjects);
});

test("SH-B22: keeps the focused skip button in the window, clear of the native buttons: minimum window", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    await application.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(640, 480);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(640);
    await openAndRestart(page);
    await tabToSkipAsFirstStop(page);
    const focused = await skipLayout(page);
    expect(
      focused && {
        inWindow:
          focused.skip.left >= 0 &&
          focused.skip.top >= 0 &&
          focused.skip.right <= focused.viewport.width &&
          focused.skip.bottom <= focused.viewport.height,
        clearOfNativeButtons: focused.skip.right <= focused.nativeStart,
      },
    ).toEqual({ inWindow: true, clearOfNativeButtons: true });
    expect(focused && coversBrand(focused)).toEqual(brandCovered);
  }, seedTwoProjects);
});

test("SH-B22: marks the focused skip button under forced colours", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    await sizeContent(application, page, 1280, 800);
    await openAndRestart(page);
    await page.emulateMedia({ forcedColors: "active" });
    await tabToSkipAsFirstStop(page);
    const focused = await skipLayout(page);
    expect(focused && [focused.outline[0], focused.outline[1] !== "rgba(0, 0, 0, 0)"]).toEqual([
      "solid",
      true,
    ]);
    const forcedText = await forcedTextColours(page, skipSelector);
    expect(forcedText.checked).toBeGreaterThan(0);
    expect(forcedText.failures).toEqual([]);
    expect(await axeViolations(page, { selector: skipSelector, forcedColors: true })).toEqual([]);
  }, seedTwoProjects);
});

/** The focused element's ring: its shadow and its outline's width, style and colour. */
const focusLook = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (active === null) return null;
    const style = getComputedStyle(active);
    const ring = getComputedStyle(active, "::before");
    return {
      id: active.id,
      shadow: ring.boxShadow,
      radius: ring.borderTopLeftRadius,
      outline: [style.outlineWidth, style.outlineStyle, style.outlineColor],
    };
  });

/** A heading's box and its text's box, to compare focused and unfocused. */
const headingBoxes = (page: Page, id: string) =>
  page.evaluate((target) => {
    const heading = document.getElementById(target);
    if (heading === null) return null;
    const range = document.createRange();
    range.selectNodeContents(heading);
    const box = (rect: DOMRect) => [rect.left, rect.top, rect.width, rect.height];
    return {
      heading: box(heading.getBoundingClientRect()),
      text: box(range.getBoundingClientRect()),
    };
  }, id);

/** The focused heading's id, its own box shadow and its ring's (the `::before`) shadow. */
const headingShadows = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (active === null) return null;
    return {
      id: active.id,
      own: getComputedStyle(active).boxShadow,
      ring: getComputedStyle(active, "::before").boxShadow,
    };
  });

test("SH-B24: draws the ring once, on its pseudo-element, around the Attention and conversation headings", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    await sizeContent(application, page, 1280, 800);
    const ring = await computedValue(page, "boxShadow", "var(--focus-ring)");
    const rail = page.getByRole("navigation", { name: "Activity" });
    await rail.getByRole("button", { name: "Attention", exact: true }).click();
    await rail.getByRole("button", { name: "Attention", exact: true }).focus();
    await page.keyboard.press("F6");
    expect(await headingShadows(page)).toEqual({ id: "attention-heading", own: "none", ring });
    await rail.getByRole("button", { name: "Projects", exact: true }).click();
    await openAndRestart(page);
    await rail.getByRole("button", { name: "Projects", exact: true }).focus();
    await page.keyboard.press("F6");
    await page.keyboard.press("F6");
    await expect(
      page.getByRole("heading", { name: "Project repository-a", exact: true }),
    ).toBeFocused();
    expect(await headingShadows(page)).toEqual({ id: "ws-heading", own: "none", ring });
  }, seedTwoProjects);
});

test("SH-B25: stops the brand dragging by its own name with an element put before it in the banner", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    await sizeContent(application, page, 1280, 800);
    await openAndRestart(page);
    // An empty element first in the banner: the brand is no longer the banner's first child.
    await page.evaluate(
      (banner) => document.querySelector(banner)?.prepend(document.createElement("div")),
      bannerSelector,
    );
    await tabToSkipAsFirstStop(page);
    const focused = await skipLayout(page);
    expect(
      focused && { noDrag: focused.noDrag, brandHoldsSkip: coversBrand(focused).brandHoldsSkip },
    ).toEqual({
      // The empty element still drags; the brand and the name button do not.
      noDrag: ["DIV:brand", "BUTTON"],
      brandHoldsSkip: true,
    });
  }, seedTwoProjects);
});

test("SH-B20: rings the sidebar and work-area headings F6 focuses with the Seixo ring", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    await sizeContent(application, page, 1280, 800);
    const ring = await computedValue(page, "boxShadow", "var(--focus-ring)");
    await page
      .getByRole("navigation", { name: "Activity" })
      .getByRole("button", { name: "Projects", exact: true })
      .focus();
    // The ring is drawn around the heading, a little away from its glyphs, with the row radius.
    const seixo = { shadow: ring, radius: "12px", outline: ["2px", "solid", "rgba(0, 0, 0, 0)"] };
    const unfocused = {
      projects: await headingBoxes(page, "projects-heading"),
      work: await headingBoxes(page, "ws-heading"),
    };
    await page.keyboard.press("F6");
    expect(await focusLook(page)).toEqual({ id: "projects-heading", ...seixo });
    // Focus moves neither the heading's box nor its text.
    expect(await headingBoxes(page, "projects-heading")).toEqual(unfocused.projects);
    await page.keyboard.press("F6");
    expect(await focusLook(page)).toEqual({ id: "ws-heading", ...seixo });
    expect(await headingBoxes(page, "ws-heading")).toEqual(unfocused.work);
    await page.emulateMedia({ forcedColors: "active" });
    const forced = await focusLook(page);
    expect(forced && [forced.outline[1], forced.outline[2] !== "rgba(0, 0, 0, 0)"]).toEqual([
      "solid",
      true,
    ]);
  });
});

const attentionSelector = 'aside[aria-label="Attention"]';

/** The `--font-mark` token as the page declares it. */
const markFont = (page: Page) =>
  page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--font-mark").trim(),
  );

/** The rail's Attention item. */
const railAttention = (page: Page) =>
  page.locator(railSelector).getByRole("button", { name: "Attention", exact: true });

/** The Attention sidebar's head, rune rule and empty line: their looks and boxes. */
function attentionLook(page: Page) {
  return page.locator(attentionSelector).evaluate((aside) => {
    const rect = (element: Element) => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return { left, top, right, bottom };
    };
    const heading = aside.querySelector("h2") ?? aside;
    const head = heading.parentElement ?? aside;
    const rule = aside.querySelector('[aria-hidden="true"]') ?? aside;
    const diamond = rule.firstElementChild ?? rule;
    const empty = aside.querySelector("p") ?? aside;
    const text = getComputedStyle(heading);
    const line = (pseudo: string) => {
      const style = getComputedStyle(rule, pseudo);
      return [style.height, style.backgroundColor];
    };
    const diamondStyle = getComputedStyle(diamond);
    const middle = (box: ReturnType<typeof rect>) => [
      (box.left + box.right) / 2,
      (box.top + box.bottom) / 2,
    ];
    return {
      heading: [text.fontFamily, text.fontSize, text.textTransform, text.letterSpacing],
      headHeight: head.getBoundingClientRect().height,
      ruleHeight: rule.getBoundingClientRect().height,
      diamond: [diamondStyle.width, diamondStyle.height, diamondStyle.backgroundColor],
      diamondMiddle: middle(rect(diamond)),
      ruleMiddle: middle(rect(rule)),
      lines: [line("::before"), line("::after")],
      boxes: { aside: rect(aside), head: rect(head), rule: rect(rule), empty: rect(empty) },
      emptyCut:
        empty.scrollWidth > empty.clientWidth ||
        getComputedStyle(empty).textOverflow === "ellipsis" ||
        getComputedStyle(empty).whiteSpace === "nowrap",
    };
  });
}

type AttentionLook = Awaited<ReturnType<typeof attentionLook>>;

/** Whether the head, the rule and the line stack in that order, whole inside the sidebar. */
function attentionStack(look: AttentionLook) {
  const { aside, head, rule, empty } = look.boxes;
  const inside = [head, rule, empty].every(
    (box) =>
      box.left >= aside.left - 0.5 &&
      box.right <= aside.right + 0.5 &&
      box.top >= aside.top - 0.5 &&
      box.bottom <= aside.bottom + 0.5,
  );
  return {
    inside,
    ruleUnderHead: rule.top >= head.bottom - 0.5,
    // Directly under the head, as in the mock.
    ruleAtHead: Math.abs(rule.top - head.bottom) <= 1,
    lineUnderRule: empty.top >= rule.bottom - 0.5,
    lineWhole: !look.emptyCut,
  };
}

const stacked = {
  inside: true,
  ruleUnderHead: true,
  ruleAtHead: true,
  lineUnderRule: true,
  lineWhole: true,
};

test("SH-B15: draws the Attention head and the rune rule as approved, whole down to the minimum window", async () => {
  test.setTimeout(150_000);
  await inShellWindow(async (application, page) => {
    await sizeContent(application, page, 1280, 800);
    await railAttention(page).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#attention-heading")).toBeFocused();
    const look = await attentionLook(page);
    const line = ["1px", await computedValue(page, "backgroundColor", "var(--line-strong)")];
    expect({
      heading: look.heading,
      headHeight: look.headHeight,
      ruleHeight: look.ruleHeight,
      diamond: look.diamond,
      diamondCentred: look.diamondMiddle.map(
        (at, index) => Math.abs(at - (look.ruleMiddle[index] ?? Number.NaN)) <= 0.5,
      ),
      lines: look.lines,
    }).toEqual({
      heading: [await markFont(page), "15px", "uppercase", "2.1px"],
      headHeight: 48,
      ruleHeight: 8,
      diamond: ["6px", "6px", await computedValue(page, "backgroundColor", "var(--frost)")],
      diamondCentred: [true, true],
      lines: [line, line],
    });
    expect(attentionStack(look)).toEqual(stacked);
    expect(await axeViolations(page, { selector: attentionSelector })).toEqual([]);
    // F6 from the rail lands on the heading, which wears the Seixo ring.
    await railAttention(page).focus();
    await page.keyboard.press("F6");
    const ring = await focusLook(page);
    expect(ring && [ring.id, ring.shadow]).toEqual([
      "attention-heading",
      await computedValue(page, "boxShadow", "var(--focus-ring)"),
    ]);
    await page.emulateMedia({ forcedColors: "active" });
    const forcedText = await forcedTextColours(page, attentionSelector);
    expect(forcedText.checked).toBeGreaterThan(0);
    expect(forcedText.failures).toEqual([]);
    expect(await axeViolations(page, { selector: attentionSelector, forcedColors: true })).toEqual(
      [],
    );
    await page.emulateMedia({ forcedColors: "none" });
    await application.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(640, 480);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(640);
    await drawnNarrow(page);
    const small = await attentionLook(page);
    // NW-B7: with no Project in view the sidebar stays, over the centre, at the rail's edge.
    const railRight = (await frameBoxes(page)).rail.right;
    expect(near(small.boxes.aside.left, railRight)).toBe(true);
    expect(Math.abs(small.boxes.aside.right - small.boxes.aside.left - 248) <= 1).toBe(true);
    expect(attentionStack(small)).toEqual(stacked);
  });
});
