import {
  CanonicalProjectActivationResultSchema,
  CanonicalProjectSwitchResultSchema,
  decodeStrict,
  type HarnessStatus,
  ProjectIdSchema,
  type ProjectListResult,
  ProjectListResultSchema,
  ProjectUpgradeResultSchema,
  projectUpgradeDiagnostics,
} from "@slopstop/protocol";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { registrationApi, wireListAnswer } from "./add-repository/registration-fake.js";
import { App } from "./app.js";
import sidebarStyles from "./projects/projects-sidebar.module.css";
import { workHeadingId } from "./shell/focus-headings.js";
import { exposeApi, readyApi, readyStatus } from "./test-api.js";

/** Every code of a registry that cannot be read, listed apart from the protocol tuple. */
const damagedRegistryCodes = [
  "REGISTRY_SCHEMA_UNKNOWN",
  "REGISTRY_SCHEMA_NEWER",
  "REGISTRY_CORRUPT",
] as const;

const notReady = "Ragnarok isn't ready. Your Projects show here when it is.";

const registeredId = "11111111-1111-4111-8111-111111111111";
const unboundId = "22222222-2222-4222-8222-222222222222";

const namedAndUnbound = decodeStrict(ProjectListResultSchema, {
  status: "listed",
  projects: [
    {
      registration: "registered",
      projectId: registeredId,
      name: "chess",
      repositoryBindingId: registeredId,
      workspaceId: registeredId,
      access: "not-assessed",
      repositoryLocation: { status: "present" },
      storage: { status: "healthy", storageId: registeredId, generationId: registeredId },
    },
    {
      registration: "unbound",
      projectId: unboundId,
      access: "not-assessed",
      repositoryLocation: { status: "not-bound" },
      storage: { status: "healthy", storageId: unboundId, generationId: unboundId },
    },
  ],
  hiddenCount: 0,
});

function renderWithList(list: ProjectListResult, linux = false) {
  const chooseRepository = vi.fn(async () => ({ status: "cancelled" as const }));
  exposeApi(
    readyApi({
      listProjects: async () => list,
      chooseRepository,
      getRegistrationCapability: async () =>
        linux
          ? { status: "unavailable", code: "IDENTITY_CAPABILITY_UNAVAILABLE" }
          : { status: "available" },
    }),
  );
  render(<App />);
  return { chooseRepository };
}

const addButton = () => screen.findByRole("button", { name: "Add existing repository" });
const sidebar = () => screen.getByRole("complementary", { name: "Projects" });

const healthy = { status: "healthy", storageId: unboundId, generationId: unboundId };
const safeMode = (canonical: string) => ({
  status: "safe-mode",
  storageId: unboundId,
  generationId: unboundId,
  canonical,
  runtime: "healthy",
});
const unavailableStorage = { status: "unavailable", code: "PROJECT_STORAGE_UNAVAILABLE" };
const brokenStorage = { status: "broken", code: "PROJECT_STORAGE_OWNER_FAILED" };

/** One listed Project: unbound, or bound to the named folder "chess". */
function listedEntry(
  registration: "registered" | "incomplete" | "unbound",
  storage: object,
  repositoryLocation: object,
) {
  const binding = { name: "chess", repositoryBindingId: unboundId, workspaceId: unboundId };
  return {
    registration,
    projectId: unboundId,
    access: "not-assessed",
    storage,
    repositoryLocation,
    ...(registration === "unbound" ? {} : binding),
    ...(registration === "incomplete" ? { code: "REGISTRATION_INCOMPLETE" } : {}),
  };
}

const notBound = { status: "not-bound" };
const present = { status: "present" };

const chessId = "4a352605-5f71-4ce1-8718-a0588ddf2d56";
const secondId = "78277597-5f71-4ce1-8718-a0588ddf2d56";
const thirdId = "c1d9e0aa-5f71-4ce1-8718-a0588ddf2d56";

/** One listed Project with its own id: named (bound to a folder), or unbound when `name` is absent. */
function project(
  projectId: string,
  name: string | undefined,
  overrides: Readonly<{ storage?: object; location?: object; incomplete?: boolean }> = {},
) {
  const binding = { name, repositoryBindingId: projectId, workspaceId: projectId };
  const registration = overrides.incomplete ? "incomplete" : "registered";
  return {
    registration: name === undefined ? "unbound" : registration,
    projectId,
    access: "not-assessed",
    storage: overrides.storage ?? {
      status: "healthy",
      storageId: projectId,
      generationId: projectId,
    },
    repositoryLocation: overrides.location ?? (name === undefined ? notBound : present),
    ...(name === undefined ? {} : binding),
    ...(overrides.incomplete ? { code: "REGISTRATION_INCOMPLETE" } : {}),
  };
}

const listOf = (...projects: object[]) =>
  decodeStrict(ProjectListResultSchema, { status: "listed", projects, hiddenCount: 0 });
const openButton = (name: string) => screen.findByRole("button", { name: `Open Project ${name}` });
/** The row (the list item) a row's button belongs to. */
function rowOf(button: HTMLElement): HTMLElement {
  const row = button.closest("li");
  if (row === null) throw new Error("The button is not inside a row.");
  return row;
}
const toneOf = (button: HTMLElement) => rowOf(button).getAttribute("data-tone");

