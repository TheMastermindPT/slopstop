import {
  type CanonicalProjectActivationResult,
  CanonicalProjectActivationResultSchema,
  CanonicalProjectSwitchResultSchema,
  decodeStrict,
  type HarnessStatus,
  ProjectIdSchema,
  type ProjectListResult,
  ProjectListResultSchema,
  type RepositoryChoiceResult,
} from "@slopstop/protocol";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SlopStopApi } from "../shared/desktop-api.js";
import { registrationApi } from "./add-repository/registration-fake.js";
import { App } from "./app.js";
import { exposeApi, readyApi, readyStatus } from "./test-api.js";

const alphaId = "11111111-1111-4111-8111-111111111111";
const betaId = "22222222-2222-4222-8222-222222222222";
const oldId = "33333333-3333-4333-8333-333333333333";
const beta = decodeStrict(ProjectIdSchema, betaId);
const projectIds: Readonly<Record<string, string>> = {
  alpha: alphaId,
  beta: betaId,
  "old-db": oldId,
};

function listOf(...names: string[]): ProjectListResult {
  return decodeStrict(ProjectListResultSchema, {
    status: "listed",
    projects: names.map((name) => {
      const id = projectIds[name];
      return {
        registration: "registered",
        projectId: id,
        name,
        repositoryBindingId: id,
        workspaceId: id,
        access: "not-assessed",
        repositoryLocation: { status: "present" },
        storage: { status: "healthy", storageId: id, generationId: id },
      };
    }),
    hiddenCount: 0,
  });
}

function active(projectId: string): CanonicalProjectActivationResult {
  return decodeStrict(CanonicalProjectActivationResultSchema, {
    status: "active",
    request: { projectId },
    access: "read-write",
    activationId: `a${projectId.slice(1)}`,
    writerGeneration: 1,
  });
}

/** An activation that cannot be written and that no update can help. */
function safeMode(projectId: string): CanonicalProjectActivationResult {
  return decodeStrict(CanonicalProjectActivationResultSchema, {
    status: "safe-mode",
    request: { projectId },
    identity: {
      storageId: null,
      generationId: null,
      canonicalDatabaseLineageId: null,
      runtimeDatabaseLineageId: null,
    },
    canonicalHealth: {
      status: "recovery-required",
      diagnostic: { code: "DATABASE_RECOVERY_REQUIRED", message: "Recovery required." },
    },
    runtimeHealth: { status: "healthy" },
  });
}

/** A pending answer the test releases inside `act`. */
function gate<Value>() {
  let resolve: (value: Value) => void = () => {};
  const promise = new Promise<Value>((settle) => {
    resolve = settle;
  });
  return { promise, release: (value: Value) => act(async () => resolve(value)) };
}

const wide = 1280;
const narrow = 853;

/** The width the page answers with, and who asked to be told of a change. */
const page = { width: wide, listeners: new Set<() => void>() };
const ownMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");

/** The page's width query, answered from `page.width`; any other query has no match. */
function answerWidth() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (media: string) => ({
      media,
      get matches() {
        const limit = /^\(width < (\d+)px\)$/.exec(media)?.[1];
        return limit !== undefined && page.width < Number(limit);
      },
      addEventListener: (_type: string, listener: () => void) => page.listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => page.listeners.delete(listener),
    }),
  });
}

/** Changes the window's width and tells the page. */
const resize = (width: number) =>
  act(async () => {
    page.width = width;
    for (const listener of [...page.listeners]) listener();
  });

beforeEach(() => {
  page.width = wide;
  page.listeners.clear();
  answerWidth();
});

// The renderer's unit files share one page: it gets its own answer back.
afterEach(() => {
  if (ownMatchMedia === undefined) Reflect.deleteProperty(window, "matchMedia");
  else Object.defineProperty(window, "matchMedia", ownMatchMedia);
});

/** Renders the app at `width` with its list read; `say` gives a later harness status. */
async function renderAt(width: number, overrides: Partial<SlopStopApi> = {}) {
  page.width = width;
  const listProjects = vi.fn(async () => listOf("alpha", "beta"));
  const activateProject = vi.fn<SlopStopApi["activateProject"]>(async ({ projectId }) =>
    active(projectId),
  );
  let tell: (status: HarnessStatus) => void = () => {};
  exposeApi(
    readyApi({
      listProjects,
      activateProject,
      subscribeHarnessStatus: (listener) => {
        tell = listener;
        return () => {};
      },
      ...overrides,
    }),
  );
  const view = render(<App />);
  await screen.findByRole("button", { name: "Open Project alpha" });
  return {
    ...view,
    user: userEvent.setup(),
    listProjects,
    activateProject,
    say: (status: HarnessStatus) => act(async () => tell(status)),
  };
}

type Rendered = Awaited<ReturnType<typeof renderAt>>;

