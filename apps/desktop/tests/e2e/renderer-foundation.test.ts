import { readdir, readFile, rename } from "node:fs/promises";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import {
  axeViolations,
  cspViolations,
  forcedTextColours,
  layoutFacts,
  recordCspViolations,
  setZoom,
  sizeContent,
  workspaceSelector,
} from "./accessibility.js";
import { expectNoHarnessRequestFailure, launchBuiltDesktop } from "./electron-launch.js";
import { seedProjectsNamed, seedTwoProjects } from "./harness-seed.js";
import { temporaryRoot } from "./temporary-root.js";

/** The packaged main-window policy without `frame-ancestors`, which a `<meta>` ignores. */
const metaPolicy =
  "default-src 'self'; base-uri 'none'; connect-src 'self'; font-src 'self'; img-src 'self' data:; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'";
const bundledFaces = [
  '400 14px "Red Hat Text"',
  '500 13px "Red Hat Text"',
  '600 16px "Red Hat Text"',
  "400 16px Cinzel",
  '400 12.5px "Cascadia Code"',
];
const note = "No model is connected yet. Messages are saved on this computer.";
const renderer = path.resolve(".vite/renderer/main_window");
const regionSelector = "[data-conversation-region]";

async function launch(userData?: string) {
  const proof = await temporaryRoot("s4a-foundation-");
  const data = userData ?? path.join(proof, "user-data");
  // Scale 1, so computed border widths and screenshots do not depend on the display's scale.
  const application = await launchBuiltDesktop(proof, data, ["--force-device-scale-factor=1"]);
  const page = await application.firstWindow();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return { proof, userData: data, application, page, errors };
}

async function seededLaunch() {
  const proof = await temporaryRoot("s4a-seed-");
  const userData = path.join(proof, "user-data");
  const projects = await seedTwoProjects(userData);
  return { ...(await launch(userData)), projects };
}

/** Loads each bundled face and returns how many faces each load resolved. */
function loadBundledFaces(page: Page) {
  return page.evaluate(
    (specs) =>
      Promise.all(
        specs.map(async (spec) => ({
          spec,
          faces: (await document.fonts.load(spec, "Aé€çő")).length,
        })),
      ),
    bundledFaces,
  );
}

async function openReadWrite(application: ElectronApplication, page: Page) {
  await sizeContent(application, page, 1280, 800);
  await page.getByRole("button", { name: "Open Project repository-a", exact: true }).click();
  await expect(page.getByText("Read-write", { exact: true })).toBeVisible();
}

