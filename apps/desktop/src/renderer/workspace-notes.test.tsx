import {
  CanonicalProjectActivationResultSchema,
  decodeStrict,
  type HarnessStatus,
  ProjectListResultSchema,
  ProjectRegistrationResultSchema,
  type RepositoryChoiceResult,
} from "@slopstop/protocol";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { SlopStopApi } from "../shared/desktop-api.js";
import { listedRepository, registrationApi } from "./add-repository/registration-fake.js";
import { App } from "./app.js";
import { exposeApi, readyApi, readyStatus } from "./test-api.js";

const workspace = () => within(screen.getByRole("region", { name: "Project workspace" }));

/** Every icon an element holds: whether it is hidden from assistive technology, and its path. */
const icons = (element: HTMLElement) =>
  [...element.querySelectorAll("svg")].map((svg) => ({
    hidden: svg.getAttribute("aria-hidden"),
    path: svg.querySelector("path")?.getAttribute("d"),
  }));

// The Runa staves, written out here so the icon's own file cannot vouch for itself.
const info = "M12 2.5L21.5 12L12 21.5L2.5 12ZM12 7V7.5M10.5 11H12V17H13.5";
const circleX = "M12 2.5L21.5 12L12 21.5L2.5 12ZM9 9L15 15M15 9L9 15";

describe("the centre's note and error line", () => {
  it("LO-B2: says a cancelled add once, with the Runa info icon", async () => {
    exposeApi(registrationApi().api);
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add existing repository" }));
    await screen.findByRole("heading", { level: 2, name: "Do you trust this repository?" });
    await user.keyboard("{Escape}");
    const notes = workspace().getAllByRole("status");
    expect(notes.map((note) => note.textContent)).toEqual(["Cancelled. Nothing was run."]);
    expect(notes.flatMap(icons)).toEqual([{ hidden: "true", path: info }]);
  });

  it("LO-B2: says a failed open once in the page, with the Runa circle-x icon", async () => {
    exposeApi(
      readyApi({
        listProjects: async () => listedRepository(),
        activateProject: async (request) =>
          decodeStrict(CanonicalProjectActivationResultSchema, {
            status: "unavailable",
            request,
            diagnostic: {
              code: "PROJECT_STORAGE_UNAVAILABLE",
              message: "Storage is unavailable.",
              retryable: true,
            },
          }),
      }),
    );
    render(<App />);
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Open Project repository" }));
    const alerts = await screen.findAllByRole("alert");
    expect(alerts.map((alert) => alert.textContent)).toEqual([
      "PROJECT_STORAGE_UNAVAILABLE: Storage is unavailable.",
    ]);
    expect(alerts.flatMap(icons)).toEqual([{ hidden: "true", path: circleX }]);
  });
});

const projects = {
  alpha: "11111111-1111-4111-8111-111111111111",
  beta: "22222222-2222-4222-8222-222222222222",
} as const;
type Name = keyof typeof projects;

const cancelNote = "Cancelled. Nothing was run.";
const createdNote = "Cancelled. Nothing was created.";
const removalNote = (name: Name) =>
  `${name} was removed from the list. Its data is still saved; adding its folder again brings it back.`;

const busy = { status: "unavailable", code: "REGISTRY_BUSY" } as const;
const betaIsBack = decodeStrict(ProjectRegistrationResultSchema, {
  status: "restored-to-list",
  projectId: projects.beta,
  name: "beta",
});

/** Every note the centre shows now, in page order. */
const notes = () =>
  workspace()
    .queryAllByRole("status")
    .map((note) => note.textContent);

/** The fake's one-Project list, with a Project of each name in place of its own. */
function listOf(names: Iterable<Name>) {
  const list = listedRepository();
  const [project] = list.status === "listed" ? list.projects : [];
  return decodeStrict(ProjectListResultSchema, {
    ...list,
    projects: [...names].map((name) => ({ ...project, projectId: projects[name], name })),
  });
}

const activated = (request: Readonly<{ projectId: string }>) =>
  decodeStrict(CanonicalProjectActivationResultSchema, {
    status: "active",
    request,
    access: "read-write",
    activationId: request.projectId,
    writerGeneration: 1,
  });