const heading = (name: string) => screen.findByRole("heading", { level: 2, name });
const sidebar = (name = "Projects") => screen.getByRole("complementary", { name });
const sidebars = () =>
  screen.queryAllByRole("complementary").map((aside) => aside.getAttribute("aria-label"));
const rail = (name: "Projects" | "Attention") =>
  within(screen.getByRole("navigation", { name: "Activity" })).getByRole("button", { name });
const control = (name: string) => screen.getByRole("button", { name });
const mark = () => document.querySelector("[data-sidebar]")?.getAttribute("data-sidebar");
const dimmed = () => document.querySelector("[data-frame-dim]");
const shown = (name: "Projects" | "Attention") => rail(name).getAttribute("aria-expanded");
const focused = () => document.activeElement;

const closed = { sidebars: [], mark: "closed", dimmed: false };
const overlay = { sidebars: ["Projects"], mark: "overlay", dimmed: true };
const inColumn = { sidebars: ["Projects"], mark: undefined, dimmed: false };
/** Which sidebar is in the page, and where the frame says it is. */
const place = () => ({ sidebars: sidebars(), mark: mark(), dimmed: dimmed() !== null });

/** The conversation is read and its message box took focus, so no later focus is its own. */
const messageReady = async () => {
  const box = await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(focused()).toBe(box));
  return box;
};

/** A wide window with "alpha" open read-write. */
async function openedWide(overrides?: Partial<SlopStopApi>) {
  const rendered = await renderAt(wide, overrides);
  await rendered.user.click(control("Open Project alpha"));
  await messageReady();
  return rendered;
}

/** A narrow window with "alpha" open read-write and its sidebar closed. */
async function openedNarrow(overrides?: Partial<SlopStopApi>): Promise<Rendered> {
  const rendered = await openedWide(overrides);
  await resize(narrow);
  expect(place()).toEqual(closed);
  return rendered;
}

describe("a narrow window with a Project in view", () => {
  it("NW-B1: has no sidebar, and the rail says so", async () => {
    const { listProjects } = await openedWide();
    await resize(narrow);
    expect(place()).toEqual(closed);
    expect(rail("Projects").getAttribute("aria-pressed")).toBe("true");
    expect(shown("Projects")).toBe("false");
    expect(rail("Attention").getAttribute("aria-pressed")).toBe("false");
    expect(shown("Attention")).toBeNull();
    expect(await heading("Project alpha")).toBeTruthy();
    expect(listProjects).toHaveBeenCalledTimes(1);
  });

  it("NW-B1: F6 from the rail skips the closed sidebar", async () => {
    const { user } = await openedNarrow();
    act(() => rail("Projects").focus());
    await user.keyboard("{F6}");
    expect(focused()).toBe(await heading("Project alpha"));
  });

  it("NW-B1: hands the focus the sidebar held to the rail", async () => {
    await openedWide();
    act(() => control("Refresh").focus());
    await resize(narrow);
    expect(focused()).toBe(rail("Projects"));
  });

  it("NW-B1: leaves focus elsewhere where it is", async () => {
    await openedWide();
    const box = screen.getByRole("textbox", { name: "Message" });
    act(() => box.focus());
    await resize(narrow);
    expect(place()).toEqual(closed);
    expect(focused()).toBe(box);
  });

  it("NW-B1: gives the sidebar back where it was scrolled when the window is wide again", async () => {
    await openedWide();
    sidebar().scrollTop = 120;
    await resize(narrow);
    expect(place()).toEqual(closed);
    await resize(wide);
    expect(place()).toEqual(inColumn);
    expect(sidebar().scrollTop).toBe(120);
    expect([shown("Projects"), shown("Attention")]).toEqual([null, null]);
  });

  it("NW-B1: closes for a Project in safe mode too", async () => {
    const { user } = await renderAt(wide, {
      listProjects: async () => listOf("alpha", "old-db"),
      activateProject: async ({ projectId }) => safeMode(projectId),
    });
    await user.click(control("Open Project old-db"));
    await heading("Project old-db");
    await resize(narrow);
    expect(place()).toEqual(closed);
  });

  it("NW-B1: closes while an open is waiting", async () => {
    const activation = gate<CanonicalProjectActivationResult>();
    const { user } = await renderAt(wide, { activateProject: () => activation.promise });
    await user.click(control("Open Project alpha"));
    await resize(narrow);
    await activation.release(active(alphaId));
    await heading("Project alpha");
    expect(place()).toEqual(closed);
  });

  it("NW-B1: changes nothing in a wide window", async () => {
    await renderAt(wide);
    expect(place()).toEqual(inColumn);
    expect([shown("Projects"), shown("Attention")]).toEqual([null, null]);
  });

  it("NW-B1: reads a page with no media queries as wide, asked again at each mount", async () => {
    const { unmount } = await renderAt(narrow);
    expect(mark()).toBe("overlay");
    unmount();
    Object.defineProperty(window, "matchMedia", { configurable: true, value: undefined });
    await renderAt(narrow);
    expect(place()).toEqual(inColumn);
  });
});