describe("Projects list", () => {
  it("names registered Projects by folder and unbound ones by short id", async () => {
    renderWithList(namedAndUnbound);
    expect(await screen.findByRole("button", { name: "Open Project chess" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Open Project without a repository 22222222" }),
    ).toBeTruthy();
  });

  type OpenRow = Readonly<{
    label: string;
    registration: "registered" | "incomplete" | "unbound";
    storage: object;
    location: object;
    openable: boolean;
  }>;
  const unbound = (label: string, storage: object, openable: boolean): OpenRow => ({
    label: `an unbound Project ${label}`,
    registration: "unbound",
    storage,
    location: notBound,
    openable,
  });
  const repositories = [
    { status: "missing", code: "REPOSITORY_NOT_FOUND" },
    { status: "changed", code: "REPOSITORY_IDENTITY_CHANGED" },
    { status: "unavailable", code: "REPOSITORY_INACCESSIBLE" },
    { status: "invalid", code: "OBSERVATION_INVALID" },
    { status: "broken", code: "INTERNAL_FAILURE" },
  ];
  const openRows: OpenRow[] = [
    unbound("with healthy storage", healthy, true),
    unbound("that needs its update", safeMode("migration-required"), true),
    unbound("that needs recovery", safeMode("recovery-required"), true),
    unbound("not registered in storage", { status: "not-registered" }, false),
    unbound("whose storage is unavailable", unavailableStorage, false),
    unbound("whose storage is broken", brokenStorage, false),
    {
      label: "an incomplete registration",
      registration: "incomplete",
      storage: healthy,
      location: present,
      openable: false,
    },
    ...[present, ...repositories].map(
      (location): OpenRow => ({
        label: `a registered Project whose repository is ${location.status}`,
        registration: "registered",
        storage: healthy,
        location,
        openable: location === present,
      }),
    ),
  ];

  it.each(openRows)(
    "CNV-B52 decides whether $label can be opened",
    async ({ registration, storage, location, openable }) => {
      const control = {
        ...listedEntry("registered", healthy, present),
        projectId: registeredId,
        name: "control",
      };
      renderWithList(
        decodeStrict(ProjectListResultSchema, {
          status: "listed",
          projects: [listedEntry(registration, storage, location), control],
          hiddenCount: 0,
        }),
      );
      // The always-openable control row proves the list is ready before the row is judged.
      const ready = await screen.findByRole("button", { name: "Open Project control" });
      await waitFor(() => expect(ready.hasAttribute("disabled")).toBe(false));
      const name = registration === "unbound" ? "without a repository 22222222" : "chess";
      const open = screen.getByRole("button", { name: `Open Project ${name}` });
      expect(open.hasAttribute("disabled")).toBe(!openable);
    },
  );

  it("offers adding an existing repository with its hint", async () => {
    renderWithList(namedAndUnbound);
    const add = await addButton();
    expect(add.getAttribute("aria-disabled")).toBeNull();
    expect(add.getAttribute("aria-describedby")).toBe("add-hint");
    expect(screen.getByText("Choose a Git repository folder on this computer.")).toBeTruthy();
  });

  it("explains on Linux why adding is unavailable before any folder dialog", async () => {
    const { chooseRepository } = renderWithList(namedAndUnbound, true);
    expect(
      await screen.findByText(
        "Not available on Linux in this version. Adding repositories works on Windows only.",
      ),
    ).toBeTruthy();
    const add = await addButton();
    expect(add.getAttribute("aria-disabled")).toBe("true");
    await userEvent.setup().click(add);
    expect(chooseRepository).not.toHaveBeenCalled();
    expect(
      await screen.findByText("Adding repositories isn't available on Linux in this version."),
    ).toBeTruthy();
  });

  it("shows a busy registry as a status, never as an empty list", async () => {
    renderWithList({ status: "unavailable", code: "REGISTRY_BUSY" });
    const status = (await screen.findByText("Saved Projects are busy")).closest("[role=status]");
    if (status === null) throw new Error("Busy status missing");
    expect(status.textContent).toContain("Saved Projects are busy");
    expect(status.textContent).toContain(
      "Another Ragnarok window is updating them. Use Refresh in a moment.",
    );
    expect(status.textContent).toContain("Reference: REGISTRY_BUSY");
    expect((await addButton()).getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByText(/No saved Projects yet/)).toBeNull();
  });

  it("SL-B7: says that Ragnarok is not ready while the harness is not", async () => {
    exposeApi(readyApi({ getHarnessStatus: async () => ({ state: "starting", attempt: 1 }) }));
    render(<App />);
    expect(await within(sidebar()).findByText(notReady)).toBeTruthy();
  });

  it("SL-B7: keeps the foot line", async () => {
    renderWithList(namedAndUnbound);
    await screen.findByRole("button", { name: "Open Project chess" });
    expect(
      within(sidebar()).getByText("Local Projects. No repository commands run while listing."),
    ).toBeTruthy();
  });

  it.each(damagedRegistryCodes)(
    "shows a damaged registry as an alert and disables adding with the reason (%s)",
    async (code) => {
      renderWithList({ status: "broken", code });
      const alert = await screen.findByRole("alert");
      expect(within(alert).getByText("Saved Projects can't be read")).toBeTruthy();
      expect(alert.textContent).toContain(
        "The saved list is damaged, or a newer Ragnarok wrote it. Nothing was changed or reset.",
      );
      expect(alert.textContent).toContain(`Reference: ${code}`);
      expect((await addButton()).getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByText("Unavailable while saved Projects can't be read.")).toBeTruthy();
    },
  );

  it("does not treat an internal list failure as a damaged registry", async () => {
    renderWithList({ status: "broken", code: "INTERNAL_FAILURE" });
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Projects could not be read")).toBeTruthy();
    expect(within(alert).getByText("Reference: INTERNAL_FAILURE")).toBeTruthy();
    expect(within(alert).queryByText("Saved Projects can't be read")).toBeNull();
    expect((await addButton()).getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByText("Unavailable while saved Projects can't be read.")).toBeNull();
  });

  it("invites adding a repository when no Projects are saved", async () => {
    renderWithList({ status: "listed", projects: [], hiddenCount: 0 });
    expect(
      await screen.findByText("No saved Projects yet. Add an existing repository to start."),
    ).toBeTruthy();
  });

  it("says removed Projects come back when every saved Project is hidden", async () => {
    renderWithList({ status: "listed", projects: [], hiddenCount: 2 });
    expect(
      await screen.findByText(
        "No Projects in your list. Removed Projects come back when you add their folder again.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText("No saved Projects yet. Add an existing repository to start."),
    ).toBeNull();
  });
});

describe("Projects list rows", () => {
  it("SL-B1: shows a named Project's name and one state line, without its short id", async () => {
    renderWithList(listOf(project(chessId, "chess")));
    const open = await openButton("chess");
    expect(within(open).getByText("chess")).toBeTruthy();
    expect(within(open).getByText("Ready to open")).toBeTruthy();
    expect(open.textContent).not.toContain("4a352605");
    expect(toneOf(open)).toBe("accepted");
  });

  it("SL-B1: shows the short id only on rows that share a name", async () => {
    renderWithList(
      listOf(project(chessId, "app"), project(secondId, "app"), project(thirdId, "chess")),
    );
    for (const id of ["4a352605", "78277597"]) {
      const open = await openButton(`app ${id}`);
      expect(within(open).getByText("app")).toBeTruthy();
      expect(within(open).getByText(id)).toBeTruthy();
      expect(screen.getByRole("button", { name: `Remove app ${id} from list` })).toBeTruthy();
    }
    const chess = await openButton("chess");
    expect(chess.textContent).not.toContain("c1d9e0aa");
    expect(screen.getByRole("button", { name: "Remove chess from list" })).toBeTruthy();
  });

  it.each([
    { location: { status: "present" }, tone: "accepted", state: "Ready to open" },
    { location: { status: "not-bound" }, tone: "accepted", state: "Ready to open" },
    {
      location: { status: "missing", code: "REPOSITORY_NOT_FOUND" },
      tone: "dim",
      state: "Folder not found. Put it back, then use Refresh.",
    },
    {
      location: { status: "changed", code: "REPOSITORY_IDENTITY_CHANGED" },
      tone: "dim",
      state: "A different folder is in its place. Put the original back, then use Refresh.",
    },
    {
      location: { status: "unavailable", code: "REPOSITORY_INACCESSIBLE" },
      tone: "dim",
      state: "Windows denied access to its folder. Check the folder's permissions.",
    },
    {
      location: { status: "invalid", code: "OBSERVATION_INVALID" },
      tone: "dim",
      state: "A file is where its folder was. Put the folder back, then use Refresh.",
    },
    {
      location: { status: "broken", code: "INTERNAL_FAILURE" },
      tone: "blood",
      state: "Its folder couldn't be checked. Use Refresh to try again.",
    },
  ])(
    "SL-B1: gives a repository that is $location.status the $tone tone",
    async ({ location, tone, state }) => {
      const unbound = location.status === "not-bound";
      renderWithList(listOf(project(chessId, unbound ? undefined : "chess", { location })));
      const open = await openButton(unbound ? "without a repository 4a352605" : "chess");
      expect(toneOf(open)).toBe(tone);
      expect(within(open).getByText(state)).toBeTruthy();
      if (!unbound) return;
      // A Project without a repository keeps its short id: it is its only name.
      expect(within(open).getByText("Project without a repository")).toBeTruthy();
      expect(within(open).getByText("4a352605")).toBeTruthy();
    },
  );

  it.each([
    { storage: { status: "healthy", storageId: chessId, generationId: chessId }, tone: "accepted" },
    {
      storage: {
        status: "safe-mode",
        storageId: chessId,
        generationId: chessId,
        canonical: "migration-required",
        runtime: "healthy",
      },
      tone: "accepted",
    },
    { storage: { status: "not-registered" }, tone: "broken" },
    { storage: { status: "unavailable", code: "PROJECT_STORAGE_UNAVAILABLE" }, tone: "blood" },
    { storage: { status: "broken", code: "PROJECT_STORAGE_OWNER_FAILED" }, tone: "blood" },
  ])("SL-B1: gives storage that is $storage.status the $tone tone", async ({ storage, tone }) => {
    renderWithList(listOf(project(chessId, "chess", { storage })));
    expect(toneOf(await openButton("chess"))).toBe(tone);
  });

  it("SL-B1: keeps amber when storage is in safe mode and the repository is missing", async () => {
    renderWithList(
      listOf(
        project(chessId, "chess", {
          storage: safeMode("corrupt"),
          location: { status: "missing", code: "REPOSITORY_NOT_FOUND" },
        }),
      ),
    );
    expect(toneOf(await openButton("chess"))).toBe("amber");
  });

  it("SL-B1: keeps an incomplete registration broken when its repository is missing", async () => {
    renderWithList(
      listOf(
        project(chessId, "chess", {
          incomplete: true,
          location: { status: "missing", code: "REPOSITORY_NOT_FOUND" },
        }),
      ),
    );
    expect(toneOf(await openButton("chess"))).toBe("broken");
  });

  it("SL-B1: is amber when the repository is missing and storage is unavailable", async () => {
    renderWithList(
      listOf(
        project(chessId, "chess", {
          storage: { status: "unavailable", code: "PROJECT_STORAGE_UNAVAILABLE" },
          location: { status: "missing", code: "REPOSITORY_NOT_FOUND" },
        }),
      ),
    );
    await openButton("chess");
    expect(rowSays("chess")).toEqual([folderNotFound, "amber"]);
  });

  it("SL-B1: gives an incomplete registration the broken tone", async () => {
    renderWithList(listOf(project(chessId, "chess", { incomplete: true })));
    const open = await openButton("chess");
    expect(toneOf(open)).toBe("broken");
    expect(
      within(open).getByText("Adding it was interrupted, so it can't be opened."),
    ).toBeTruthy();
  });
});

/** An activation that answers active, with the access given. */
const activeWith = (access: "read-write" | "read-only") => async (request: object) =>
  decodeStrict(CanonicalProjectActivationResultSchema, {
    status: "active",
    request,
    access,
    activationId: chessId,
    writerGeneration: access === "read-write" ? 1 : null,
    ...(access === "read-only"
      ? {
          diagnostic: {
            code: "WRITER_UNAVAILABLE",
            message: "Another session owns the writer.",
            retryable: true,
          },
        }
      : {}),
  });

/** Renders the app over scripted list answers (the last one repeats) and opens "chess". */
async function openChess(
  lists: ProjectListResult[],
  api: Parameters<typeof readyApi>[0] = {},
  access: "read-write" | "read-only" = "read-write",
) {
  const listProjects = vi.fn(async (): Promise<ProjectListResult> => {
    const next = lists.length > 1 ? lists.shift() : lists[0];
    if (next === undefined) throw new Error("No list answer is scripted.");
    return next;
  });
  exposeApi(readyApi({ listProjects, activateProject: activeWith(access), ...api }));
  render(<App />);
  const user = userEvent.setup();
  await user.click(await openButton("chess"));
  await screen.findByRole("textbox", { name: "Message" });
  return { user, listProjects };
}

describe("Projects list: the row in view", () => {
  it.each(["read-write", "read-only"] as const)(
    "SL-B2: shows the active row's access in place of its storage line (%s)",
    async (access) => {
      await openChess([listOf(project(chessId, "chess"))], {}, access);
      const open = await openButton("chess");
      const label =
        access === "read-write" ? "Open" : "Open, read-only. Another Ragnarok window is using it.";
      expect(stateLine(open).text).toBe(label);
      expect(within(rowOf(open)).queryByText("Ready to open")).toBeNull();
      expect(open.getAttribute("aria-current")).toBe("true");
      expect(toneOf(open)).toBe("frost");
    },
  );

  it.each([
    {
      problem: "its repository is missing",
      change: { location: { status: "missing", code: "REPOSITORY_NOT_FOUND" } },
      line: "Folder not found. Put it back, then use Refresh.",
      tone: "amber",
    },
    {
      problem: "its storage is unavailable",
      change: { storage: { status: "unavailable", code: "PROJECT_STORAGE_UNAVAILABLE" } },
      line: "Saved data can't be read right now. Use Refresh to try again.",
      tone: "blood",
    },
  ])("SL-B2: never hides the active row's problem when $problem", async (row) => {
    const { user } = await openChess([
      listOf(project(chessId, "chess")),
      listOf(project(chessId, "chess", row.change)),
    ]);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    const open = await openButton("chess");
    await waitFor(() => expect(stateLine(open).text).toBe(row.line));
    expect(toneOf(open)).toBe(row.tone);
    expect(open.getAttribute("aria-current")).toBe("true");
  });

  /** The state line of a row's button: its text, and how many elements it is split into. */
  function stateLine(open: HTMLElement) {
    const line = open.querySelector(`.${sidebarStyles["state"]}`);
    if (line === null) throw new Error("The row has no state line.");
    return { text: line.textContent, split: line.childElementCount };
  }
  const missing = { location: { status: "missing", code: "REPOSITORY_NOT_FOUND" } };
  it.each([
    {
      case: "open read-write, repository missing",
      access: "read-write" as const,
      later: project(chessId, "chess", missing),
      text: "Folder not found. Put it back, then use Refresh.",
    },
    {
      case: "open read-only",
      access: "read-only" as const,
      later: project(chessId, "chess"),
      text: "Open, read-only. Another Ragnarok window is using it.",
    },
  ])("AF-B3: keeps each part of the state line whole ($case)", async (row) => {
    const { user } = await openChess(
      [listOf(project(chessId, "chess")), listOf(row.later)],
      {},
      row.access,
    );
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    const open = await openButton("chess");
    await waitFor(() => expect(stateLine(open).text).toBe(row.text));
    expect(stateLine(open)).toEqual({ text: row.text, split: 0 });
    expect(within(rowOf(open)).queryByText("Read-write")).toBeNull();
  });

  it("AF-B3: keeps each part of the state line whole (listed, not open)", async () => {
    renderWithList(listOf(project(chessId, "chess")));
    expect(stateLine(await openButton("chess"))).toEqual({ text: "Ready to open", split: 0 });
  });

  it("SL-B3: marks a Project shown in safe mode as current, still openable and removable", async () => {
    const corrupt = {
      status: "corrupt",
      diagnostic: { code: "DATABASE_CORRUPT", message: "Database corrupt." },
    };
    exposeApi(
      readyApi({
        listProjects: async () =>
          listOf(project(chessId, "old-db", { storage: safeMode("corrupt") })),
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
            canonicalHealth: corrupt,
            runtimeHealth: { status: "healthy" },
          }),
      }),
    );
    render(<App />);
    await userEvent.setup().click(await openButton("old-db"));
    await screen.findByRole("heading", { level: 2, name: "Project old-db" });
    const open = await openButton("old-db");
    expect(open.getAttribute("aria-current")).toBe("true");
    expect(within(open).getByText("Saved data is damaged.")).toBeTruthy();
    expect(toneOf(open)).toBe("broken");
    expect(open.hasAttribute("disabled")).toBe(false);
    const remove = screen.getByRole("button", { name: "Remove old-db from list" });
    expect(remove.getAttribute("aria-disabled")).toBeNull();
  });

  it("SL-B3: marks the Project still in view after a failed release, in blood", async () => {
    const message = "Project activation resources could not be released.";
    const { user } = await openChess(
      [listOf(project(chessId, "chess"), project(secondId, "maxreps"))],
      {
        switchProject: async (request) =>
          decodeStrict(CanonicalProjectSwitchResultSchema, {
            status: "release-failed",
            request,
            diagnostic: { code: "PROJECT_STORAGE_RELEASE_FAILED", message, retryable: true },
          }),
      },
    );
    await user.click(await openButton("maxreps"));
    await screen.findByText(message);
    const open = await openButton("chess");
    expect(open.getAttribute("aria-current")).toBe("true");
    // MG-B6: only the Project in view is current.
    expect((await openButton("maxreps")).getAttribute("aria-current")).toBeNull();
    expect(toneOf(open)).toBe("blood");
    expect(within(open).getByText("Couldn't be closed. Nothing can be saved in it.")).toBeTruthy();
    expect(within(open).queryByText("Ready to open")).toBeNull();
    expect(open.hasAttribute("disabled")).toBe(false);
    const remove = screen.getByRole("button", { name: "Remove chess from list" });
    expect(remove.getAttribute("aria-disabled")).toBeNull();
  });
});

/** The workspace's one hidden polite live paragraph: what the app announces. */
function announced(): string | null {
  const live = [...document.querySelectorAll('p[aria-live="polite"]')].find(
    (paragraph) => paragraph.id === "" && paragraph.closest("aside") === null,
  );
  if (live === undefined) throw new Error("The live paragraph is missing.");
  return live.textContent;
}

const busyWords = "A Project is being opened or updated. Try again when it finishes.";
const refreshButton = () => screen.findByRole("button", { name: "Refresh" });
/** A call that never answers. */
const pending = <Answer,>() => new Promise<Answer>(() => undefined);

describe("Projects list: Refresh", () => {
  it("SL-B5: stays focusable while the list loads, reads nothing and says why", async () => {
    const listProjects = vi.fn(() => pending<ProjectListResult>());
    exposeApi(readyApi({ listProjects }));
    render(<App />);
    const refresh = await refreshButton();
    await waitFor(() => expect(refresh.getAttribute("aria-disabled")).toBe("true"));
    expect(refresh.hasAttribute("disabled")).toBe(false);
    await userEvent.setup().click(refresh);
    expect(listProjects).toHaveBeenCalledTimes(1);
    expect(announced()).toBe("Loading saved Projects…");
  });

  it("SL-B5: says a Project is being opened, and reads nothing", async () => {
    const listProjects = vi.fn(async () => listOf(project(chessId, "chess")));
    exposeApi(readyApi({ listProjects, activateProject: () => pending() }));
    render(<App />);
    const user = userEvent.setup();
    await user.click(await openButton("chess"));
    const refresh = await refreshButton();
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    expect(refresh.hasAttribute("disabled")).toBe(false);
    await user.click(refresh);
    expect(listProjects).toHaveBeenCalledTimes(1);
    expect(announced()).toBe(busyWords);
  });

  it("SL-B5: says that Ragnarok is not ready, and reads nothing", async () => {
    const listProjects = vi.fn(async () => listOf(project(chessId, "chess")));
    exposeApi(
      readyApi({
        listProjects,
        getHarnessStatus: async () => ({ state: "starting", attempt: 1 }),
      }),
    );
    render(<App />);
    const refresh = await refreshButton();
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    expect(refresh.hasAttribute("disabled")).toBe(false);
    await userEvent.setup().click(refresh);
    expect(listProjects).not.toHaveBeenCalled();
    expect(announced()).toBe(notReady);
  });

  it("SL-B5: reads the list once when nothing stops it", async () => {
    const listProjects = vi.fn(async () => listOf(project(chessId, "chess")));
    exposeApi(readyApi({ listProjects }));
    render(<App />);
    await openButton("chess");
    const refresh = await refreshButton();
    expect(refresh.getAttribute("aria-disabled")).toBeNull();
    await userEvent.setup().click(refresh);
    await openButton("chess");
    expect(listProjects).toHaveBeenCalledTimes(2);
  });
});

describe("Projects list: a list that could not be read", () => {
  const unread: ProjectListResult[] = [
    { status: "broken", code: "PROJECT_LIST_TRANSPORT_FAILED" },
    { status: "broken", code: "INTERNAL_FAILURE" },
    { status: "unavailable", code: "PROJECT_LIST_UNAVAILABLE" },
    { status: "pending-recovery", code: "REGISTRY_MISSING_WITH_WITNESS" },
    { status: "pending-recovery", code: "OBSERVER_CLEANUP_UNCONFIRMED" },
    { status: "rejected", code: "REGISTRATION_IDEMPOTENCY_CONFLICT" },
    { status: "cancelled" },
  ];

  it.each(unread)(
    "SL-B6: says so in a notice with its reference and its own button ($status $code)",
    async (answer) => {
      const listProjects = vi.fn(async () => answer);
      exposeApi(readyApi({ listProjects }));
      render(<App />);
      const alert = await screen.findByRole("alert");
      expect(within(alert).getByText("Projects could not be read").tagName).toBe("STRONG");
      expect(within(alert).getByText("Use Refresh to try again.")).toBeTruthy();
      const reference = "code" in answer ? `Reference: ${answer.code}` : "Request cancelled";
      expect(within(alert).getByText(reference)).toBeTruthy();
      if (!("code" in answer)) expect(alert.textContent).not.toContain("Reference");
      // The busy notice is for a busy registry only.
      expect(screen.queryByText("Saved Projects are busy")).toBeNull();
      const retry = within(alert).getByRole("button", { name: "Refresh to try again" });
      expect(retry.getAttribute("aria-disabled")).toBeNull();
      await userEvent.setup().click(retry);
      await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(2));
    },
  );
});