/** The app with alpha and beta in its list, and one way to do each thing the rows need. */
async function openWorkspace(
  script: Readonly<{
    answers?: Parameters<typeof registrationApi>[0];
    choice?: Parameters<typeof registrationApi>[1];
    activateProject?: SlopStopApi["activateProject"];
  }> = {},
) {
  const inList = new Set<Name>(["alpha", "beta"]);
  let tell = (_status: HarnessStatus): void => undefined;
  let reads = 0;
  const fake = registrationApi(script.answers, script.choice, {
    listProjects: async () => {
      reads += 1;
      return listOf(inList);
    },
    activateProject: script.activateProject ?? (async (request) => activated(request)),
    subscribeHarnessStatus: (listener) => {
      tell = listener;
      return () => undefined;
    },
  });
  exposeApi(fake.api);
  render(<App />);
  const user = userEvent.setup();
  const press = async (name: string) => user.click(await screen.findByRole("button", { name }));
  /** Presses a button of the open Sheet; its foot's, when the head has one of that name too. */
  const pressInSheet = async (name: string) => {
    const sheet = within(await screen.findByRole("dialog"));
    const button = (await sheet.findAllByRole("button", { name })).at(-1);
    if (button === undefined) throw new Error(`The Sheet has no button "${name}".`);
    await user.click(button);
  };
  const add = () => press("Add existing repository");
  const askRemoval = (name: Name) => press(`Remove ${name} from list`);
  await screen.findByRole("button", { name: "Remove beta from list" });
  return {
    user,
    press,
    pressInSheet,
    add,
    askRemoval,
    chooseRepository: fake.chooseRepository,
    /** Adds up to the end of the flow, or as far as a scripted answer lets it go. */
    addThrough: async (...steps: string[]) => {
      await add();
      for (const step of steps) await pressInSheet(step);
    },
    cancelAdd: async () => {
      await add();
      await screen.findByRole("heading", { name: "Do you trust this repository?" });
      await pressInSheet("Cancel");
    },
    /** Removes `name`, up to the list without it. */
    remove: async (name: Name) => {
      await askRemoval(name);
      inList.delete(name);
      await pressInSheet("Remove from list");
      const row = { name: `Remove ${name} from list` };
      await waitFor(() => expect(screen.queryByRole("button", row)).toBeNull());
      expect(screen.queryByRole("dialog")).toBeNull();
    },
    bringBack: (name: Name) => inList.add(name),
    reads: () => reads,
    become: (status: HarnessStatus) => act(async () => tell(status)),
  };
}

const allSteps = ["Trust and continue", "Run version check", "Allow 6 queries"] as const;
const sheetHeading = (name: string) => screen.findByRole("heading", { level: 2, name });

describe("LN-B1: the centre shows the latest note only", () => {
  it("LN-B1: shows a cancelled add's note in place of a removal's, as it is spoken", async () => {
    const page = await openWorkspace();
    await page.remove("beta");
    await page.cancelAdd();
    expect(notes()).toEqual([cancelNote]);
    const spoken = () =>
      [...document.querySelectorAll('main p[aria-live="polite"]:not([id])')].map(
        (paragraph) => paragraph.textContent,
      );
    await waitFor(() => expect(spoken()).toEqual([cancelNote]));
    expect(notes()).toEqual([cancelNote]);
  });

  it("LN-B1: shows the note of an outcome's Cancel in place of a removal's", async () => {
    const page = await openWorkspace({ answers: { prepare: busy } });
    await page.remove("beta");
    await page.addThrough(...allSteps);
    await sheetHeading("Projects are busy");
    await page.pressInSheet("Cancel");
    expect(notes()).toEqual([createdNote]);
  });

  it("LN-B1: shows each note in place of the one before, whichever flow left it", async () => {
    const page = await openWorkspace();
    await page.cancelAdd();
    expect(notes()).toEqual([cancelNote]);
    await page.remove("beta");
    expect(notes()).toEqual([removalNote("beta")]);
    await page.remove("alpha");
    expect(notes()).toEqual([removalNote("alpha")]);
    await page.cancelAdd();
    expect(notes()).toEqual([cancelNote]);
  });
});