const crashed: HarnessStatus = {
  state: "crashed",
  attempt: 1,
  canRetry: true,
  diagnostic: { code: "HARNESS_PROCESS_EXITED", message: "The harness process ended." },
};
const readyAgain: HarnessStatus = { ...readyStatus, attempt: 2 };
/** Whether focus is inside the sidebar `name`. */
const focusIn = (name: string) => sidebar(name).contains(focused());

describe("a narrow window with no Project in view", () => {
  it("NW-B2: starts with the sidebar open over the centre", async () => {
    await renderAt(narrow);
    expect(place()).toEqual(overlay);
    expect(dimmed()?.getAttribute("aria-hidden")).toBe("true");
    expect(control("Open Project alpha")).toBeTruthy();
    expect(shown("Projects")).toBe("true");
    expect(await heading("Choose a Project")).toBeTruthy();
  });

  it("NW-B2: keeps the sidebar and its focus when the window becomes narrow", async () => {
    await renderAt(wide);
    const refresh = control("Refresh");
    act(() => refresh.focus());
    await resize(narrow);
    expect(place()).toEqual(overlay);
    expect(focused()).toBe(refresh);
  });

  it("NW-B2: opens for a connection that stops, without taking focus", async () => {
    const { say } = await openedNarrow();
    act(() => screen.getByRole("textbox", { name: "Message" }).focus());
    await say(crashed);
    expect(place()).toEqual(overlay);
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(focusIn("Projects")).toBe(false);
  });

  it("NW-B2: leaves focus on the rail when a connection stops", async () => {
    const { say } = await openedNarrow();
    act(() => rail("Projects").focus());
    await say(crashed);
    expect(place()).toEqual(overlay);
    expect(focused()).toBe(rail("Projects"));
  });

  it("NW-B2: takes the focus the leaving strip hands to the centre", async () => {
    const { user, say } = await renderAt(narrow);
    await say(crashed);
    await user.click(control("Retry harness"));
    expect(focused()?.textContent).toBe("Retrying harness");
    await say(readyAgain);
    await screen.findByRole("button", { name: "Open Project alpha" });
    expect(place()).toEqual(overlay);
    expect(focused()).toBe(await heading("Projects"));
  });
});

/** A narrow window with "alpha" open and its sidebar opened from the rail. */
async function reopenedNarrow(overrides?: Partial<SlopStopApi>) {
  const rendered = await openedNarrow(overrides);
  await rendered.user.click(rail("Projects"));
  expect(place()).toEqual(overlay);
  return rendered;
}

const attentionOverlay = { ...overlay, sidebars: ["Attention"] };

describe("the rail in a narrow window", () => {
  it("NW-B3: opens and closes the current sidebar", async () => {
    const { user, listProjects } = await openedNarrow();
    await user.click(rail("Projects"));
    expect(place()).toEqual(overlay);
    expect(focused()).toBe(await heading("Projects"));
    expect(shown("Projects")).toBe("true");
    await user.click(rail("Projects"));
    expect(place()).toEqual(closed);
    expect(focused()).toBe(rail("Projects"));
    expect(shown("Projects")).toBe("false");
    expect(listProjects).toHaveBeenCalledTimes(1);
  });

  it("NW-B3: opens the other destination's sidebar", async () => {
    const { user } = await openedNarrow();
    await user.click(rail("Attention"));
    expect(place()).toEqual(attentionOverlay);
    expect(focused()).toBe(await heading("Attention"));
    expect(rail("Attention").getAttribute("aria-pressed")).toBe("true");
    expect([shown("Projects"), shown("Attention")]).toEqual([null, "true"]);
  });

  it("NW-B3: replaces an open sidebar with the other destination's", async () => {
    const { user } = await reopenedNarrow();
    await user.click(rail("Attention"));
    expect(place()).toEqual(attentionOverlay);
    expect(focused()).toBe(await heading("Attention"));
  });

  it.each([
    { name: "Project alpha", opens: overlay, title: "Projects" },
    { name: "Skip to Attention", opens: attentionOverlay, title: "Attention" },
  ])("NW-B3: $name opens its sidebar, and never closes it", async ({ name, opens, title }) => {
    const { user } = await openedNarrow();
    await user.click(control(name));
    expect(place()).toEqual(opens);
    expect(focused()).toBe(await heading(title));
    await user.click(control(name));
    expect(place()).toEqual(opens);
    expect(focused()).toBe(await heading(title));
  });

  it.each(["Projects", "Attention"] as const)(
    "NW-B3: keeps the current sidebar of a wide window: %s",
    async (name) => {
      const { user } = await renderAt(wide);
      await user.click(rail(name));
      await user.click(rail(name));
      expect(place()).toEqual({ ...inColumn, sidebars: [name] });
      expect(focused()).toBe(await heading(name));
      expect([shown("Projects"), shown("Attention")]).toEqual([null, null]);
    },
  );

  it("NW-B2: asks the start rule again when the window becomes narrow again", async () => {
    const { user } = await renderAt(narrow);
    await user.click(rail("Projects"));
    expect(place()).toEqual(closed);
    await resize(wide);
    await resize(narrow);
    expect(place()).toEqual(overlay);
  });
});