describe("Projects list: the read-failure notice's own button", () => {
  it("SL-B6: moves focus to the Projects heading when the notice's button starts a read", async () => {
    const answers: Promise<ProjectListResult>[] = [
      Promise.resolve({ status: "broken", code: "PROJECT_LIST_TRANSPORT_FAILED" }),
      pending<ProjectListResult>(),
    ];
    const listProjects = vi.fn(() => answers.shift() ?? pending<ProjectListResult>());
    exposeApi(readyApi({ listProjects }));
    render(<App />);
    const retry = await screen.findByRole("button", { name: "Refresh to try again" });
    retry.focus();
    await userEvent.setup().click(retry);
    await screen.findByText("Loading saved Projects…");
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2, name: "Projects" }),
    );
  });
});

describe("Projects: no Project in view", () => {
  it("SL-B8: says Choose a Project under the eclipse", async () => {
    renderWithList(listOf(project(chessId, "chess")));
    const heading = await screen.findByRole("heading", { level: 2, name: "Choose a Project" });
    expect(heading.id).toBe(workHeadingId);
    const centre = within(screen.getByRole("region", { name: "Project workspace" }));
    expect(
      centre.getByText(
        "Open a saved Project to continue its work, or add an existing repository. Access is checked when you open a Project.",
      ),
    ).toBeTruthy();
    // An image with an empty alt is decoration: it has no "img" role to find it by.
    const eclipse = heading.parentElement?.querySelector("img");
    expect(eclipse?.getAttribute("alt")).toBe("");
    expect(eclipse?.getAttribute("src")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "No Project selected" })).toBeNull();
  });
});

