import { readdir, readFile, rename } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { projectUpgradeDiagnostics } from "@slopstop/protocol";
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
import { replaceHandlers } from "./conversation-window.js";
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

const inkMuted = "rgb(154, 163, 171)";
const noBackground = "rgba(0, 0, 0, 0)";

/**
 * The window's own look and the centre's idle layout, with no Project open and nothing running: the
 * hidden announcer and the empty progress text take no room beside the workspace section.
 */
function windowLook(page: Page) {
  return page.evaluate((workspace) => {
    const root = getComputedStyle(document.documentElement);
    const body = getComputedStyle(document.body);
    const found = (selector: string) => {
      const element = document.querySelector(selector);
      if (element === null) throw new Error(`Nothing matches ${selector}.`);
      return element;
    };
    const main = found("main");
    const section = found(workspace);
    const progress = found("#ws-progress");
    const announcer = found("[data-frame-centre] > p:not(#ws-progress)");
    const box = (element: Element | null) => JSON.stringify(element?.getBoundingClientRect());
    return {
      colourScheme: root.colorScheme,
      firstFont: root.fontFamily.split(",")[0]?.replaceAll('"', ""),
      background: body.backgroundColor,
      colour: body.color,
      overflow: body.overflow,
      mainBackground: getComputedStyle(main).backgroundColor,
      progress: {
        text: progress.textContent,
        background: getComputedStyle(progress).backgroundColor,
        padding: getComputedStyle(progress).padding,
      },
      announcer: [announcer.clientWidth, announcer.clientHeight],
      sectionFillsCentre: box(section) === box(section.parentElement),
    };
  }, workspaceSelector);
}

/** The progress text: what it says, how it looks and how far it is from the window's edges. */
function progressFacts(page: Page) {
  return page.locator("#ws-progress").evaluate((progress) => {
    const style = getComputedStyle(progress);
    const box = progress.getBoundingClientRect();
    return {
      text: progress.textContent,
      colour: style.color,
      fontSize: style.fontSize,
      fromRight: window.innerWidth - box.right,
      fromBottom: window.innerHeight - box.bottom,
    };
  });
}

function workspacePadding(page: Page) {
  return page.locator(workspaceSelector).evaluate((section) => getComputedStyle(section).padding);
}

/** The width of the Projects sidebar's vertical scrollbar. */
function sidebarScrollbar(page: Page) {
  return page.locator('aside[aria-label="Projects"]').evaluate((sidebar: HTMLElement) => {
    const style = getComputedStyle(sidebar);
    const borders =
      Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.borderRightWidth);
    return sidebar.offsetWidth - sidebar.clientWidth - borders;
  });
}

type Stop = Readonly<{
  name: string;
  /** Whether its content is higher than its box. */
  scrolls: boolean;
  outline: Readonly<{ style: string; width: string; colour: string; offset: string }>;
}>;

/** More presses than any window of these journeys has stops. */
const mostStops = 60;

/**
 * Reads the element that has focus once the frame has settled, and marks it with its place in
 * `data-stop`; `null` for one already marked.
 */
function readStop(page: Page, place: number): Promise<Stop | null> {
  return page.evaluate(async (mark) => {
    for (let frame = 0; frame < 2; frame += 1)
      await new Promise((settled) => requestAnimationFrame(settled));
    const element = document.activeElement;
    if (!(element instanceof HTMLElement)) throw new Error("Nothing has focus.");
    if (element.dataset["stop"] !== undefined) return null;
    element.dataset["stop"] = String(mark);
    const words = element instanceof HTMLButtonElement ? element.textContent : "";
    const style = getComputedStyle(element);
    return {
      name: `${element.tagName.toLowerCase()} ${element.ariaLabel ?? words}`.trim(),
      scrolls: element.scrollHeight > element.clientHeight,
      outline: {
        style: style.outlineStyle,
        width: style.outlineWidth,
        colour: style.outlineColor,
        offset: style.outlineOffset,
      },
    };
  }, place);
}

/** Presses Tab from the page's first stop until a stop repeats, and reads each stop. */
async function tabStops(page: Page): Promise<Stop[]> {
  await page.locator("#skip-to-attention").focus();
  const stops: Stop[] = [];
  for (let press = 0; press < mostStops; press += 1) {
    const stop = await readStop(page, press);
    if (stop === null) return stops;
    stops.push(stop);
    await page.keyboard.press("Tab");
  }
  throw new Error(
    `no stop repeated in ${mostStops} presses: ${stops.map((stop) => stop.name).join(", ")}`,
  );
}