/** Focuses `from`, then presses Tab (Shift+Tab, `back`) until `until` has focus. */
async function tabTo(
  user: Rendered["user"],
  from: HTMLElement,
  until: HTMLElement,
  back = false,
): Promise<void> {
  act(() => from.focus());
  for (let press = 0; press < 20 && focused() !== until; press += 1)
    await user.tab({ shift: back });
  expect(focused()).toBe(until);
}

const pressDimmed = async (user: Rendered["user"]) => {
  const area = dimmed();
  if (area === null) throw new Error("The dimmed area is not in the page.");
  await user.click(area);
};

describe("closing an overlay sidebar", () => {
  it("NW-B4: closes on Esc and hands the focus it held to the rail", async () => {
    const { user } = await renderAt(narrow);
    act(() => control("Refresh").focus());
    await user.keyboard("{Escape}");
    expect(place()).toEqual(closed);
    expect(focused()).toBe(rail("Projects"));
    expect(shown("Projects")).toBe("false");
  });

  it.each(["Refresh", "the page's body"])(
    "NW-B4: closes on a press on the dimmed centre, with focus on %s",
    async (from) => {
      const registerProject = vi.fn(async () => ({ status: "trust-recorded" as const }));
      const { user, listProjects, activateProject } = await renderAt(narrow, { registerProject });
      if (from === "Refresh") act(() => control(from).focus());
      else expect(focused()).toBe(document.body);
      await pressDimmed(user);
      expect(place()).toEqual(closed);
      expect(focused()).toBe(rail("Projects"));
      expect(listProjects).toHaveBeenCalledTimes(1);
      expect(activateProject).not.toHaveBeenCalled();
      expect(registerProject).not.toHaveBeenCalled();
    },
  );

  it("NW-B4: closes when F6 moves focus into the centre", async () => {
    const { user } = await renderAt(narrow);
    const projects = await heading("Projects");
    act(() => projects.focus());
    await user.keyboard("{F6}");
    expect(focused()).toBe(await heading("Choose a Project"));
    expect(place()).toEqual(closed);
  });

  it("NW-B4: closes when Tab leaves its last control for the centre", async () => {
    const { user } = await reopenedNarrow();
    const last = within(sidebar()).getAllByRole("button").at(-1);
    if (last === undefined) throw new Error("The sidebar has no control.");
    act(() => last.focus());
    await user.tab();
    expect(focused()).toBe(screen.getByRole("textbox", { name: "Message" }));
    expect(place()).toEqual(closed);
  });

  it("NW-B4: stays while focus is on the strip", async () => {
    const { user, say } = await renderAt(narrow);
    await say(crashed);
    await tabTo(user, control("Refresh"), control("Retry harness"), true);
    expect(place()).toEqual(overlay);
  });

  it("NW-B4: stays while focus is on the title bar", async () => {
    await reopenedNarrow();
    act(() => control("Project alpha").focus());
    expect(place()).toEqual(overlay);
  });

  it("NW-B4: leaves focus on the rail when Esc closes it", async () => {
    const { user } = await renderAt(narrow);
    act(() => rail("Attention").focus());
    await user.keyboard("{Escape}");
    expect(place()).toEqual(closed);
    expect(focused()).toBe(rail("Attention"));
  });

  it("NW-B4: leaves Esc alone while it is closed", async () => {
    await openedNarrow();
    const box = screen.getByRole("textbox", { name: "Message" });
    const key = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => void box.dispatchEvent(key));
    expect(key.defaultPrevented).toBe(false);
    expect(place()).toEqual(closed);
    expect(focused()).toBe(box);
  });

  it("NW-B4: closes nothing in a wide window", async () => {
    const { user } = await renderAt(wide);
    act(() => control("Refresh").focus());
    await user.keyboard("{Escape}");
    expect(focused()).toBe(control("Refresh"));
    await user.click(await heading("Choose a Project"));
    expect(place()).toEqual(inColumn);
  });

  it("NW-B2: opens again for an attempt that is not ready yet", async () => {
    const { user, say } = await openedNarrow();
    await say(crashed);
    await user.keyboard("{Escape}");
    expect(place()).toEqual(closed);
    await say({ ...crashed, attempt: 2 });
    expect(place()).toEqual(overlay);
  });

  it("NW-B2: opens again for a new connection, with the list's own notice", async () => {
    const { user, say, listProjects } = await openedNarrow();
    await say(crashed);
    await user.keyboard("{Escape}");
    expect(place()).toEqual(closed);
    listProjects.mockResolvedValue({ status: "broken", code: "REGISTRY_CORRUPT" });
    await say(readyAgain);
    expect(place()).toEqual(overlay);
    expect(within(sidebar()).getByText(/REGISTRY_CORRUPT/)).toBeTruthy();
  });
});