describe("Projects list: the scroll position", () => {
  const twoProjects = () => listOf(project(chessId, "chess"), project(secondId, "maxreps"));
  const railButton = (name: "Projects" | "Attention") =>
    within(screen.getByRole("navigation", { name: "Activity" })).getByRole("button", { name });
  const projectsHeading = () => screen.getByRole("heading", { level: 2, name: "Projects" });

  /** Renders the list and scrolls the Projects sidebar to 120. */
  async function renderScrolled() {
    renderWithList(twoProjects());
    await openButton("chess");
    sidebar().scrollTop = 120;
    return userEvent.setup();
  }

  it("SL-B9: keeps the position across a sidebar swap, with focus on the heading", async () => {
    const user = await renderScrolled();
    await user.click(railButton("Attention"));
    await user.click(railButton("Projects"));
    expect(sidebar().scrollTop).toBe(120);
    expect(document.activeElement).toBe(projectsHeading());
  });

  it("SL-B9: keeps the position when Attention is pressed twice", async () => {
    const user = await renderScrolled();
    await user.click(railButton("Attention"));
    await user.click(railButton("Attention"));
    await user.click(railButton("Projects"));
    expect(sidebar().scrollTop).toBe(120);
  });

  it("SL-B9: keeps the position when the title bar brings Projects back", async () => {
    const { user } = await openChess([twoProjects()]);
    sidebar().scrollTop = 120;
    await user.click(railButton("Attention"));
    await user.click(screen.getByRole("button", { name: "Project chess" }));
    expect(sidebar().scrollTop).toBe(120);
    expect(document.activeElement).toBe(projectsHeading());
  });

  it("SL-B9: leaves the position to the focused control on a flow's hand-back", async () => {
    exposeApi(readyApi({ listProjects: async () => twoProjects() }));
    render(<App />);
    const user = userEvent.setup();
    await openButton("chess");
    sidebar().scrollTop = 120;
    const remove = screen.getByRole("button", { name: "Remove chess from list" });
    await user.click(remove);
    // The removal is a modal sheet: the rail is behind it, so the sidebar never leaves the page.
    const cancels = within(await screen.findByRole("dialog")).getAllByRole("button", {
      name: "Cancel",
    });
    await user.click(cancels[1] as HTMLElement);
    await waitFor(() => expect(document.activeElement).toBe(remove));
    expect(sidebar().scrollTop).toBe(120);
  });

  it("SL-B9: starts a new window at the top", async () => {
    const user = await renderScrolled();
    await user.click(railButton("Attention"));
    cleanup();
    renderWithList(twoProjects());
    await openButton("chess");
    await user.click(railButton("Attention"));
    await user.click(railButton("Projects"));
    expect(sidebar().scrollTop).toBe(0);
  });
});

describe("Projects list: answers that must not be mistaken", () => {
  it("TG-B7: shows a rejected list call as a read failure", async () => {
    const listProjects = vi
      .fn(async () => listOf(project(chessId, "chess")))
      .mockRejectedValueOnce(new Error("The preload call rejected."));
    exposeApi(readyApi({ listProjects }));
    render(<App />);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Projects could not be read")).toBeTruthy();
    expect(within(alert).getByText("Reference: PROJECT_LIST_TRANSPORT_FAILED")).toBeTruthy();
    expect(screen.queryByText(/No saved Projects yet/)).toBeNull();
    await userEvent
      .setup()
      .click(within(alert).getByRole("button", { name: "Refresh to try again" }));
    expect(await openButton("chess")).toBeTruthy();
  });

  it("TG-B8: offers no Remove on a Project without a repository", async () => {
    renderWithList(namedAndUnbound);
    await openButton("without a repository 22222222");
    const removes = screen.getAllByRole("button", { name: /^Remove / });
    expect(removes.map((remove) => remove.getAttribute("aria-label"))).toEqual([
      "Remove chess from list",
    ]);
  });

  it("TG-B8: says when an opened Project is not registered", async () => {
    exposeApi(
      readyApi({
        listProjects: async () => listOf(project(chessId, "chess")),
        activateProject: async (request) =>
          decodeStrict(CanonicalProjectActivationResultSchema, {
            status: "not-registered",
            request,
          }),
      }),
    );
    render(<App />);
    await userEvent.setup().click(await openButton("chess"));
    expect((await screen.findByRole("alert")).textContent).toBe("This Project is not registered.");
    expect(screen.getByRole("heading", { level: 2, name: "Choose a Project" })).toBeTruthy();
  });

  /** What follows the failed open; `reconnect` tells the app of a new harness connection. */
  const followUps: ReadonlyArray<
    Readonly<{ what: string; follow(reconnect: () => Promise<void>): Promise<unknown> }>
  > = [
    {
      what: "a later open that works",
      follow: async () => {
        await userEvent.setup().click(await openButton("chess"));
        return screen.findByRole("textbox", { name: "Message" });
      },
    },
    {
      what: "a new harness connection",
      follow: async (reconnect) => {
        await reconnect();
        return openButton("maxreps");
      },
    },
  ];
  it.each(followUps)("MG-B1: clears a failed open's error after $what", async ({ follow }) => {
    let tell = (_status: HarnessStatus): void => undefined;
    exposeApi(
      readyApi({
        listProjects: async () => listOf(project(chessId, "chess"), project(secondId, "maxreps")),
        activateProject: async (request) =>
          request.projectId === chessId
            ? activeWith("read-write")(request)
            : decodeStrict(CanonicalProjectActivationResultSchema, {
                status: "not-registered",
                request,
              }),
        subscribeHarnessStatus: (listener) => {
          tell = listener;
          return () => undefined;
        },
      }),
    );
    render(<App />);
    await userEvent.setup().click(await openButton("maxreps"));
    expect((await screen.findByRole("alert")).textContent).toBe("This Project is not registered.");
    await follow(() => act(async () => tell({ ...readyStatus, attempt: 2 })));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    { status: "broken", code: "REGISTRY_BUSY" },
    { status: "unavailable", code: "REGISTRY_CORRUPT" },
  ] as const)("TG-B9: reads a list answered $status $code as a read failure", async (answer) => {
    renderWithList(wireListAnswer(answer));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Projects could not be read")).toBeTruthy();
    expect(within(alert).getByText(`Reference: ${answer.code}`)).toBeTruthy();
    expect(screen.queryByText("Saved Projects are busy")).toBeNull();
    expect((await addButton()).getAttribute("aria-disabled")).toBeNull();
  });
});