const namesOf = (stops: readonly Stop[]) => stops.map((stop) => stop.name);
const automaticOutlines = (stops: readonly Stop[]) =>
  namesOf(stops.filter((stop) => stop.outline.style === "auto"));

/** The window-wide focus line: frost, drawn inside the edge where the window cannot cut it. */
const focusLine = { style: "solid", width: "2px", colour: "rgb(156, 201, 224)", offset: "-2px" };

/**
 * Requires a workspace section whose content is higher than its box, so it scrolls; then walks every
 * stop, requires the section among them and reads its focus line.
 */
async function expectSectionStop(page: Page) {
  const tooHigh = await page
    .locator(workspaceSelector)
    .evaluate((section) => section.scrollHeight > section.clientHeight);
  expect(tooHigh, "the section does not scroll").toBe(true);
  const stops = await tabStops(page);
  const section = stops.find((stop) => stop.name === "section Project workspace");
  expect(section, `the section is not a Tab stop: ${namesOf(stops).join(", ")}`).toBeDefined();
  expect(section?.scrolls, "the section no longer scrolls once it has focus").toBe(true);
  expect.soft(section?.outline).toEqual(focusLine);
  expect.soft(automaticOutlines(stops)).toEqual([]);
}

/** The computed look of the centre's note or error line. */
function noticeLook(notice: Locator) {
  return notice.evaluate((element) => {
    const style = getComputedStyle(element);
    const icon = element.querySelector("svg");
    return {
      background: style.backgroundColor,
      radius: style.borderRadius,
      borders: style.borderWidth,
      colour: style.color,
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      iconColour: icon === null ? "no icon" : getComputedStyle(icon).color,
    };
  });
}

/** The list notice's text, which the note and the error line share. */
const noticeText = {
  radius: "12px",
  borders: "0px",
  colour: inkMuted,
  fontSize: "12px",
  lineHeight: "16px",
};

/** Whether each side of an element has a border that is drawn. */
const hasVisibleBorder = (notice: Locator) =>
  notice.evaluate((element) => {
    const style = getComputedStyle(element);
    return ["top", "right", "bottom", "left"].every(
      (side) =>
        style.getPropertyValue(`border-${side}-style`) !== "none" &&
        Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0,
    );
  });

/** Whether each line of a notice's text is inside its box, and whether the section scrolls sideways. */
function longCodeFacts(notice: Locator) {
  return notice.evaluate((element, workspace) => {
    const section = element.closest(workspace);
    const box = element.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(element);
    return {
      textInside: [...text.getClientRects()].every(
        (line) => line.left >= box.left && line.right <= box.right,
      ),
      sectionScrollsSideways: section === null || section.scrollWidth > section.clientWidth,
    };
  }, workspaceSelector);
}

const centreNote = (page: Page) =>
  page.locator(workspaceSelector).getByRole("status").filter({ hasText: "Cancelled." });
const centreError = (page: Page) => page.locator(workspaceSelector).getByRole("alert");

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

/** Takes away the record that a seeded Project's add finished, as an add that was interrupted. */
function interruptAdd(userData: string, projectId: string) {
  const database = new DatabaseSync(path.join(userData, "storage", "application.db"));
  try {
    const { changes } = database
      .prepare(
        "DELETE FROM registration_publications WHERE json_extract(result_json, '$.projectId') = ?",
      )
      .run(projectId);
    expect(Number(changes)).toBe(1);
  } finally {
    database.close();
  }
}