test("loads the bundled fonts under the unchanged CSP", async () => {
  test.setTimeout(150_000);
  const { application, page, errors, userData } = await launch();
  try {
    await recordCspViolations(page);
    const loads = await loadBundledFaces(page);
    expect(loads.filter((load) => load.faces === 0)).toEqual([]);
    const latinExtended = await page.evaluate(() => {
      const covers = (range: string) =>
        range.split(",").some((part) => {
          const [low, high] = part.trim().replace("U+", "").split("-");
          const start = Number.parseInt(low ?? "", 16);
          const end = high === undefined ? start : Number.parseInt(high, 16);
          return start <= 0x151 && 0x151 <= end;
        });
      return [...document.fonts].some(
        (face) =>
          face.family.replaceAll('"', "").replaceAll("'", "") === "Red Hat Text" &&
          face.weight === "400" &&
          face.status === "loaded" &&
          covers(face.unicodeRange),
      );
    });
    expect(latinExtended).toBe(true);
    const fontRequests = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((entry) => entry.name)
        .filter((name) => /\.woff2?($|\?)/.test(name)),
    );
    expect(fontRequests.filter((name) => !name.startsWith("file:"))).toEqual([]);
    expect(await cspViolations(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

test("enforces the main-window CSP on the file:// renderer", async () => {
  test.setTimeout(150_000);
  const { application, page, errors, userData } = await launch();
  try {
    await recordCspViolations(page);
    await page.evaluate(async () => {
      const probe = new FontFace("csp-probe", "url(data:font/woff2;base64,d09GMgABAAAAAA)");
      await probe.load().catch(() => undefined);
    });
    // Each policy in force (the header and the page's meta) reports the blocked probe once.
    await expect.poll(async () => (await cspViolations(page)).length).toBe(2);
    const loads = await loadBundledFaces(page);
    expect(loads.filter((load) => load.faces === 0)).toEqual([]);
    // Every violation is the data: probe's font-src report; the bundled faces add none.
    expect(
      (await cspViolations(page)).filter(
        (violation) =>
          violation.effectiveDirective !== "font-src" || violation.blockedURI !== "data",
      ),
    ).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

test("writes the CSP meta into the built page", async () => {
  const html = await readFile(path.join(renderer, "index.html"), "utf8");
  const tags = [...html.matchAll(/<(meta|script|link)\b[^>]*>/g)].map((match) => match[0]);
  const charset = tags.findIndex((tag) => /charset=/i.test(tag));
  expect(charset).toBeGreaterThanOrEqual(0);
  expect(tags[charset + 1]).toBe(
    `<meta http-equiv="Content-Security-Policy" content="${metaPolicy}">`,
  );
  expect(tags.slice(0, charset + 1).filter((tag) => !tag.startsWith("<meta"))).toEqual([]);
  expect(html).not.toContain("localhost");
});

test("never inlines a font in the built styles", async () => {
  const assets = path.join(renderer, "assets");
  const styles = (await readdir(assets)).filter((name) => name.endsWith(".css"));
  for (const style of styles) {
    const css = await readFile(path.join(assets, style), "utf8");
    expect(css).not.toMatch(/data:(font|application\/font)/);
  }
});

type Style = Record<string, string>;

/** CSS properties the look rows read. */
const lookProperties = [
  "backgroundColor",
  "color",
  "fontFamily",
  "fontSize",
  "margin",
  "maxWidth",
  "padding",
];

/** Some computed properties of the first element a selector matches, or null when none does. */
function computedStyle(page: Page, selector: string, text?: string): Promise<Style | null> {
  return page.evaluate(
    ({ selector, text, properties }) => {
      const element = [...document.querySelectorAll(selector)].find(
        (candidate) => text === undefined || candidate.textContent?.trim() === text,
      );
      if (element === undefined) return null;
      const style = getComputedStyle(element);
      return Object.fromEntries(
        properties.map((property) => [
          property,
          style.getPropertyValue(
            property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`),
          ),
        ]),
      );
    },
    { selector, text, properties: lookProperties },
  );
}

/** Whether the region fills the workspace section, and whether all its elements use border-box. */
function regionGeometry(page: Page) {
  return page.evaluate(
    ({ region, workspace }) => {
      const root = document.querySelector(region);
      const section = document.querySelector(workspace);
      if (root === null || section === null) return { fills: false, borderBox: false };
      return {
        fills:
          JSON.stringify(root.getBoundingClientRect()) ===
          JSON.stringify(section.getBoundingClientRect()),
        borderBox: [root, ...root.querySelectorAll("*")].every(
          (element) => getComputedStyle(element).boxSizing === "border-box",
        ),
      };
    },
    { region: regionSelector, workspace: workspaceSelector },
  );
}

const firstFamily = (style: Style | null) =>
  style?.["fontFamily"]?.split(",")[0]?.trim().replaceAll('"', "");

/** The computed facts of CNV-B51's look rows, read from the open region. */
async function regionLook(page: Page, projectId: string) {
  const heading = await computedStyle(page, "#ws-heading");
  const noteStyle = await computedStyle(page, `${regionSelector} *`, note);
  const code = await computedStyle(page, `${workspaceSelector} *`, projectId);
  const region = await computedStyle(page, regionSelector);
  const geometry = await regionGeometry(page);
  return {
    headingFont: firstFamily(heading),
    sectionPadding: (await computedStyle(page, workspaceSelector))?.["padding"],
    regionBackground: region?.["backgroundColor"],
    regionFillsSection: geometry.fills,
    noteColor: noteStyle?.["color"],
    noteMaxWidth: noteStyle?.["maxWidth"],
    headingMargin: heading?.["margin"],
    headingLegacySize: heading?.["fontSize"] === "22.4px",
    codeFont: firstFamily(code),
    codeSize: code?.["fontSize"],
    everyBorderBox: geometry.borderBox,
  };
}

test("gives the region frame its Seixo look", async () => {
  test.setTimeout(150_000);
  const { application, page, errors, userData, projects } = await seededLaunch();
  try {
    await openReadWrite(application, page);
    const facts = await regionLook(page, projects[0].projectId);
    expect(facts).toEqual({
      headingFont: "Red Hat Text",
      sectionPadding: "0px",
      regionBackground: "rgb(5, 6, 6)",
      regionFillsSection: true,
      noteColor: "rgb(154, 163, 171)",
      noteMaxWidth: "none",
      headingMargin: "0px",
      headingLegacySize: false,
      codeFont: "Cascadia Code",
      codeSize: "12.5px",
      everyBorderBox: true,
    });
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

test("passes the accessibility harness on the region frame", async () => {
  test.setTimeout(150_000);
  const { application, page, errors, proof, userData } = await seededLaunch();
  try {
    await openReadWrite(application, page);
    const noteText = page.getByText(note, { exact: true });
    await expect(noteText).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);
    await page.emulateMedia({ forcedColors: "active" });
    expect(await axeViolations(page, { forcedColors: true })).toEqual([]);
    const forcedText = await forcedTextColours(page, regionSelector);
    expect(forcedText.checked).toBeGreaterThan(0);
    expect(forcedText.failures).toEqual([]);
    await expect(noteText).toBeVisible();
    await page.screenshot({ path: path.join(proof, "s4a-visual", "frame-forced-colours.png") });
    await page.emulateMedia({ forcedColors: "none", reducedMotion: "reduce" });
    const motion = await page.evaluate((region) => {
      const root = document.querySelector(region);
      return {
        reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
        animations: document
          .getAnimations()
          .map((animation) => ({
            animation,
            target: (animation.effect as KeyframeEffect | null)?.target,
          }))
          .filter(({ target }) => target instanceof Element && root?.contains(target))
          .map(({ animation, target }) => {
            const property = animation instanceof CSSTransition ? animation.transitionProperty : "";
            return `${animation.constructor.name} ${target?.tagName} ${property} ${animation.playState}`;
          }),
      };
    }, regionSelector);
    expect(motion).toEqual({ reduced: true, animations: [] });
    for (const factor of [0.5, 2]) {
      await setZoom(application, page, { factor, width: 1280, height: 800 });
      expect((await layoutFacts(page, regionSelector)).overflows).toBe(false);
      expect((await layoutFacts(page, `${regionSelector} >> text="${note}"`)).inViewport).toBe(
        true,
      );
    }
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

/**
 * The old shell's look that is left to read: the body's computed values on `main` at `6a41350`,
 * which S4a must keep. The old button look has no button this
 * journey can show since the removal became a Sheet (`sp-s4-removal-sheet`, intent D36); the body
 * facts stay until `sp-s7-legacy-layer-out`.
 */
const legacyLook = {
  bodyBackground: "rgb(16, 20, 17)",
  bodyColor: "rgb(240, 242, 239)",
  bodyOverflow: "hidden",
};

function legacyFacts(page: Page) {
  return page.evaluate(() => {
    const body = getComputedStyle(document.body);
    return {
      bodyBackground: body.backgroundColor,
      bodyColor: body.color,
      bodyOverflow: body.overflow,
    };
  });
}

function workspacePadding(page: Page) {
  return page.locator(workspaceSelector).evaluate((section) => getComputedStyle(section).padding);
}

const globalTokens = {
  "--canvas": "#050606",
  "--frost": "#9cc9e0",
  "--ink": "#eceff1",
  "--radius-pill": "999px",
  "--space-4": "16px",
};

/** The computed value of each global token on the document root and on the Projects sidebar. */
function tokensOnRootAndSidebar(page: Page) {
  return page.evaluate((names) => {
    const read = (element: Element) =>
      Object.fromEntries(
        names.map((name) => [
          name,
          getComputedStyle(element).getPropertyValue(name).trim().toLowerCase(),
        ]),
      );
    const sidebar = document.querySelector('aside[aria-label="Projects"]');
    return { root: read(document.documentElement), sidebar: sidebar ? read(sidebar) : null };
  }, Object.keys(globalTokens));
}

/** Enough Projects for the Projects sidebar to overflow at the smallest window (640 by 480). */
const manyProjects = ["a", "b", "c", "d", "e", "f", "g", "h"].map(
  (letter) => `repository-${letter}`,
);

/** The Projects sidebar's scroll position, how far it can scroll, and what has focus. */
function sidebarScroll(page: Page) {
  return page.evaluate(() => {
    const sidebar = document.querySelector('aside[aria-label="Projects"]');
    if (sidebar === null) return null;
    return {
      scrollTop: sidebar.scrollTop,
      overflowsByMoreThan120: sidebar.scrollHeight - sidebar.clientHeight > 120,
      focused: document.activeElement?.id ?? "",
    };
  });
}

const scrollProjects = (page: Page) =>
  page
    .locator('aside[aria-label="Projects"]')
    .evaluate((sidebar) => sidebar.scrollTo({ top: 120 }));

/** NL-B2: with no Project in view and a list longer than the window. */
async function narrowingKeepsTheList(application: ElectronApplication, page: Page) {
  // In a wide window a press on the rail's current item takes its list to the top.
  await sizeContent(application, page, 1280, 480);
  await scrollProjects(page);
  await page
    .getByRole("navigation", { name: "Activity" })
    .getByRole("button", { name: "Projects", exact: true })
    .click();
  expect(await sidebarScroll(page)).toEqual({
    scrollTop: 0,
    overflowsByMoreThan120: true,
    focused: "projects-heading",
  });
  // A sidebar that comes to cover the centre takes its focus and stays where it was.
  await page
    .getByRole("heading", { name: "Choose a Project", exact: true })
    .evaluate((heading: HTMLElement) => heading.focus());
  await scrollProjects(page);
  expect(await sidebarScroll(page)).toMatchObject({ scrollTop: 120, focused: "ws-heading" });
  await sizeContent(application, page, 853, 480);
  await expect(page.locator("#projects-heading")).toBeFocused();
  expect(await sidebarScroll(page)).toEqual({
    scrollTop: 120,
    overflowsByMoreThan120: true,
    focused: "projects-heading",
  });
}

test("gives the whole window the theme tokens", async () => {
  test.setTimeout(240_000);
  const proof = await temporaryRoot("sp-s2-scroll-");
  const seeded = path.join(proof, "user-data");
  await seedProjectsNamed(seeded, manyProjects);
  const { application, page, errors, userData } = await launch(seeded);
  try {
    await expect(page.locator('aside[aria-label="Projects"]')).toBeVisible();
    expect(await tokensOnRootAndSidebar(page)).toEqual({
      root: globalTokens,
      sidebar: globalTokens,
    });
    // The new sidebar passes the accessibility scan (review V2).
    expect(await axeViolations(page, { selector: 'aside[aria-label="Projects"]' })).toEqual([]);
    const rail = page.getByRole("navigation", { name: "Activity" });
    await expect(
      page.getByRole("button", { name: "Open Project repository-h", exact: true }),
    ).toBeAttached();
    await narrowingKeepsTheList(application, page);
    // SL-B9: the Projects list keeps its scroll position across a sidebar swap.
    await sizeContent(application, page, 640, 480);
    await scrollProjects(page);
    expect(await sidebarScroll(page)).toMatchObject({
      scrollTop: 120,
      overflowsByMoreThan120: true,
    });
    await rail.getByRole("button", { name: "Attention", exact: true }).click();
    await expect(page.locator('aside[aria-label="Attention"]')).toBeVisible();
    await rail.getByRole("button", { name: "Projects", exact: true }).click();
    expect(await sidebarScroll(page)).toEqual({
      scrollTop: 120,
      overflowsByMoreThan120: true,
      focused: "projects-heading",
    });
    // NW-B3: an overlay sidebar closed and opened again from the rail keeps its position too.
    await rail.getByRole("button", { name: "Projects", exact: true }).click();
    await expect(page.locator("aside")).toHaveCount(0);
    await rail.getByRole("button", { name: "Projects", exact: true }).click();
    expect(await sidebarScroll(page)).toEqual({
      scrollTop: 120,
      overflowsByMoreThan120: true,
      focused: "projects-heading",
    });
    // SL-B4 in the real window: a blocked Remove's reason is hidden until the pointer asks (S3).
    const projects = page.locator('aside[aria-label="Projects"]');
    await projects.evaluate((sidebar) => sidebar.scrollTo({ top: 0 }));
    await page.getByRole("button", { name: "Open Project repository-a", exact: true }).click();
    const message = page.getByRole("textbox", { name: "Message" });
    await expect(message).toBeVisible();
    await message.hover();
    // Opening a Project closed the narrow window's sidebar.
    await rail.getByRole("button", { name: "Projects", exact: true }).click();
    const reason = projects.locator('[id^="reason-"]');
    await expect(reason).toHaveCount(1);
    await expect(reason).toBeHidden();
    // `has` reads its locator from the row, so it may not start at the sidebar.
    await projects.locator("li", { has: page.locator('[id^="reason-"]') }).hover();
    await expect(reason).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

test("keeps the old shell's look", async () => {
  test.setTimeout(150_000);
  const { application, page, errors, proof, userData, projects } = await seededLaunch();
  try {
    await sizeContent(application, page, 1280, 800);
    await expect(
      page.getByRole("button", { name: "Open Project repository-a", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Refresh", exact: true })).toBeEnabled();
    expect(await legacyFacts(page)).toEqual(legacyLook);
    expect(await workspacePadding(page)).toBe("32px");
    const [first] = projects;
    await page.getByRole("button", { name: "Open Project repository-a", exact: true }).click();
    await expect(page.getByText("Read-write", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Open Project repository-b", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Project repository-b", exact: true }),
    ).toBeVisible();
    await rename(
      path.join(userData, "storage", "projects", first.projectId, first.generationId, "mastra.db"),
      path.join(proof, "held-runtime.db"),
    );
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const safeProject = page.getByRole("button", {
      name: "Open Project repository-a",
      exact: true,
    });
    await expect(safeProject).toContainText("Runtime missing");
    await safeProject.click();
    await expect(page.getByText("Writes unavailable", { exact: false })).toBeVisible();
    expect(await workspacePadding(page)).toBe("32px");
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

/** Opens the add flow on a chosen folder and cancels it, so the idle note sits above the region. */
async function cancelAnAdd(application: ElectronApplication, page: Page, folder: string) {
  await application.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, folder);
  await page.getByRole("button", { name: "Add existing repository", exact: true }).click();
  // The sheet names two controls Cancel: the head's and the foot's. This presses the foot's.
  await page.locator("dialog footer").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.locator(workspaceSelector).getByText("Cancelled. Nothing was run.", { exact: true }),
  ).toBeVisible();
}

/** The colours, borders and font where the idle-note strip meets the region. */
function noteStripSeam(page: Page) {
  return page.evaluate(
    ({ region, workspace }) => {
      const noteElement = [...document.querySelectorAll(`${workspace} [role="status"]`)].find(
        (element) => element.textContent?.includes("Cancelled."),
      );
      const strip = noteElement?.parentElement;
      const root = document.querySelector(region);
      if (!strip || !root) return null;
      const stripStyle = getComputedStyle(strip);
      const regionStyle = getComputedStyle(root);
      const shellFont = strip.parentElement ? getComputedStyle(strip.parentElement).fontFamily : "";
      // Re-review I1: the colour must follow the token, not merely match its value today.
      strip.style.setProperty("--canvas", "rgb(1, 2, 3)");
      const followsToken = getComputedStyle(strip).backgroundColor === "rgb(1, 2, 3)";
      strip.style.removeProperty("--canvas");
      return {
        stripFont: stripStyle.fontFamily === shellFont ? "the shell's" : stripStyle.fontFamily,
        followsToken,
        stripBackground: stripStyle.backgroundColor,
        regionBackground: regionStyle.backgroundColor,
        stripBorders: [
          stripStyle.borderTopWidth,
          stripStyle.borderRightWidth,
          stripStyle.borderBottomWidth,
          stripStyle.borderLeftWidth,
        ].join(" "),
        regionTopBorder: regionStyle.borderTopWidth,
      };
    },
    { region: regionSelector, workspace: workspaceSelector },
  );
}

test("captures the region frame for the visual review", async () => {
  test.setTimeout(150_000);
  const { application, page, errors, proof, userData } = await seededLaunch();
  try {
    const shots = path.join(proof, "s4a-visual");
    await openReadWrite(application, page);
    await page.screenshot({ path: path.join(shots, "frame-1280x800.png") });
    await sizeContent(application, page, 853, 533);
    await page.screenshot({ path: path.join(shots, "frame-853x533.png") });
    await sizeContent(application, page, 1280, 800);
    await cancelAnAdd(application, page, proof);
    await expect(page.getByText(note, { exact: true })).toBeVisible();
    // ui-ux review: the strip shares the region's canvas, with no line between them.
    expect(await noteStripSeam(page)).toEqual({
      stripFont: "the shell's",
      followsToken: true,
      stripBackground: "rgb(5, 6, 6)",
      regionBackground: "rgb(5, 6, 6)",
      stripBorders: "0px 0px 0px 0px",
      regionTopBorder: "0px",
    });
    // The strip and the region share the workspace height: nothing below the region is pushed out.
    expect(
      await page
        .locator(workspaceSelector)
        .evaluate((section) => section.scrollHeight - section.clientHeight),
    ).toBe(0);
    await page.screenshot({ path: path.join(shots, "frame-note-strip-1280x800.png") });
    await sizeContent(application, page, 853, 533);
    await page.screenshot({ path: path.join(shots, "frame-note-strip-853x533.png") });
    expect(errors).toEqual([]);
    console.log(`S4a visual review screenshots: ${shots}`);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});