/** What a row says: its whole state line, and its tone. */
function rowSays(name: string) {
  const open = screen.getByRole("button", { name: `Open Project ${name}` });
  return [open.querySelector(`.${sidebarStyles["state"]}`)?.textContent, toneOf(open)];
}

const updateDue = safeMode("migration-required");
const missingFolder = { status: "missing", code: "REPOSITORY_NOT_FOUND" };
const folderNotFound = "Folder not found. Put it back, then use Refresh.";

describe("Projects list: what a row says", () => {
  it.each([
    { what: "healthy", name: "chess", storage: healthy, line: "Ready to open" },
    { what: "due its update", name: "chess", storage: updateDue, line: "Updates when opened" },
    {
      what: "healthy, without a repository",
      name: undefined,
      storage: healthy,
      line: "Ready to open",
    },
    {
      what: "due its update, without a repository",
      name: undefined,
      storage: updateDue,
      line: "Updates when opened",
    },
  ])("B1: a Project that is $what looks calm", async ({ name, storage, line }) => {
    renderWithList(listOf(project(chessId, name, { storage })));
    const shown = name ?? "without a repository 4a352605";
    await openButton(shown);
    expect(rowSays(shown)).toEqual([line, "accepted"]);
  });

  it.each([
    { location: missingFolder, line: folderNotFound },
    {
      location: { status: "changed", code: "REPOSITORY_IDENTITY_CHANGED" },
      line: "A different folder is in its place. Put the original back, then use Refresh.",
    },
    {
      location: { status: "unavailable", code: "REPOSITORY_INACCESSIBLE" },
      line: "Windows denied access to its folder. Check the folder's permissions.",
    },
    {
      location: { status: "unavailable", code: "IDENTITY_CAPABILITY_UNAVAILABLE" },
      line: "Its folder is on a drive Ragnarok doesn't support.",
    },
    {
      location: { status: "invalid", code: "OBSERVATION_INVALID" },
      line: "A file is where its folder was. Put the folder back, then use Refresh.",
    },
    {
      location: { status: "broken", code: "INTERNAL_FAILURE" },
      line: "Its folder couldn't be checked. Use Refresh to try again.",
      alone: "blood",
      before: "blood",
    },
  ])(
    "B2: says what is wrong with a folder that is $location.status ($location.code)",
    async ({ location, line, alone = "dim", before = "amber" }) => {
      renderWithList(
        listOf(
          project(chessId, "chess", { location }),
          project(secondId, "beta", { location, storage: updateDue }),
          project(thirdId, "gamma", { location, storage: safeMode("corrupt") }),
        ),
      );
      await openButton("chess");
      expect(rowSays("chess")).toEqual([line, alone]);
      // An update that waits is no fault, and never a calm line over the folder's.
      expect(rowSays("beta")).toEqual([line, alone]);
      // The damaged data waits behind it: the folder's sentence gives the tone.
      expect(rowSays("gamma")).toEqual([line, before]);
    },
  );

  it("B2: shows only the folder's fault, in its tone, until the data fault's turn comes", async () => {
    const storage = safeMode("corrupt");
    const unread = safeMode("unavailable");
    const app = await startSession(
      chess({ location: missingFolder, storage }),
      beta({ location: missingFolder, storage: unread }),
    );
    expect(rowSays("chess")).toEqual([folderNotFound, "amber"]);
    expect(rowSays("beta")).toEqual([folderNotFound, "amber"]);
    await app.refresh(chess({ storage }), beta({ storage: unread }));
    expect(rowSays("chess")).toEqual(["Saved data is damaged. Open it to see why.", "broken"]);
    expect(rowSays("beta")).toEqual([
      "Saved data can't be read right now. Use Refresh to try again.",
      "blood",
    ]);
  });

  const seeWhy = "Open it to see why.";
  const unknownProblem = "Saved data has an unknown problem. Open it for details.";
  /** Each database fault, the worst first, with its row's sentence and tone. */
  const databaseFaults = [
    ["corrupt", `Saved data is damaged. ${seeWhy}`, "broken"],
    ["identity-conflict", `Saved data doesn't match this Project. ${seeWhy}`, "broken"],
    ["missing", `Some saved data is missing. ${seeWhy}`, "broken"],
    ["broken", unknownProblem, "broken"],
    ["recovery-required", `Saved data needs repair. ${seeWhy}`, "blood"],
    ["unsupported-newer", "Saved by a newer Ragnarok. Update Ragnarok to open it.", "amber"],
    ["unavailable", "Saved data can't be read right now. Use Refresh to try again.", "blood"],
  ] as const;
  const newRuntime = "Saved data needs an update this version can't make.";
  const databases = (canonical: string, runtime: string) => ({ ...safeMode(canonical), runtime });

  it.each(databaseFaults)(
    "B3: says that a database is %s, whichever it is",
    async (fault, line, tone) => {
      renderWithList(
        listOf(
          project(chessId, "chess", { storage: databases(fault, "healthy") }),
          project(secondId, "beta", { storage: databases("healthy", fault) }),
          // The update that waits is no fault: the other database speaks.
          project(thirdId, "gamma", { storage: databases("migration-required", fault) }),
          project(registeredId, undefined, { storage: databases(fault, "healthy") }),
        ),
      );
      await openButton("chess");
      for (const name of ["chess", "beta", "gamma", "without a repository 11111111"])
        expect(rowSays(name)).toEqual([line, tone]);
    },
  );

  it.each([
    ...databaseFaults.slice(1).map(([lower], index) => ({
      upper: databaseFaults[index] ?? databaseFaults[0],
      lower,
    })),
    { upper: databaseFaults[0], lower: "unsupported-newer" },
    { upper: databaseFaults[0], lower: "unavailable" },
  ])("B3: lets $upper.0 speak before $lower, whichever has it", async ({ upper, lower }) => {
    const [worse, line, tone] = upper;
    renderWithList(
      listOf(
        project(chessId, "chess", { storage: databases(worse, lower) }),
        project(secondId, "beta", { storage: databases(lower, worse) }),
      ),
    );
    await openButton("chess");
    expect(rowSays("chess")).toEqual([line, tone]);
    expect(rowSays("beta")).toEqual([line, tone]);
  });

  it.each([
    { canonical: "healthy", line: newRuntime, tone: "broken" },
    { canonical: "migration-required", line: newRuntime, tone: "broken" },
    { canonical: "unavailable", line: newRuntime, tone: "broken" },
    { canonical: "unsupported-newer", line: databaseFaults[5][1], tone: "amber" },
  ])(
    "B3: knows no update for the runtime database, beside a canonical one that is $canonical",
    async ({ canonical, line, tone }) => {
      const storage = databases(canonical, "migration-required");
      renderWithList(listOf(project(chessId, "chess", { storage })));
      await openButton("chess");
      expect(rowSays("chess")).toEqual([line, tone]);
    },
  );

  it.each([
    {
      what: "unavailable",
      storage: unavailableStorage,
      line: "Saved data can't be read right now. Use Refresh to try again.",
      tone: "blood",
    },
    {
      what: "broken",
      storage: brokenStorage,
      line: "Saved data couldn't be checked. Use Refresh to try again.",
      tone: "blood",
    },
    {
      what: "not registered",
      storage: { status: "not-registered" },
      line: "No saved data was found for it.",
      tone: "broken",
    },
    {
      what: "in safe mode with no fault named",
      storage: safeMode("healthy"),
      line: unknownProblem,
      tone: "broken",
    },
  ])("B3: says that the whole storage is $what", async ({ storage, line, tone }) => {
    renderWithList(listOf(project(chessId, "chess", { storage })));
    await openButton("chess");
    expect(rowSays("chess")).toEqual([line, tone]);
  });

  it("B3: says that an update a crash interrupted needs repair, until opening repairs it", async () => {
    const storage = databases("recovery-required", "recovery-required");
    const app = await startSession(chess({ storage }));
    expect(rowSays("chess")).toEqual([`Saved data needs repair. ${seeWhy}`, "blood"]);
    await app.press("chess");
    await app.answer("activate", needsUpdate);
    expect(rowSays("chess")).toEqual(["Updating now…", "frost"]);
    await app.answer("upgrade", upgraded);
    await app.answer("activate", opens());
    await app.lists(chess());
    expect(rowSays("chess")).toEqual(isOpen);
  });

  it("B3: still says that it needs repair when the opening found the same", async () => {
    const app = await startSession(chess({ storage: safeMode("recovery-required") }));
    await app.press("chess");
    await app.answer("activate", opensSafely("recovery-required"));
    expect(rowSays("chess")).toEqual(["Saved data needs repair.", "blood"]);
  });
});