const unavailable = (projectId: string, message: string) =>
  decodeStrict(CanonicalProjectActivationResultSchema, {
    status: "unavailable",
    request: { projectId },
    diagnostic: { code: "PROJECT_STORAGE_UNAVAILABLE", message, retryable: true },
  });

describe("opening a Project from an overlay sidebar", () => {
  it("NW-B5: closes the sidebar at once and moves focus to the work area's heading", async () => {
    const activation = gate<CanonicalProjectActivationResult>();
    const { user } = await renderAt(narrow, { activateProject: () => activation.promise });
    await user.click(control("Open Project alpha"));
    expect(place()).toEqual(closed);
    expect(focused()).toBe(await heading("Choose a Project"));
    expect(document.getElementById("ws-progress")?.textContent).toBe("Opening Project…");
    expect(shown("Projects")).toBe("false");
    await activation.release(active(alphaId));
    expect(await heading("Project alpha")).toBeTruthy();
    expect(place()).toEqual(closed);
  });

  it("NW-B5: says once why an open failed, with the sidebar still closed", async () => {
    const { user } = await renderAt(narrow, {
      activateProject: async () => unavailable(alphaId, "The Project's storage cannot be read."),
    });
    await user.click(control("Open Project alpha"));
    const alerts = await screen.findAllByRole("alert");
    expect(alerts.map((alert) => alert.textContent)).toEqual([
      "PROJECT_STORAGE_UNAVAILABLE: The Project's storage cannot be read.",
    ]);
    expect(place()).toEqual(closed);
  });

  it("NW-B5: keeps focus on the work area's heading when the view replaces it", async () => {
    const { user } = await renderAt(narrow, {
      listProjects: async () => listOf("alpha", "old-db"),
      activateProject: async ({ projectId }) => safeMode(projectId),
    });
    await user.click(control("Open Project old-db"));
    const title = await heading("Project old-db");
    expect(focused()).toBe(title);
  });

  it("NW-B5: leaves focus the user moved away while the open was waiting", async () => {
    const activation = gate<CanonicalProjectActivationResult>();
    const { user } = await renderAt(narrow, { activateProject: () => activation.promise });
    await user.click(control("Open Project alpha"));
    act(() => rail("Attention").focus());
    await activation.release(safeMode(alphaId));
    await heading("Project alpha");
    expect(focused()).toBe(rail("Attention"));
  });

  it("NW-B2: stays closed when a switch fails and leaves no Project in view", async () => {
    const { user } = await reopenedNarrow({
      switchProject: async (request) =>
        decodeStrict(CanonicalProjectSwitchResultSchema, {
          status: "target-result",
          request,
          sourceReleased: true,
          target: unavailable(betaId, "Beta cannot be read."),
        }),
    });
    await user.click(control("Open Project beta"));
    expect((await screen.findByRole("alert")).textContent).toContain("Beta cannot be read.");
    expect(place()).toEqual(closed);
    expect(focused()).toBe(await heading("Choose a Project"));
  });

  it("NW-B5: keeps the sidebar and the focus of a wide window", async () => {
    const activation = gate<CanonicalProjectActivationResult>();
    const { user } = await renderAt(wide, { activateProject: () => activation.promise });
    await user.click(control("Open Project alpha"));
    expect(place()).toEqual(inColumn);
    expect(focused()).toBe(control("Open Project alpha"));
  });
});