describe("LN-B2: the note goes as another add or removal starts", () => {
  it("LN-B2: takes a removal's note away while a folder is chosen, and after no choice", async () => {
    let answer = (_choice: RepositoryChoiceResult): void => undefined;
    const choice = new Promise<RepositoryChoiceResult>((resolve) => {
      answer = resolve;
    });
    const page = await openWorkspace({ choice });
    await page.remove("beta");
    expect(notes()).toEqual([removalNote("beta")]);
    await page.add();
    expect(notes()).toEqual([]);
    await act(async () => answer({ status: "cancelled" }));
    // The choice is over: a removal may start again.
    const alpha = screen.getByRole("button", { name: "Remove alpha from list" });
    expect(alpha.getAttribute("aria-disabled")).toBeNull();
    expect(notes()).toEqual([]);
  });

  it.each([
    { way: "Cancel", leave: (page: Page) => page.pressInSheet("Cancel") },
    { way: "Esc", leave: (page: Page) => page.user.keyboard("{Escape}") },
  ])("LN-B2: takes a cancelled add's note away behind a removal left by $way", async (row) => {
    const page = await openWorkspace();
    await page.cancelAdd();
    await page.askRemoval("beta");
    await screen.findByRole("dialog");
    expect(notes()).toEqual([]);
    await row.leave(page);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(notes()).toEqual([]);
  });

  it("LN-B2: brings no note back after a removal that fails", async () => {
    const page = await openWorkspace({ answers: { "remove-from-list": busy } });
    await page.cancelAdd();
    await page.askRemoval("beta");
    await page.pressInSheet("Remove from list");
    await sheetHeading("beta wasn't removed");
    expect(notes()).toEqual([]);
    await page.pressInSheet("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(notes()).toEqual([]);
  });

  it("LN-B2: does not say that beta was removed once it is added again and opened", async () => {
    const page = await openWorkspace({ answers: { prepare: betaIsBack } });
    await page.remove("beta");
    page.bringBack("beta");
    await page.addThrough(...allSteps);
    await sheetHeading("beta is back in your list");
    await page.pressInSheet("Open beta");
    await screen.findByRole("textbox", { name: "Message" });
    expect(screen.getByRole("button", { name: "Open Project beta" })).toBeTruthy();
    expect(notes()).toEqual([]);
  });

  it("LN-B2: brings no note back after an outcome's Back to Projects", async () => {
    const page = await openWorkspace({ answers: { prepare: betaIsBack } });
    await page.remove("beta");
    await page.addThrough(...allSteps, "Back to Projects");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(notes()).toEqual([]);
  });
});

type Page = Awaited<ReturnType<typeof openWorkspace>>;

/** An opening that the test lets finish. */
function heldOpening() {
  let finish = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { promise, finish: () => finish() };
}

describe("LN-B3: nothing else takes the note away", () => {
  const opening = heldOpening();
  it.each([
    {
      what: "a Project is opened and its Remove is pressed while it waits",
      activateProject: async (request: Readonly<{ projectId: string }>) => {
        await opening.promise;
        return activated(request);
      },
      happen: async (page: Page) => {
        await page.press("Open Project alpha");
        await page.askRemoval("alpha");
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(notes()).toEqual([removalNote("beta")]);
        opening.finish();
        await screen.findByRole("textbox", { name: "Message" });
      },
    },
    {
      what: "Refresh",
      happen: async (page: Page) => {
        const before = page.reads();
        await page.press("Refresh");
        await waitFor(() => expect(page.reads()).toBe(before + 1));
        await screen.findByRole("button", { name: "Remove alpha from list" });
      },
    },
    {
      what: "a new harness connection",
      happen: async (page: Page) => {
        const before = page.reads();
        await page.become({ state: "stopped" });
        expect(notes()).toEqual([removalNote("beta")]);
        await page.become({ ...readyStatus, attempt: 2 });
        await waitFor(() => expect(page.reads()).toBe(before + 1));
        await screen.findByRole("button", { name: "Remove alpha from list" });
      },
    },
    {
      what: "Add is pressed while a Project is still opening",
      activateProject: () => new Promise<never>(() => undefined),
      happen: async (page: Page) => {
        await page.press("Open Project alpha");
        await page.add();
        expect(page.chooseRepository).not.toHaveBeenCalled();
      },
    },
  ])("LN-B3: keeps the note after $what", async ({ happen, activateProject }) => {
    const page = await openWorkspace(activateProject === undefined ? {} : { activateProject });
    await page.remove("beta");
    await happen(page);
    expect(notes()).toEqual([removalNote("beta")]);
  });
});