test("gives the whole window the theme tokens", async () => {
  test.setTimeout(240_000);
  const proof = await temporaryRoot("sp-s2-scroll-");
  const seeded = path.join(proof, "user-data");
  const [interrupted] = await seedProjectsNamed(seeded, manyProjects);
  if (interrupted === undefined) throw new Error("Seeded Projects missing");
  interruptAdd(seeded, interrupted.projectId);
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
    await rail.getByRole("button", { name: "Attention", exact: true }).hover();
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

/** The window at 1280 by 800 with its Projects listed, so the next press is taken. */
async function projectsListed(application: ElectronApplication, page: Page) {
  await sizeContent(application, page, 1280, 800);
  await expect(
    page.getByRole("button", { name: "Open Project repository-a", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh", exact: true })).toBeEnabled();
}

test("LO-B1: gives the window Ragnarok's own look and keeps the centre's layout", async () => {
  test.setTimeout(240_000);
  const seed = await temporaryRoot("sp-s7-look-");
  const seeded = path.join(seed, "user-data");
  const [first] = await seedProjectsNamed(seeded, manyProjects);
  if (first === undefined) throw new Error("Seeded Projects missing");
  const { application, page, errors, proof, userData } = await launch(seeded);
  try {
    await projectsListed(application, page);
    expect.soft(await windowLook(page)).toEqual({
      colourScheme: "dark",
      firstFont: "Red Hat Text",
      background: "rgb(5, 6, 6)",
      colour: "rgb(236, 239, 241)",
      overflow: "hidden",
      mainBackground: noBackground,
      progress: { text: "", background: noBackground, padding: "0px" },
      announcer: [1, 1],
      sectionFillsCentre: true,
    });
    expect.soft(await workspacePadding(page)).toBe("32px");
    await sizeContent(application, page, 700, 800);
    expect.soft(await workspacePadding(page)).toBe("16px");
    await sizeContent(application, page, 640, 480);
    expect.soft(await sidebarScrollbar(page)).toBe(10);

    await openReadWrite(application, page);
    for (const width of [1280, 700]) {
      await sizeContent(application, page, width, 800);
      expect.soft(await workspacePadding(page)).toBe("0px");
      expect.soft((await regionGeometry(page)).fills).toBe(true);
    }

    await sizeContent(application, page, 1280, 800);
    await page.getByRole("button", { name: "Open Project repository-b", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Project repository-b", exact: true }),
    ).toBeVisible();
    await rename(
      path.join(userData, "storage", "projects", first.projectId, first.generationId, "runtime.db"),
      path.join(proof, "held-runtime.db"),
    );
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const safeProject = page.getByRole("button", {
      name: "Open Project repository-a",
      exact: true,
    });
    await expect(safeProject).toContainText("Some saved data is missing. Open it to see why.");
    await safeProject.click();
    await expect(page.getByText("Writes unavailable", { exact: false })).toBeVisible();
    expect.soft(await workspacePadding(page)).toBe("32px");

    await replaceHandlers(application, [
      { channel: "projects:activate", answers: ["hang"] },
      { channel: "projects:switch", answers: ["hang"] },
    ]);
    await page.getByRole("button", { name: "Open Project repository-b", exact: true }).click();
    await expect(page.locator("#ws-progress")).not.toBeEmpty();
    expect.soft(await progressFacts(page)).toEqual({
      text: "Opening Project…",
      colour: inkMuted,
      fontSize: "14px",
      fromRight: 32,
      fromBottom: 16,
    });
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

test("LO-B1: draws a line of its own at every Tab stop with a Project open", async () => {
  test.setTimeout(150_000);
  const { application, page, errors, userData } = await seededLaunch();
  try {
    await openReadWrite(application, page);
    const stops = await tabStops(page);
    const rail = page.getByRole("navigation", { name: "Activity" });
    for (const stop of [
      rail.getByRole("button", { name: "Projects", exact: true }),
      rail.getByRole("button", { name: "Attention", exact: true }),
      page.getByRole("button", { name: "Refresh", exact: true }),
      page.getByRole("textbox", { name: "Message" }),
    ])
      await expect.soft(stop).toHaveAttribute("data-stop");
    expect.soft(automaticOutlines(stops)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

test("LO-B1: draws the focus line on the workspace section when it scrolls", async () => {
  test.setTimeout(150_000);
  const { application, page, errors, proof, userData } = await seededLaunch();
  try {
    await projectsListed(application, page);
    await cancelAnAdd(application, page, proof);
    await setZoom(application, page, { factor: 2, width: 1280, height: 800 });
    await expectSectionStop(page);
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

test("LO-B1: draws the focus line on the workspace section below a stacked sidebar", async () => {
  test.setTimeout(150_000);
  const { application, page, errors, userData } = await seededLaunch();
  try {
    await projectsListed(application, page);
    await page
      .getByRole("navigation", { name: "Activity" })
      .getByRole("button", { name: "Attention", exact: true })
      .click();
    await sizeContent(application, page, 640, 480);
    await setZoom(application, page, { factor: 2, width: 640, height: 480 });
    await expect(page.locator('aside[aria-label="Attention"]')).toBeVisible();
    await expectSectionStop(page);
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

test("LO-B2: draws the note as the list's notices", async () => {
  test.setTimeout(150_000);
  const { application, page, errors, proof, userData } = await seededLaunch();
  try {
    await projectsListed(application, page);
    await cancelAnAdd(application, page, proof);
    const notice = centreNote(page);
    expect
      .soft(await noticeLook(notice))
      .toMatchObject({ background: "rgb(16, 18, 20)", ...noticeText });
    await page.emulateMedia({ forcedColors: "active" });
    expect.soft(await hasVisibleBorder(notice), "the note's border").toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

test("LO-B2: draws the error line as the list's notices, below a note", async () => {
  test.setTimeout(150_000);
  const { application, page, errors, proof, userData, projects } = await seededLaunch();
  const unavailable = {
    status: "unavailable",
    diagnostic: {
      code: "PROJECT_STORAGE_UNAVAILABLE",
      message: "Storage is unavailable.",
      retryable: true,
    },
  };
  try {
    await openReadWrite(application, page);
    await cancelAnAdd(application, page, proof);
    const target = { ...unavailable, request: { projectId: projects[1].projectId } };
    await replaceHandlers(application, [
      { channel: "projects:activate", answers: [unavailable] },
      {
        channel: "projects:switch",
        answers: [{ status: "target-result", sourceReleased: false, target }],
      },
    ]);
    await page.getByRole("button", { name: "Open Project repository-b", exact: true }).click();
    const error = centreError(page);
    await expect(error).toHaveText("PROJECT_STORAGE_UNAVAILABLE: Storage is unavailable.");
    await expect(page.locator(regionSelector)).toBeVisible();
    const strip = await centreNote(page).evaluate((element) => {
      const below = element.nextElementSibling;
      return {
        padding: element.parentElement && getComputedStyle(element.parentElement).padding,
        errorIsNext: below?.getAttribute("role") === "alert",
        gap: (below?.getBoundingClientRect().top ?? 0) - element.getBoundingClientRect().bottom,
      };
    });
    expect.soft(strip).toMatchObject({ padding: "32px 32px 0px", errorIsNext: true });
    expect.soft(strip.gap).toBeGreaterThanOrEqual(8);

    // A reload leaves no Project open, so the same answer comes from the first open.
    await page.reload();
    await projectsListed(application, page);
    await page.getByRole("button", { name: "Open Project repository-a", exact: true }).click();
    await expect(error).toHaveText("PROJECT_STORAGE_UNAVAILABLE: Storage is unavailable.");
    await expect(
      page.getByRole("heading", { name: "Choose a Project", exact: true }),
    ).toBeVisible();
    expect.soft(await noticeLook(error)).toEqual({
      background: "rgb(42, 21, 19)",
      ...noticeText,
      iconColour: "rgb(229, 118, 106)",
    });
    await page.emulateMedia({ forcedColors: "active" });
    expect.soft(await hasVisibleBorder(error), "the error line's border").toBe(true);
    await page.emulateMedia({ forcedColors: "none" });
    await sizeContent(application, page, 640, 480);
    await setZoom(application, page, { factor: 2, width: 640, height: 480 });
    expect
      .soft(await longCodeFacts(error))
      .toEqual({ textInside: true, sectionScrollsSideways: false });
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

/** One database's answer in a safe-mode opening; a state other than healthy has a code and a reason. */
const health = (status: string, code?: string, message?: string) =>
  code === undefined ? { status } : { status, diagnostic: { code, message } };

/** Five safe-mode openings that between them show all nine database states (SF-B1). */
const safeModeOpenings = [
  {
    canonical: health(
      "migration-required",
      "DATABASE_MIGRATION_REQUIRED",
      "Database migration is required.",
    ),
    runtime: health("healthy"),
  },
  {
    canonical: health(
      "recovery-required",
      "DATABASE_RECOVERY_REQUIRED",
      "Database recovery is required.",
    ),
    runtime: health("missing", "DATABASE_MISSING", "The database file is missing."),
  },
  {
    canonical: health("corrupt", "DATABASE_CORRUPT", "The database file is corrupt."),
    runtime: health(
      "identity-conflict",
      "DATABASE_IDENTITY_CONFLICT",
      "The database belongs to another Project.",
    ),
  },
  {
    canonical: health(
      "unsupported-newer",
      "DATABASE_UNSUPPORTED_NEWER",
      "The database was written by a newer version.",
    ),
    runtime: health("unavailable", "DATABASE_UNAVAILABLE", "The database could not be opened."),
  },
  {
    canonical: health("broken", "DATABASE_BROKEN", "The database check failed."),
    runtime: health(
      "unsupported-newer",
      "DATABASE_UNSUPPORTED_NEWER",
      "The database was written by a newer version.",
    ),
  },
];

const noStorageIdentity = {
  storageId: null,
  generationId: null,
  canonicalDatabaseLineageId: null,
  runtimeDatabaseLineageId: null,
};

/** A state as the card writes it: words, first letter capital. */
const stateWord = (status: string) => {
  const words = status.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

type WindowSize = Readonly<{ width: number; height: number }>;

/** Moves the window from one content size to another, then zooms it. */
async function showAt(
  application: ElectronApplication,
  page: Page,
  from: WindowSize,
  to: WindowSize & Readonly<{ factor: number }>,
) {
  await setZoom(application, page, { factor: 1, ...from });
  await sizeContent(application, page, to.width, to.height);
  await setZoom(application, page, to);
}

/** Each text of each database line that is cut, or that lies outside its line's padding box. */
function cutTexts(card: Locator) {
  return card.locator("ul > li").evaluateAll((lines) =>
    lines.flatMap((line) => {
      const box = line.getBoundingClientRect();
      const style = getComputedStyle(line);
      const left = box.left + Number.parseFloat(style.paddingLeft);
      const right = box.right - Number.parseFloat(style.paddingRight);
      const database = line.firstElementChild?.textContent ?? "";
      return [...line.children].flatMap((part) => {
        const text = part.getBoundingClientRect();
        const overflows = part.scrollWidth > part.clientWidth;
        const outside = text.left < left - 0.5 || text.right > right + 0.5;
        if (!overflows && !outside) return [];
        const edges = `${Math.round(text.left)}-${Math.round(text.right)} in ${Math.round(left)}-${Math.round(right)}`;
        return [
          `${database}: "${part.textContent}" (${edges}, scroll ${part.scrollWidth}/${part.clientWidth})`,
        ];
      });
    }),
  );
}

test("SF-B1: fits every text of each database line of the safe-mode card at 100% and 200%", async () => {
  test.setTimeout(300_000);
  const { application, page, errors, userData } = await seededLaunch();
  const sidebar = page.locator('aside[aria-label="Projects"]');
  const cut: string[] = [];
  try {
    await replaceHandlers(application, [
      {
        channel: "projects:activate",
        answers: safeModeOpenings.map(({ canonical, runtime }) => ({
          status: "safe-mode",
          identity: noStorageIdentity,
          canonicalHealth: canonical,
          runtimeHealth: runtime,
        })),
      },
      {
        // The first opening starts an update by itself. A failed one keeps its card and does not
        // activate again, so each opening still takes one activation answer.
        channel: "projects:upgrade",
        answers: [{ status: "broken", diagnostic: projectUpgradeDiagnostics.storageBroken }],
      },
    ]);
    await projectsListed(application, page);
    let current: WindowSize = { width: 1280, height: 800 };
    for (const { canonical, runtime } of safeModeOpenings) {
      const opening = `${canonical.status} / ${runtime.status}`;
      // A reload leaves no Project open, so each opening is a first open, answered in turn.
      await setZoom(application, page, { factor: 1, ...current });
      await page.reload();
      await projectsListed(application, page);
      current = { width: 1280, height: 800 };
      await page.getByRole("button", { name: "Open Project repository-a", exact: true }).click();
      const card = page.getByRole("region", { name: "Writes unavailable" });
      const lines = card.locator("ul > li");
      const words = [stateWord(canonical.status), stateWord(runtime.status)];
      await expect(lines).toContainText(words);
      if (canonical.status === "migration-required") {
        await expect(card.getByRole("alert")).toContainText("could not be updated");
        await expect(card).not.toContainText("Updating Project…");
      }
      for (const size of [
        { width: 1280, height: 800 },
        { width: 640, height: 480 },
      ])
        for (const factor of [1, 2]) {
          await showAt(application, page, current, { ...size, factor });
          current = size;
          // With a Project in view, the sidebar closes by itself when the window becomes narrow.
          if (size.width / factor < 860) await expect(sidebar).toHaveCount(0);
          await expect(lines).toContainText(words);
          await expect(lines).toHaveCount(2);
          const place = `${opening} at ${size.width}x${size.height} ${factor * 100}%`;
          cut.push(...(await cutTexts(card)).map((text) => `${place}: ${text}`));
        }
    }
    expect(cut).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await application.close();
  }
  await expectNoHarnessRequestFailure(userData);
});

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