describe("the Projects sidebar's scroll position in a narrow window", () => {
  type Way = Readonly<{
    way: string;
    /** "alpha" is in view and the sidebar was opened from the rail. */
    opened: boolean;
    leave: (rendered: Rendered) => Promise<unknown>;
    /** How it comes back, when not by the rail's "Projects" item. */
    back?: (rendered: Rendered) => Promise<unknown>;
  }>;
  const ways: readonly Way[] = [
    { way: "the rail's item", opened: false, leave: ({ user }) => user.click(rail("Projects")) },
    { way: "Esc", opened: false, leave: ({ user }) => user.keyboard("{Escape}") },
    { way: "the dimmed centre", opened: false, leave: ({ user }) => pressDimmed(user) },
    {
      way: "F6 into the work",
      opened: false,
      leave: async ({ user }) => {
        act(() => control("Refresh").focus());
        await user.keyboard("{F6}");
      },
    },
    {
      way: "an open",
      opened: false,
      leave: async ({ user }) => {
        await user.click(control("Open Project alpha"));
        await messageReady();
      },
    },
    {
      way: "Esc, back by the title bar",
      opened: true,
      leave: ({ user }) => user.keyboard("{Escape}"),
      back: ({ user }) => user.click(control("Project alpha")),
    },
    {
      way: "the rail's item, then Attention",
      opened: true,
      leave: ({ user }) => user.click(rail("Projects")),
      back: async ({ user }) => {
        await user.click(rail("Attention"));
        await user.click(rail("Projects"));
      },
    },
    {
      way: "a wide window and a narrow one again",
      opened: true,
      leave: async () => {
        await resize(wide);
        await resize(narrow);
      },
    },
  ];

  it.each(ways)("NW-B3: comes back after $way", async ({ opened, leave, back }) => {
    const rendered = opened ? await reopenedNarrow() : await renderAt(narrow);
    sidebar().scrollTop = 120;
    await leave(rendered);
    expect(place()).toEqual(closed);
    await (back === undefined ? rendered.user.click(rail("Projects")) : back(rendered));
    expect(place()).toEqual(overlay);
    expect(sidebar().scrollTop).toBe(120);
    expect(focused()).toBe(await heading("Projects"));
  });
});

/** What the style does below 480 CSS px: the dimmed area is not drawn, so nothing is covered. */
function stack(on: boolean) {
  const dim = dimmed();
  if (!(dim instanceof HTMLElement)) throw new Error("No dimmed area.");
  dim.style.display = on ? "none" : "";
}
/** A resize or a zoom that stays below 860 CSS px: the width query has nothing to say. */
const resizeWithin = () => act(async () => window.dispatchEvent(new Event("resize")));

describe("opening a Project from a sidebar stacked above the centre", () => {
  it("MG-B2: closes a stacked sidebar when a Project opens", async () => {
    const activation = gate<CanonicalProjectActivationResult>();
    const { user } = await renderAt(narrow, { activateProject: () => activation.promise });
    stack(true);
    await user.click(control("Open Project alpha"));
    expect(document.getElementById("ws-progress")?.textContent).toBe("Opening Project…");
    expect(place()).toEqual(closed);
    await activation.release(active(alphaId));
    expect(await heading("Project alpha")).toBeTruthy();
    expect(place()).toEqual(closed);
  });
});

/** "alpha" has no folder and "beta" a damaged one: each row has a text. */
const troubled = () => {
  const list = listOf("alpha", "beta");
  if (list.status !== "listed") throw new Error("No list.");
  return decodeStrict(ProjectListResultSchema, {
    ...list,
    projects: list.projects.map((project, index) => ({
      ...project,
      repositoryLocation: {
        status: "missing",
        code: "REPOSITORY_NOT_FOUND",
        ...(index === 0 ? {} : { status: "changed", code: "REPOSITORY_IDENTITY_CHANGED" }),
      },
    })),
  });
};
const putBack = "Put the folder back, then use Refresh.";
const putOriginalBack = "Put the original folder back, then use Refresh.";
const platesShown = () =>
  [...sidebar().querySelectorAll("[popover]:not([hidden])")].map((plate) => plate.textContent);

describe("a row's text in a narrow window", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The two troubled rows in a narrow window, with time standing still. */
  async function troubledRows(stackedPage: boolean) {
    await renderAt(narrow, { listProjects: async () => troubled() });
    stack(stackedPage);
    vi.useFakeTimers();
    let at: Element = document.body;
    return {
      alpha: control("Open Project alpha"),
      beta: control("Open Project beta"),
      moveTo: (to: Element) => {
        fireEvent.pointerOut(at, { relatedTarget: to });
        fireEvent.pointerOver(to, { relatedTarget: at });
        at = to;
      },
      wait: (time: number) => act(() => vi.advanceTimersByTime(time)),
    };
  }

  it("B11: shows at once while the sidebar lies over the centre", async () => {
    const { alpha, moveTo } = await troubledRows(false);
    moveTo(alpha);
    expect(platesShown()).toEqual([putBack]);
  });

  it("B11: one Esc closes the text and the sidebar over the centre", async () => {
    const { alpha, moveTo } = await troubledRows(false);
    moveTo(alpha);
    expect(platesShown()).toEqual([putBack]);
    // The start rule keeps it open only as the window becomes narrow.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(place()).toEqual(closed);
  });

  it("B11: waits 350 ms for the pointer in a stacked window, and goes at once", async () => {
    const { alpha, moveTo, wait } = await troubledRows(true);
    moveTo(alpha);
    wait(349);
    expect(platesShown()).toEqual([]);
    wait(1);
    expect(platesShown()).toEqual([putBack]);
    moveTo(document.body);
    expect(platesShown()).toEqual([]);
  });

  it("B11: counts the 350 ms from the row, not from Remove inside it", async () => {
    const { alpha, moveTo, wait } = await troubledRows(true);
    moveTo(alpha);
    wait(200);
    moveTo(control("Remove alpha from list"));
    wait(149);
    expect(platesShown()).toEqual([]);
    wait(1);
    expect(platesShown()).toEqual([putBack]);
    // Inside the row the text that shows does not wait again.
    moveTo(alpha);
    expect(platesShown()).toEqual([putBack]);
  });

  it("B11: waits again for the next row, and shows nothing for a row that was left", async () => {
    const { alpha, beta: next, moveTo, wait } = await troubledRows(true);
    moveTo(alpha);
    wait(350);
    moveTo(next);
    expect(platesShown()).toEqual([]);
    wait(349);
    expect(platesShown()).toEqual([]);
    wait(1);
    expect(platesShown()).toEqual([putOriginalBack]);
    moveTo(alpha);
    wait(200);
    // A row left while it waited gives none of its time to the next one.
    moveTo(next);
    wait(349);
    expect(platesShown()).toEqual([]);
    wait(1);
    expect(platesShown()).toEqual([putOriginalBack]);
    moveTo(alpha);
    wait(200);
    moveTo(document.body);
    wait(5000);
    expect(platesShown()).toEqual([]);
  });

  it("B11: shows at once for the keyboard in a stacked window", async () => {
    const { alpha } = await troubledRows(true);
    act(() => alpha.focus());
    expect(platesShown()).toEqual([putBack]);
  });
});