describe("Projects list: its own words", () => {
  it.each([{ location: present }, { location: missingFolder }])(
    "B7: says that adding was interrupted, with a folder that is $location.status",
    async ({ location }) => {
      renderWithList(listOf(project(chessId, "chess", { incomplete: true, location })));
      await openButton("chess");
      expect(rowSays("chess")).toEqual([
        "Adding it was interrupted, so it can't be opened.",
        "broken",
      ]);
    },
  );

  it("B8: says that Ragnarok is not ready, in the list and at a blocked Refresh", async () => {
    exposeApi(readyApi({ getHarnessStatus: async () => ({ state: "starting", attempt: 1 }) }));
    render(<App />);
    expect(await within(sidebar()).findByText(notReady)).toBeTruthy();
    await userEvent.setup().click(await refreshButton());
    expect(announced()).toBe(notReady);
  });

  it("B8: says that the saved list is damaged", async () => {
    renderWithList({ status: "broken", code: "REGISTRY_CORRUPT" });
    const alert = within(await screen.findByRole("alert"));
    expect(alert.getByText("Saved Projects can't be read")).toBeTruthy();
    expect(
      alert.getByText(
        "The saved list is damaged, or a newer Ragnarok wrote it. Nothing was changed or reset.",
      ),
    ).toBeTruthy();
  });
});

/** Makes a call's answer from its request; without one the call fails. */
type MakeAnswer = (request: unknown) => object;
type ProjectCall = "list" | "activate" | "switch" | "upgrade";

/**
 * The app over these Projects, with every Project call held until the test answers it. The add
 * flow answers by itself, with `answers` in place of its defaults.
 */
async function startWithAdd(answers: Parameters<typeof registrationApi>[0], ...projects: object[]) {
  const held: Record<ProjectCall, Array<(make: MakeAnswer | undefined) => void>> = {
    list: [],
    activate: [],
    switch: [],
    upgrade: [],
  };
  const hold =
    <Answer,>(call: ProjectCall, decode: (answer: object) => Answer) =>
    (request?: unknown) =>
      new Promise<Answer>((resolve, reject) => {
        held[call].push((make) => {
          if (make === undefined) reject(new Error(`The ${call} call failed.`));
          else resolve(decode(make(request)));
        });
      });
  let tell = (_status: HarnessStatus): void => undefined;
  exposeApi(
    registrationApi(answers, undefined, {
      listProjects: hold("list", (answer) => decodeStrict(ProjectListResultSchema, answer)),
      activateProject: hold("activate", (answer) =>
        decodeStrict(CanonicalProjectActivationResultSchema, answer),
      ),
      switchProject: hold("switch", (answer) =>
        decodeStrict(CanonicalProjectSwitchResultSchema, answer),
      ),
      upgradeProject: hold("upgrade", (answer) => decodeStrict(ProjectUpgradeResultSchema, answer)),
      subscribeHarnessStatus: (listener) => {
        tell = listener;
        return () => undefined;
      },
    }).api,
  );
  render(<App />);
  const user = userEvent.setup();
  /** Settles the oldest call of its kind that still waits. */
  const settle = async (call: ProjectCall, make: MakeAnswer | undefined) => {
    await waitFor(() => expect(held[call].length).toBeGreaterThan(0));
    await act(async () => held[call].shift()?.(make));
  };
  const lists = (...listed: object[]) => settle("list", () => listOf(...listed));
  await lists(...projects);
  return {
    user,
    press: async (name: string) => user.click(await openButton(name)),
    answer: (call: Exclude<ProjectCall, "list">, make: MakeAnswer) => settle(call, make),
    lose: (call: ProjectCall) => settle(call, undefined),
    lists,
    refresh: async (...listed: object[]) => {
      await user.click(screen.getByRole("button", { name: "Refresh" }));
      await lists(...listed);
    },
    /** A new harness connection; its own list read waits. */
    reconnect: () => act(async () => tell({ ...readyStatus, attempt: 2 })),
    /** Presses the buttons with these exact names, in order. */
    pressAll: async (...buttons: string[]) => {
      for (const name of buttons) await user.click(await screen.findByRole("button", { name }));
    },
  };
}
const startSession = (...projects: object[]) => startWithAdd({}, ...projects);

const opens =
  (access: "read-write" | "read-only" = "read-write"): MakeAnswer =>
  (request) => ({
    status: "active",
    request,
    access,
    activationId: chessId,
    writerGeneration: access === "read-write" ? 1 : null,
    ...(access === "read-only"
      ? { diagnostic: { code: "WRITER_UNAVAILABLE", message: "In use.", retryable: true } }
      : {}),
  });

const chess = (overrides?: Parameters<typeof project>[2]) => project(chessId, "chess", overrides);
const beta = (overrides?: Parameters<typeof project>[2]) => project(secondId, "beta", overrides);

describe("Projects list: what the open Project's row says", () => {
  it.each([
    { access: "read-write", line: "Open" },
    { access: "read-only", line: "Open, read-only. Another Ragnarok window is using it." },
  ] as const)("B4: says that it is open ($access)", async ({ access, line }) => {
    const app = await startSession(chess());
    await app.press("chess");
    await app.answer("activate", opens(access));
    expect(rowSays("chess")).toEqual([line, "frost"]);
  });

  it("B4: does not mention an update that the list still waits for", async () => {
    const app = await startSession(chess({ storage: updateDue }));
    await app.press("chess");
    await app.answer("activate", opens());
    expect(rowSays("chess")).toEqual(["Open", "frost"]);
    await app.refresh(chess({ storage: updateDue }));
    expect(rowSays("chess")).toEqual(["Open", "frost"]);
  });

  it.each([
    {
      what: "folder, open read-write",
      access: "read-write",
      later: { location: missingFolder },
      line: folderNotFound,
      tone: "amber",
    },
    {
      what: "folder, open read-only",
      access: "read-only",
      later: { location: missingFolder },
      line: folderNotFound,
      tone: "amber",
    },
    {
      what: "saved data",
      access: "read-write",
      later: { storage: safeMode("corrupt") },
      line: "Saved data is damaged.",
      tone: "broken",
    },
  ] as const)(
    "B4: says a known fault in place of that it is open ($what)",
    async ({ access, later, line, tone }) => {
      const app = await startSession(chess());
      await app.press("chess");
      await app.answer("activate", opens(access));
      await app.refresh(chess(later));
      expect(rowSays("chess")).toEqual([line, tone]);
      expect((await openButton("chess")).getAttribute("aria-current")).toBe("true");
    },
  );

  it("B4: shows one fault after the other, and that it is open once none is left", async () => {
    const app = await startSession(chess());
    await app.press("chess");
    await app.answer("activate", opens());
    await app.refresh(chess({ location: missingFolder, storage: unavailableStorage }));
    expect(rowSays("chess")).toEqual([folderNotFound, "amber"]);
    await app.refresh(chess({ storage: unavailableStorage }));
    expect(rowSays("chess")).toEqual([
      "Saved data can't be read right now. Use Refresh to try again.",
      "blood",
    ]);
    await app.refresh(chess());
    expect(rowSays("chess")).toEqual(["Open", "frost"]);
  });
});

/** An opening in safe mode, with this state of the canonical database. */
const opensSafely =
  (
    canonical: "migration-required" | "recovery-required" | "corrupt" | "unavailable" | "broken",
  ): MakeAnswer =>
  (request) => ({
    status: "safe-mode",
    request,
    identity: {
      storageId: null,
      generationId: null,
      canonicalDatabaseLineageId: null,
      runtimeDatabaseLineageId: null,
    },
    canonicalHealth: {
      status: canonical,
      diagnostic: {
        code: `DATABASE_${canonical.replaceAll("-", "_").toUpperCase()}`,
        message: `Database ${canonical}.`,
      },
    },
    runtimeHealth: { status: "healthy" },
  });
