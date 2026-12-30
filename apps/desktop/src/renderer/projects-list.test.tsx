import {
  CanonicalProjectActivationResultSchema,
  CanonicalProjectSwitchResultSchema,
  decodeStrict,
  type HarnessStatus,
  type ProjectListResult,
  ProjectListResultSchema,
} from "@slopstop/protocol";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { wireListAnswer } from "./add-repository/registration-fake.js";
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

  it("SL-B7: says to connect to the harness while it is not ready", async () => {
    exposeApi(readyApi({ getHarnessStatus: async () => ({ state: "starting", attempt: 1 }) }));
    render(<App />);
    expect(
      await within(sidebar()).findByText("Connect to the harness to read saved Projects."),
    ).toBeTruthy();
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
        "The Project registry is damaged or was written by a newer Ragnarok. Nothing was changed or reset.",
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
    expect(within(open).getByText("Storage healthy")).toBeTruthy();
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
    { location: { status: "present" }, tone: "accepted", state: "Storage healthy" },
    { location: { status: "not-bound" }, tone: "accepted", state: "Storage healthy" },
    {
      location: { status: "missing", code: "REPOSITORY_NOT_FOUND" },
      tone: "dim",
      state: "Repository missing",
    },
    {
      location: { status: "changed", code: "REPOSITORY_IDENTITY_CHANGED" },
      tone: "dim",
      state: "Repository changed",
    },
    {
      location: { status: "unavailable", code: "REPOSITORY_INACCESSIBLE" },
      tone: "dim",
      state: "Repository unavailable",
    },
    {
      location: { status: "invalid", code: "OBSERVATION_INVALID" },
      tone: "dim",
      state: "Repository invalid",
    },
    {
      location: { status: "broken", code: "INTERNAL_FAILURE" },
      tone: "dim",
      state: "Repository broken",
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
      tone: "amber",
    },
    { storage: { status: "not-registered" }, tone: "amber" },
    { storage: { status: "unavailable", code: "PROJECT_STORAGE_UNAVAILABLE" }, tone: "amber" },
    { storage: { status: "broken", code: "PROJECT_STORAGE_OWNER_FAILED" }, tone: "amber" },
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

  it("SL-B1: keeps amber for an incomplete registration whose repository is missing", async () => {
    renderWithList(
      listOf(
        project(chessId, "chess", {
          incomplete: true,
          location: { status: "missing", code: "REPOSITORY_NOT_FOUND" },
        }),
      ),
    );
    expect(toneOf(await openButton("chess"))).toBe("amber");
  });

  it("SL-B1: keeps dim when the repository is missing and storage is unavailable", async () => {
    renderWithList(
      listOf(
        project(chessId, "chess", {
          storage: { status: "unavailable", code: "PROJECT_STORAGE_UNAVAILABLE" },
          location: { status: "missing", code: "REPOSITORY_NOT_FOUND" },
        }),
      ),
    );
    expect(toneOf(await openButton("chess"))).toBe("dim");
  });

  it("SL-B1: gives an incomplete registration the amber tone", async () => {
    renderWithList(listOf(project(chessId, "chess", { incomplete: true })));
    const open = await openButton("chess");
    expect(toneOf(open)).toBe("amber");
    expect(within(open).getByText("Registration incomplete — recovery required")).toBeTruthy();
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
      const label = access === "read-write" ? "Read-write" : "Read-only";
      expect(stateLine(open).text).toBe(`Active · ${label}`);
      expect(within(rowOf(open)).queryByText("Storage healthy")).toBeNull();
      expect(open.getAttribute("aria-current")).toBe("true");
      expect(toneOf(open)).toBe("frost");
    },
  );

  it.each([
    {
      problem: "its repository is missing",
      change: { location: { status: "missing", code: "REPOSITORY_NOT_FOUND" } },
      line: "Active · Read-write · Repository missing",
    },
    {
      problem: "its storage is unavailable",
      change: { storage: { status: "unavailable", code: "PROJECT_STORAGE_UNAVAILABLE" } },
      line: "Active · Read-write · Storage unavailable",
    },
  ])("SL-B2: never hides the active row's problem when $problem", async ({ change, line }) => {
    const { user } = await openChess([
      listOf(project(chessId, "chess")),
      listOf(project(chessId, "chess", change)),
    ]);
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    const open = await openButton("chess");
    await waitFor(() => expect(stateLine(open).text).toBe(line));
    expect(toneOf(open)).toBe("amber");
    expect(open.getAttribute("aria-current")).toBe("true");
  });

  /** The state line of a row's button: its text, its part elements' texts, and their class. */
  function stateLine(open: HTMLElement) {
    const line = open.querySelector(`.${sidebarStyles["state"]}`);
    if (line === null) throw new Error("The row has no state line.");
    const parts = [...line.children];
    return {
      text: line.textContent,
      parts: parts.map((part) => part.textContent),
      whole: parts.map((part) => part.classList.contains(sidebarStyles["part"] ?? "")),
    };
  }
  const missing = { location: { status: "missing", code: "REPOSITORY_NOT_FOUND" } };
  it.each([
    {
      case: "open read-write, repository missing",
      access: "read-write" as const,
      later: project(chessId, "chess", missing),
      text: "Active · Read-write · Repository missing",
      parts: ["Active", "· Read-write", "· Repository missing"],
    },
    {
      case: "open read-only",
      access: "read-only" as const,
      later: project(chessId, "chess"),
      text: "Active · Read-only",
      parts: ["Active", "· Read-only"],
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
    expect(stateLine(open)).toEqual({
      text: row.text,
      parts: row.parts,
      whole: row.parts.map(() => true),
    });
    expect(within(rowOf(open)).queryByText("Read-write")).toBeNull();
  });

  it("AF-B3: keeps each part of the state line whole (listed, not open)", async () => {
    renderWithList(listOf(project(chessId, "chess")));
    expect(stateLine(await openButton("chess"))).toEqual({
      text: "Storage healthy",
      parts: ["Storage healthy"],
      whole: [true],
    });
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
    expect(within(open).getByText("Safe mode · Canonical corrupt")).toBeTruthy();
    expect(toneOf(open)).toBe("frost");
    expect(open.hasAttribute("disabled")).toBe(false);
    const remove = screen.getByRole("button", { name: "Remove old-db from list" });
    expect(remove.getAttribute("aria-disabled")).toBeNull();
  });

  it("SL-B3: marks the Project still in view after a failed release, in amber", async () => {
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
    expect(toneOf(open)).toBe("amber");
    expect(within(open).getByText("Release failed — writes unavailable")).toBeTruthy();
    expect(within(open).queryByText("Storage healthy")).toBeNull();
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

  it("SL-B5: says to connect while the harness is not ready, and reads nothing", async () => {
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
    expect(announced()).toBe("Connect to the harness to read saved Projects.");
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