describe("an overlay sidebar that comes to cover the centre", () => {
  it("NW-B8: closes and leaves focus in the message box it would cover", async () => {
    await reopenedNarrow();
    const box = screen.getByRole("textbox", { name: "Message" });
    stack(true);
    act(() => box.focus());
    await resizeWithin();
    expect(place()).toEqual(overlay);
    stack(false);
    await resizeWithin();
    expect(place()).toEqual(closed);
    expect(focused()).toBe(box);
  });

  it("NW-B8: stays with no Project in view, and its heading takes the focus", async () => {
    await renderAt(narrow);
    const work = await heading("Choose a Project");
    stack(true);
    act(() => work.focus());
    await resizeWithin();
    expect(focused()).toBe(work);
    stack(false);
    await resizeWithin();
    expect(place()).toEqual(overlay);
    expect(focused()).toBe(await heading("Projects"));
  });

  it.each(["Projects", "Attention"] as const)(
    "NW-B8: takes the centre's focus to the %s heading when the window becomes narrow",
    async (destination) => {
      const { user } = await renderAt(wide);
      await user.click(rail(destination));
      const work = await heading("Choose a Project");
      act(() => work.focus());
      await resize(narrow);
      expect(place()).toEqual({ ...overlay, sidebars: [destination] });
      expect(focused()).toBe(await heading(destination));
    },
  );

  it("NW-B8: changes nothing while focus is outside the centre", async () => {
    await reopenedNarrow();
    const refresh = control("Refresh");
    act(() => refresh.focus());
    await resizeWithin();
    expect(place()).toEqual(overlay);
    expect(focused()).toBe(refresh);
  });

  it("NL-B1: leaves focus in the centre of a window that is wide before its width query says so", async () => {
    const { user } = await renderAt(narrow);
    await user.click(rail("Attention"));
    const work = await heading("Choose a Project");
    stack(true);
    act(() => work.focus());
    // One jump from a stacked window to a wide one: the page resizes first, and covers nothing.
    page.width = wide;
    stack(false);
    await resizeWithin();
    expect(focused()).toBe(work);
    await resize(wide);
    expect(place()).toEqual({ ...inColumn, sidebars: ["Attention"] });
    expect(focused()).toBe(work);
  });
});

const addButton = () => control("Add existing repository");
/** A folder choice that answers, and a registration that answers each step from `answers`. */
function addingApi(answers: Parameters<typeof registrationApi>[0] = {}): Partial<SlopStopApi> {
  const { chooseRepository, registerProject } = registrationApi(answers).api;
  return { chooseRepository, registerProject };
}
const trusting = "Do you trust this repository?";
const pressIn = async (user: Rendered["user"], name: string) =>
  user.click(await within(screen.getByRole("dialog")).findByRole("button", { name }));
/** The Sheet's own Cancel, not its head's close button of the same name. */
async function cancelSheet(user: Rendered["user"]) {
  const cancel = within(screen.getByRole("dialog"))
    .getAllByRole("button", { name: "Cancel" })
    .at(-1);
  if (cancel === undefined) throw new Error("The Sheet has no Cancel.");
  await user.click(cancel);
}
/** Adds a folder up to the `prepare` step's answer. */
async function addFolder(user: Rendered["user"]) {
  await user.click(addButton());
  await heading(trusting);
  await pressIn(user, "Trust and continue");
  await pressIn(user, "Run version check");
  await pressIn(user, "Allow 6 queries");
}