const needsUpdate = opensSafely("migration-required");
const refused: MakeAnswer = (request) => ({
  status: "rejected",
  request,
  diagnostic: { code: "REPOSITORY_NOT_FOUND", message: "Folder not found.", retryable: true },
});
const upgraded: MakeAnswer = (request) => ({
  status: "upgraded",
  request,
  sourceGenerationId: chessId,
  generationId: secondId,
  upgradeId: thirdId,
});
const updateFails: MakeAnswer = (request) => ({
  status: "failed",
  request,
  diagnostic: projectUpgradeDiagnostics.verificationFailed,
});

const notUpdated = ["Not updated yet. Open it again to try.", "blood"];
const notOpened = ["Opening it didn't finish. Open it again to try.", "blood"];
const isOpen = ["Open", "frost"];
const isReady = ["Ready to open", "accepted"];

type Session = Awaited<ReturnType<typeof startSession>>;

describe("Projects list: a Project's own update", () => {
  /** Opens chess, which needs its update, up to that update's answer. */
  async function chessUpdating() {
    const app = await startSession(chess({ storage: updateDue }), beta());
    await app.press("chess");
    await app.answer("activate", needsUpdate);
    return app;
  }

  it("B5: says that it runs, and after a failure is not calm until its next try answers", async () => {
    const app = await chessUpdating();
    expect(rowSays("chess")).toEqual(["Updating now…", "frost"]);
    expect(rowSays("beta")).toEqual(isReady);
    await app.answer("upgrade", updateFails);
    expect(rowSays("chess")).toEqual(notUpdated);
    await app.refresh(chess({ storage: updateDue }), beta());
    expect(rowSays("chess")).toEqual(notUpdated);
    await app.press("chess");
    expect(rowSays("chess")).toEqual(notUpdated);
    await app.answer("activate", opens());
    expect(rowSays("chess")).toEqual(isOpen);
  });

  it("B5: keeps a failed update's line while another Project opens, and after it opened", async () => {
    const app = await chessUpdating();
    await app.answer("upgrade", updateFails);
    await app.press("beta");
    expect(rowSays("chess")).toEqual(notUpdated);
    await app.answer("activate", opens());
    expect(rowSays("beta")).toEqual(isOpen);
    expect(rowSays("chess")).toEqual(notUpdated);
  });

  it.each<{ what: string; end(app: Session): Promise<void> }>([
    {
      what: "says that it is not registered",
      end: (app) => app.answer("upgrade", (request) => ({ status: "not-registered", request })),
    },
    {
      what: "succeeds, and the Project still needs it",
      end: async (app) => {
        await app.answer("upgrade", upgraded);
        expect(rowSays("chess")).toEqual(["Updating now…", "frost"]);
        await app.answer("activate", needsUpdate);
      },
    },
  ])("B5: is not calm when the update $what", async ({ end }) => {
    const app = await chessUpdating();
    await end(app);
    expect(rowSays("chess")).toEqual(notUpdated);
  });

  it("B2: is amber for a folder fault while the centre shows the Project", async () => {
    const app = await chessUpdating();
    await app.answer("upgrade", updateFails);
    await app.refresh(chess({ storage: updateDue, location: missingFolder }), beta());
    expect(rowSays("chess")).toEqual([folderNotFound, "amber"]);
  });
});

const isDamaged = ["Saved data is damaged.", "broken"];

describe("Projects list: what an opening found", () => {
  it("B3: does not ask to open a Project with an unknown problem that is in view", async () => {
    const app = await startSession(chess({ storage: safeMode("broken") }));
    await app.press("chess");
    await app.answer("activate", opensSafely("broken"));
    expect(rowSays("chess")).toEqual(["Saved data has an unknown problem.", "broken"]);
  });

  it("B6: shows a fault that the opening found, also after another Project opened", async () => {
    const app = await startSession(chess(), beta());
    await app.press("chess");
    await app.answer("activate", opensSafely("corrupt"));
    expect(rowSays("chess")).toEqual(isDamaged);
    expect((await openButton("chess")).getAttribute("aria-current")).toBe("true");
    await app.press("beta");
    expect(rowSays("chess")).toEqual(isDamaged);
    await app.answer("activate", opens());
    expect(rowSays("beta")).toEqual(isOpen);
    expect(rowSays("chess")).toEqual(["Saved data is damaged. Open it to see why.", "broken"]);
  });
});

const notClosed = ["Couldn't be closed. Nothing can be saved in it.", "blood"];
const maybeOpen = ["It may still be open. Open it again to check.", "blood"];

/** A switch that answered with its target's opening. */
const switched =
  (target: MakeAnswer, sourceReleased = true): MakeAnswer =>
  (request) => ({
    status: "target-result",
    sourceReleased,
    request,
    target: target((request as { to: object }).to),
  });
/** A switch that did not get to its target. */
const switchStops =
  (status: string, code: string, retryable = false): MakeAnswer =>
  (request) => ({ status, request, diagnostic: { code, message: "It stopped.", retryable } });
const releaseFails = switchStops("release-failed", "PROJECT_STORAGE_RELEASE_FAILED", true);
const stale = switchStops("stale-activation", "PROJECT_ACTIVATION_STALE");
const switchBroken: MakeAnswer = (request) => ({
  status: "broken",
  request,
  diagnostic: projectUpgradeDiagnostics.harnessInternalFailure,
});
const openingBroken: MakeAnswer = (request) => ({
  status: "broken",
  request,
  diagnostic: { code: "PROJECT_STORAGE_BROKEN", message: "It broke.", retryable: false },
});

/** Opens chess, then presses `next`, whose switch waits for its answer. */
async function chessThen(next: "chess" | "beta", lists = [chess(), beta()]) {
  const app = await startSession(...lists);
  await app.press("chess");
  await app.answer("activate", opens());
  if (next === "beta") {
    await app.press("beta");
    return app;
  }
  // The open Project's own button works again only after a close that failed.
  await app.press("beta");
  await app.answer("switch", releaseFails);
  await app.press("chess");
  return app;
}

describe("Projects list: a Project that may still be open", () => {
  it("B11: says that it could not be closed, in view or not", async () => {
    const app = await chessThen("beta");
    await app.answer("switch", releaseFails);
    expect(rowSays("chess")).toEqual(notClosed);
    expect(rowSays("beta")).toEqual(isReady);
    await app.press("beta");
    expect(rowSays("chess")).toEqual(notClosed);
    await app.answer("switch", stale);
    expect((await openButton("chess")).getAttribute("aria-current")).toBeNull();
    expect(rowSays("chess")).toEqual(notClosed);
    expect(rowSays("beta")).toEqual(notOpened);
  });

  it.each<{ what: string; end(app: Session): Promise<void>; line: string[] }>([
    {
      what: "is stale",
      end: (app) => app.answer("switch", stale),
      line: maybeOpen,
    },
    {
      what: "finds no coordinator",
      end: (app) =>
        app.answer(
          "switch",
          switchStops("coordinator-unavailable", "PROJECT_COORDINATOR_UNAVAILABLE"),
        ),
      line: maybeOpen,
    },
    { what: "is broken", end: (app) => app.answer("switch", switchBroken), line: maybeOpen },
    { what: "gets no answer", end: (app) => app.lose("switch"), line: maybeOpen },
    {
      what: "finds nothing open",
      end: (app) => app.answer("switch", switchStops("inactive", "PROJECT_INACTIVE")),
      line: isReady,
    },
    {
      what: "finds another Project open",
      end: (app) => app.answer("switch", switchStops("project-mismatch", "PROJECT_NOT_ACTIVE")),
      line: isReady,
    },
    ...[refused, opens(), opensSafely("corrupt")].map((target, index) => ({
      what: `keeps it open and its target is ${["refused", "active", "in safe mode"][index]}`,
      end: (app: Session) => app.answer("switch", switched(target, false)),
      line: isOpen,
    })),
  ])("B11: says how it is after a switch that $what", async ({ end, line }) => {
    const app = await chessThen("beta");
    await end(app);
    expect(rowSays("chess")).toEqual(line);
    expect(rowSays("beta")).toEqual(notOpened);
  });

  it("B11: keeps its folder's fault amber while it may still be open", async () => {
    const app = await chessThen("beta");
    await app.answer("switch", switchBroken);
    await app.refresh(chess({ location: missingFolder }), beta());
    expect(rowSays("chess")).toEqual([folderNotFound, "amber"]);
  });

  it("B11: is ready again once another Project opened after a failed close", async () => {
    const app = await chessThen("beta");
    await app.answer("switch", releaseFails);
    expect(rowSays("chess")).toEqual(notClosed);
    await app.press("beta");
    await app.answer("switch", switched(opens()));
    expect(rowSays("beta")).toEqual(isOpen);
    expect(rowSays("chess")).toEqual(isReady);
  });

  it("B11: is ready again once another Project opened after an answer nobody can read", async () => {
    const app = await chessThen("beta");
    await app.answer("switch", switchBroken);
    expect(rowSays("chess")).toEqual(maybeOpen);
    await app.press("beta");
    expect(rowSays("chess")).toEqual(maybeOpen);
    await app.answer("activate", opens());
    expect(rowSays("beta")).toEqual(isOpen);
    expect(rowSays("chess")).toEqual(isReady);
  });

  it.each([
    { what: "closes and does not open", answer: switched(openingBroken), line: notOpened },
    { what: "does not close", answer: switched(refused, false), line: notClosed },
    { what: "is stale", answer: stale, line: notClosed },
    { what: "fails to close again", answer: releaseFails, line: notClosed },
  ])("B11: says how it is when, opened again itself, it $what", async ({ answer, line }) => {
    const app = await chessThen("chess");
    expect(rowSays("chess")).toEqual(notClosed);
    await app.answer("switch", answer);
    expect(rowSays("chess")).toEqual(line);
  });
});