describe("a Sheet in a narrow window", () => {
  it("NW-B6: keeps the sidebar behind the add Sheet, and one Esc closes one thing", async () => {
    const { user } = await renderAt(narrow, addingApi());
    await user.click(addButton());
    await waitFor(async () => expect(focused()).toBe(await heading(trusting)));
    expect(place()).toEqual(overlay);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(place()).toEqual(overlay);
    expect(focused()).toBe(addButton());
  });

  it("NW-B6: leaves the sidebar to the repeats of an Esc still held from a Sheet", async () => {
    const { user } = await renderAt(narrow, addingApi());
    await user.click(addButton());
    await waitFor(async () => expect(focused()).toBe(await heading(trusting)));
    await user.keyboard("{Escape>}");
    expect(screen.queryByRole("dialog")).toBeNull();
    const repeated = { key: "Escape", repeat: true, bubbles: true };
    act(() => void focused()?.dispatchEvent(new KeyboardEvent("keydown", repeated)));
    expect(place()).toEqual(overlay);
    expect(focused()).toBe(addButton());
  });

  it.each([
    { sheet: "add", opener: "Add existing repository", title: trusting },
    { sheet: "removal", opener: "Remove beta from list", title: "Remove beta from the list?" },
  ])(
    "NW-B6: keeps the sidebar when the window becomes narrow behind the $sheet Sheet",
    async ({ opener, title }) => {
      const { user } = await openedWide(addingApi());
      await user.click(control(opener));
      await heading(title);
      await resize(narrow);
      expect(place()).toEqual(overlay);
      await cancelSheet(user);
      expect(place()).toEqual(overlay);
      expect(focused()).toBe(control(opener));
    },
  );

  it("NW-B6: opens the sidebar for the control a flow hands focus back to", async () => {
    const choice = gate<RepositoryChoiceResult>();
    const { user } = await renderAt(narrow, {
      ...addingApi(),
      chooseRepository: () => choice.promise,
    });
    await user.click(addButton());
    await user.keyboard("{F6}");
    expect(place()).toEqual(closed);
    await choice.release(await registrationApi().api.chooseRepository());
    await heading(trusting);
    await cancelSheet(user);
    expect(place()).toEqual(overlay);
    expect(focused()).toBe(addButton());
  });

  it("NW-B6: shows the Project an add names", async () => {
    const { user } = await reopenedNarrow(
      addingApi({ prepare: { status: "belongs-to-project", projectId: beta, name: "beta" } }),
    );
    await addFolder(user);
    await pressIn(user, "Show beta");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(place()).toEqual(overlay);
    expect(focused()).toBe(control("Open Project beta"));
  });

  it("NW-B6: closes the sidebar for the Project an add opens", async () => {
    const { user, activateProject } = await renderAt(
      narrow,
      addingApi({ prepare: { status: "already-registered", projectId: beta, name: "beta" } }),
    );
    await addFolder(user);
    await pressIn(user, "Open beta");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(place()).toEqual(closed);
    expect(await heading("Project beta")).toBeTruthy();
    expect(activateProject).toHaveBeenCalledExactlyOnceWith({ projectId: beta });
  });

  it("NW-B6: hands focus back to the Remove whose Sheet was cancelled", async () => {
    const { user } = await renderAt(narrow);
    const remove = control("Remove beta from list");
    await user.click(remove);
    await heading("Remove beta from the list?");
    expect(place()).toEqual(overlay);
    await cancelSheet(user);
    expect(place()).toEqual(overlay);
    expect(focused()).toBe(remove);
  });

  it("NW-B6: moves focus to the next row after a removal", async () => {
    const { user, listProjects } = await renderAt(narrow, {
      registerProject: async () => ({ status: "removed", projectId: beta }),
    });
    await user.click(control("Remove beta from list"));
    listProjects.mockResolvedValue(listOf("alpha"));
    await pressIn(user, "Remove from list");
    await waitFor(() => expect(focused()).toBe(control("Open Project alpha")));
    expect(place()).toEqual(overlay);
  });

  it.each(["add", "removal"])(
    "NW-B6: leaves the sidebar of a running %s to its Sheet, however often Esc is pressed",
    async (flow) => {
      const held = new Promise<never>(() => {});
      const { user } = await renderAt(narrow, {
        ...addingApi({ "decide-git-version": held, "remove-from-list": held }),
      });
      if (flow === "add") {
        await user.click(addButton());
        await heading(trusting);
        await pressIn(user, "Trust and continue");
        await pressIn(user, "Run version check");
      } else {
        await user.click(control("Remove beta from list"));
        await pressIn(user, "Remove from list");
      }
      await user.keyboard("{Escape}");
      await user.keyboard("{Escape}");
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(place()).toEqual(overlay);
    },
  );
});