describe("Projects list: the newest thing the app saw", () => {
  const chessProject = { projectId: decodeStrict(ProjectIdSchema, chessId), name: "chess" };
  const addSteps = [
    "Add existing repository",
    "Trust and continue",
    "Run version check",
    "Allow 6 queries",
  ];

  it("B9: takes a later list read over what the opening found", async () => {
    const app = await startSession(chess(), beta());
    await app.press("chess");
    await app.answer("activate", opensSafely("unavailable"));
    expect(rowSays("chess")).toEqual([
      "Saved data can't be read right now. Use Refresh to try again.",
      "blood",
    ]);
    await app.refresh(chess(), beta());
    expect(rowSays("chess")).toEqual(isReady);
  });

  it("B9: takes a fault that a later list read found over a failed update", async () => {
    const app = await startSession(chess({ storage: updateDue }));
    await app.press("chess");
    await app.answer("activate", needsUpdate);
    await app.answer("upgrade", updateFails);
    await app.refresh(chess({ storage: safeMode("corrupt") }));
    expect(rowSays("chess")).toEqual(isDamaged);
  });

  it("B9: keeps what the opening found over a list read that started before it", async () => {
    const confirm = { status: "registered", ...chessProject } as const;
    const app = await startWithAdd({ confirm }, beta());
    await app.pressAll(...addSteps, "Confirm registration", "Open Project");
    await app.answer("activate", opensSafely("corrupt"));
    await app.lists(chess(), beta());
    const row = screen.getByRole("button", { name: "Open Project chess, new" });
    expect(within(row).getByText("Saved data is damaged.")).toBeTruthy();
    expect(toneOf(row)).toBe("broken");
    await app.refresh(chess(), beta());
    expect(within(await openButton("chess, new")).getByText("Ready to open")).toBeTruthy();
  });

  it("B9: has no data fault left once the Project opened", async () => {
    const app = await startSession(chess({ storage: unavailableStorage }), beta());
    await app.press("chess");
    await app.answer("activate", opens());
    expect(rowSays("chess")).toEqual(isOpen);
    await app.press("beta");
    await app.answer("switch", switched(opens()));
    expect(rowSays("chess")).toEqual(isReady);
  });

  it("B9: has no folder fault left once the Project opened, and opens again", async () => {
    const prepare = { status: "already-registered", ...chessProject } as const;
    const app = await startWithAdd({ prepare }, chess({ location: missingFolder }), beta());
    expect(rowSays("chess")).toEqual([folderNotFound, "dim"]);
    await app.pressAll(...addSteps, "Open chess");
    await app.answer("activate", opens());
    expect(rowSays("chess")).toEqual(isOpen);
    await app.press("beta");
    await app.answer("switch", switched(opens()));
    expect(rowSays("chess")).toEqual(isReady);
    expect((await openButton("chess")).hasAttribute("disabled")).toBe(false);
  });
});

describe("Projects list: an opening that did not finish", () => {
  const storageUnavailable: MakeAnswer = (request) => ({
    status: "unavailable",
    request,
    diagnostic: { code: "PROJECT_STORAGE_UNAVAILABLE", message: "Not now.", retryable: true },
  });

  it("B10: is not calm after an opening that was refused, and the centre says why", async () => {
    const app = await startSession(chess());
    await app.press("chess");
    expect(rowSays("chess")).toEqual(isReady);
    await app.answer("activate", refused);
    expect(rowSays("chess")).toEqual(notOpened);
    expect(screen.getByRole("alert").textContent).toBe("REPOSITORY_NOT_FOUND: Folder not found.");
    await app.refresh(chess());
    expect(rowSays("chess")).toEqual(notOpened);
    await app.refresh(chess({ location: missingFolder }));
    expect(rowSays("chess")).toEqual([folderNotFound, "amber"]);
  });

  it("B10: is not calm after an opening that got no answer", async () => {
    const app = await startSession(chess());
    await app.press("chess");
    await app.lose("activate");
    expect(rowSays("chess")).toEqual(notOpened);
    await app.press("chess");
    expect(rowSays("chess")).toEqual(notOpened);
    await app.answer("activate", opens());
    expect(rowSays("chess")).toEqual(isOpen);
  });

  it.each<{ what: string; end(app: Session): Promise<void> }>([
    { what: "gets no answer", end: (app) => app.lose("upgrade") },
    {
      what: "gets no answer when tried again",
      end: async (app) => {
        await app.answer("upgrade", updateFails);
        await app.pressAll("Try again");
        await app.lose("upgrade");
      },
    },
    {
      what: "works, and the opening after it gets no answer",
      end: async (app) => {
        await app.answer("upgrade", upgraded);
        await app.lose("activate");
      },
    },
    {
      what: "works, and the opening after it finds the saved data unavailable",
      end: async (app) => {
        await app.answer("upgrade", upgraded);
        await app.answer("activate", storageUnavailable);
      },
    },
  ])("B10: is not calm when the update $what", async ({ end }) => {
    const app = await startSession(chess({ storage: updateDue }));
    await app.press("chess");
    await app.answer("activate", needsUpdate);
    await end(app);
    expect(rowSays("chess")).toEqual(notOpened);
  });

  it("B10: blames only the Project whose update got no answer", async () => {
    const app = await chessThen("beta", [chess(), beta({ storage: updateDue })]);
    await app.answer("switch", switched(needsUpdate));
    await app.lose("upgrade");
    expect(rowSays("beta")).toEqual(notOpened);
    expect(rowSays("chess")).toEqual(isReady);
  });

  it("B5: keeps a failed update's line when another Project does not open", async () => {
    const app = await startSession(chess({ storage: updateDue }), beta());
    await app.press("chess");
    await app.answer("activate", needsUpdate);
    await app.answer("upgrade", updateFails);
    await app.press("beta");
    await app.answer("activate", refused);
    expect(rowSays("chess")).toEqual(notUpdated);
    expect(rowSays("beta")).toEqual(notOpened);
  });

  it("B10: forgets a failed opening with a new harness connection", async () => {
    const app = await startSession(chess());
    await app.press("chess");
    await app.lose("activate");
    expect(rowSays("chess")).toEqual(notOpened);
    await app.reconnect();
    await app.lists(chess());
    expect(rowSays("chess")).toEqual(isReady);
  });

  it("B10: forgets a failed close with a new harness connection", async () => {
    const app = await chessThen("beta");
    await app.answer("switch", releaseFails);
    expect(rowSays("chess")).toEqual(notClosed);
    await app.reconnect();
    await app.lists(chess(), beta());
    expect(rowSays("chess")).toEqual(isReady);
  });

  it.each<{ what: string; late(app: Session): Promise<void> }>([
    { what: "an answer", late: (app) => app.answer("switch", stale) },
    { what: "a failed call", late: (app) => app.lose("switch") },
  ])("B10: learns nothing from $what of the connection before", async ({ late }) => {
    const app = await chessThen("beta");
    await app.reconnect();
    await app.lists(chess(), beta());
    await late(app);
    expect(rowSays("chess")).toEqual(isReady);
    expect(rowSays("beta")).toEqual(isReady);
  });

  it.each([
    { what: "was refused", late: refused },
    { what: "found a fault", late: opensSafely("corrupt") },
  ])("B10: learns nothing from an opening before the connection that $what", async ({ late }) => {
    const app = await startSession(chess());
    await app.press("chess");
    await app.reconnect();
    await app.lists(chess());
    await app.answer("activate", late);
    expect(rowSays("chess")).toEqual(isReady);
  });
});
