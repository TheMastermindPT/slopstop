import {
  CanonicalProjectActivationResultSchema,
  decodeStrict,
  type HarnessStatus,
  ProjectIdSchema,
  type ProjectListResult,
  ProjectListResultSchema,
  type ProjectRegistrationResult,
  ProjectRegistrationResultSchema,
  type RegistryBrokenCode,
} from "@slopstop/protocol";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { wireAnswer } from "../add-repository/registration-fake.js";
import { App } from "../app.js";
import { RunaIcon, type RunaIconName } from "../icons/runa-icon.js";
import { sheetHeadingId } from "../shell/focus-headings.js";
import { exposeApi, readyApi, watchFocus } from "../test-api.js";

/** Every code of a registry that cannot be read, listed apart from the protocol tuple. */
const damagedRegistryCodes = [
  "REGISTRY_SCHEMA_UNKNOWN",
  "REGISTRY_SCHEMA_NEWER",
  "REGISTRY_CORRUPT",
] as const;

const chess = decodeStrict(ProjectIdSchema, "11111111-1111-4111-8111-111111111111");
const maxreps = decodeStrict(ProjectIdSchema, "22222222-2222-4222-8222-222222222222");
const stuck = decodeStrict(ProjectIdSchema, "33333333-3333-4333-8333-333333333333");
const halted = decodeStrict(ProjectIdSchema, "44444444-4444-4444-8444-444444444444");

function entry(projectId: string, name: string, registration: "registered" | "incomplete") {
  return {
    registration,
    ...(registration === "incomplete" ? { code: "REGISTRATION_INCOMPLETE" } : {}),
    projectId,
    name,
    repositoryBindingId: projectId,
    workspaceId: projectId,
    access: "not-assessed",
    repositoryLocation: { status: "present" },
    storage: { status: "healthy", storageId: projectId, generationId: projectId },
  };
}

function listOf(...ids: string[]): ProjectListResult {
  const all = [
    entry(chess, "chess", "registered"),
    entry(maxreps, "maxreps", "registered"),
    entry(stuck, "stuck", "incomplete"),
    entry(halted, "halted", "incomplete"),
  ];
  return decodeStrict(ProjectListResultSchema, {
    status: "listed",
    projects: all.filter((project) => ids.includes(project.projectId)),
    hiddenCount: 0,
  });
}

function renderList(removals: ProjectRegistrationResult[], visible = [chess, maxreps, stuck]) {
  let shown = visible;
  const registerProject = vi.fn(async (): Promise<ProjectRegistrationResult> => {
    const result: ProjectRegistrationResult = removals.shift() ?? {
      status: "broken",
      code: "INTERNAL_FAILURE",
    };
    if (result.status === "removed") shown = shown.filter((id) => id !== result.projectId);
    return result;
  });
  exposeApi(readyApi({ listProjects: async () => listOf(...shown), registerProject }));
  render(<App />);
  return { registerProject, user: userEvent.setup() };
}

/** Renders the list with "chess" opened read-write. */
async function renderWithChessOpen(visible = [chess, maxreps, stuck]) {
  exposeApi(
    readyApi({
      listProjects: async () => listOf(...visible),
      activateProject: async (request) =>
        decodeStrict(CanonicalProjectActivationResultSchema, {
          status: "active",
          request,
          access: "read-write",
          activationId: chess,
          writerGeneration: 1,
        }),
    }),
  );
  render(<App />);
  const user = userEvent.setup();
  const open = await screen.findByRole("button", { name: "Open Project chess" });
  await user.click(open);
  await screen.findByRole("textbox", { name: "Message" });
  // The click left the pointer in the row of "chess"; each row starts with it outside.
  await user.unhover(open);
  return user;
}

/** The workspace's one hidden polite live paragraph: what the app announces. */
function announced(): string | null {
  const live = [...document.querySelectorAll('p[aria-live="polite"]')].find(
    (paragraph) => paragraph.id === "" && paragraph.closest("aside") === null,
  );
  if (live === undefined) throw new Error("The live paragraph is missing.");
  return live.textContent;
}

/** The element a blocked Remove names as its description. */
function reasonOf(remove: HTMLElement): HTMLElement {
  const reason = document.getElementById(remove.getAttribute("aria-describedby") ?? "");
  if (reason === null) throw new Error("The Remove names no reason in the page.");
  return reason;
}
const rowOf = (remove: HTMLElement) => remove.closest("li") ?? remove;
const interruptedReason =
  "Can't be removed: adding it was interrupted, and this version can't repair it.";
const interruptedAnnouncement =
  "This Project can't be removed: adding it was interrupted, and this version can't repair it.";

const removeButton = (name: string) =>
  screen.findByRole("button", { name: `Remove ${name} from list` });
const heading = (name: string) => screen.findByRole("heading", { level: 2, name });

describe("Remove from list", () => {
  it("keeps an incomplete registration in the list with its reason", async () => {
    const { user, registerProject } = renderList([]);
    const stuckRemove = await removeButton("stuck");
    expect(stuckRemove.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(interruptedReason)).toBeTruthy();
    await user.click(stuckRemove);
    expect(await screen.findByText(interruptedAnnouncement)).toBeTruthy();
    expect(registerProject).not.toHaveBeenCalled();
  });

  it("confirms in the workspace, hides the Project and moves focus to the next entry", async () => {
    const { user, registerProject } = renderList([{ status: "removed", projectId: chess }]);
    await user.click(await removeButton("chess"));
    expect(document.activeElement).toBe(await heading("Remove chess from the list?"));
    for (const line of [
      "It disappears from your Projects list.",
      "Its Ragnarok data stays saved on this computer.",
      "The repository and its files are not changed.",
      "Adding the same folder again brings this Project back: the same Project, not a copy.",
    ])
      expect(screen.getByText(line)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove from list" }));
    const note =
      "chess was removed from the list. Its data is still saved; adding its folder again brings it back.";
    const removed = await screen.findByText(note, { selector: "p[role=status]" });
    // SL-B8: the note shows above the heading, so it comes first in the page's order.
    expect(
      removed.compareDocumentPosition(await heading("Choose a Project")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(registerProject).toHaveBeenCalledWith({ step: "remove-from-list", projectId: chess });
    expect(screen.queryByRole("button", { name: "Open Project chess" })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Open Project maxreps" }),
    );
  });

  it("moves focus to Add when the last visible Project is removed", async () => {
    const { user } = renderList([{ status: "removed", projectId: chess }], [chess]);
    await user.click(await removeButton("chess"));
    await user.click(await screen.findByRole("button", { name: "Remove from list" }));
    await screen.findByText(/chess was removed from the list/, { selector: "p[role=status]" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add existing repository" }),
    );
  });

  it("cancels with Esc and returns focus to the entry's Remove button", async () => {
    const { user, registerProject } = renderList([]);
    await user.click(await removeButton("maxreps"));
    await heading("Remove maxreps from the list?");
    await user.keyboard("{Escape}");
    expect(await heading("Choose a Project")).toBeTruthy();
    expect(document.activeElement).toBe(await removeButton("maxreps"));
    expect(registerProject).not.toHaveBeenCalled();
  });

  it.each(damagedRegistryCodes)("treats a damaged registry as not updatable (%s)", async (code) => {
    const { user } = renderList([{ status: "broken", code }]);
    await user.click(await removeButton("chess"));
    await user.click(await screen.findByRole("button", { name: "Remove from list" }));
    expect(document.activeElement).toBe(await heading("Saved Projects can't be updated"));
    expect(screen.getByText(`Reference: ${code}`)).toBeTruthy();
  });

  it("does not treat an internal removal failure as a damaged registry", async () => {
    const { user } = renderList([{ status: "broken", code: "INTERNAL_FAILURE" }]);
    await user.click(await removeButton("chess"));
    await user.click(await screen.findByRole("button", { name: "Remove from list" }));
    // Since RS-B6 an internal failure is a result nobody can explain, still not a damaged registry.
    expect(document.activeElement).toBe(await heading("Ragnarok couldn't confirm what happened"));
    expect(screen.queryByRole("heading", { name: "Saved Projects can't be updated" })).toBeNull();
    expect(screen.getByText("Reference: INTERNAL_FAILURE")).toBeTruthy();
  });

  it("keeps busy and damaged registries distinct and the list unchanged", async () => {
    const { user } = renderList([
      { status: "unavailable", code: "REGISTRY_BUSY" },
      { status: "broken", code: "REGISTRY_CORRUPT" },
    ]);
    await user.click(await removeButton("chess"));
    await user.click(await screen.findByRole("button", { name: "Remove from list" }));
    expect(document.activeElement).toBe(await heading("chess wasn't removed"));
    expect(screen.getByText("Your list was not changed.")).toBeTruthy();
    expect(screen.getByText("Reference: REGISTRY_BUSY")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(document.activeElement).toBe(await heading("Saved Projects can't be updated"));
    expect(screen.getByText("Reference: REGISTRY_CORRUPT")).toBeTruthy();
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Back to Projects" }));
    });
    expect(document.activeElement).toBe(await removeButton("chess"));
    expect(screen.getByRole("button", { name: "Open Project chess" })).toBeTruthy();
  });

  it("SL-B4: gives the open Project's Remove no reason, and a press asks", async () => {
    const user = await renderWithChessOpen();
    const remove = await removeButton("chess");
    expect(remove.getAttribute("aria-disabled")).toBeNull();
    expect(remove.getAttribute("aria-describedby")).toBeNull();
    act(() => remove.focus());
    expect(rowOf(remove).querySelector("[id^=reason-]")).toBeNull();
    await user.click(remove);
    expect(await heading("Remove chess from the list?")).toBeTruthy();
    expect(announced()).toBe("");
  });

  it("SL-B4: shows a blocked Remove's reason on focus and on press, and announces it", async () => {
    const { user } = renderList([]);
    const remove = await removeButton("stuck");
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    const reason = reasonOf(remove);
    expect(reason.textContent).toBe(interruptedReason);
    expect(reason.hasAttribute("hidden")).toBe(true);
    act(() => remove.focus());
    expect(reason.hasAttribute("hidden")).toBe(false);
    act(() => remove.blur());
    expect(reason.hasAttribute("hidden")).toBe(true);
    await user.click(remove);
    expect(reason.hasAttribute("hidden")).toBe(false);
    expect(announced()).toBe(interruptedAnnouncement);
  });

  it("B2: shows the reason while the pointer is on Remove, not elsewhere in the row", async () => {
    const { user } = renderList([]);
    const remove = await removeButton("stuck");
    const reason = reasonOf(remove);
    await user.hover(rowOf(remove));
    expect(reason.hasAttribute("hidden")).toBe(true);
    await user.hover(remove);
    expect(reason.hasAttribute("hidden")).toBe(false);
    await user.hover(rowOf(remove));
    await waitFor(() => expect(reason.hasAttribute("hidden")).toBe(true));
  });

  it("SL-B4: keeps a pressed Remove's reason while it has focus, not after", async () => {
    const { user } = renderList([]);
    const remove = await removeButton("stuck");
    const reason = reasonOf(remove);
    await user.click(remove);
    await user.unhover(rowOf(remove));
    expect(document.activeElement).toBe(remove);
    expect(reason.hasAttribute("hidden")).toBe(false);
    act(() => remove.blur());
    await waitFor(() => expect(reason.hasAttribute("hidden")).toBe(true));
  });

  it("SL-B4: shows an incomplete Project's reason on demand and announces it", async () => {
    const { user } = renderList([]);
    const remove = await removeButton("stuck");
    const reason = reasonOf(remove);
    expect(reason.textContent).toBe(interruptedReason);
    expect(reason.hasAttribute("hidden")).toBe(true);
    await user.click(remove);
    expect(reason.hasAttribute("hidden")).toBe(false);
    expect(announced()).toBe(interruptedAnnouncement);
  });

  it("B7: says that an interrupted add is why Remove waits", async () => {
    const { user } = renderList([]);
    const remove = await removeButton("stuck");
    expect(reasonOf(remove).textContent).toBe(
      "Can't be removed: adding it was interrupted, and this version can't repair it.",
    );
    await user.click(remove);
    expect(announced()).toBe(
      "This Project can't be removed: adding it was interrupted, and this version can't repair it.",
    );
  });

  it("SL-B4: gives a free row's Remove no reason", async () => {
    renderList([]);
    const remove = await removeButton("maxreps");
    expect(remove.getAttribute("aria-describedby")).toBeNull();
    expect(rowOf(remove).querySelector("[id^=reason-]")).toBeNull();
  });

  it("SL-B4: shows one row's reason, not another blocked row's", async () => {
    const { user } = renderList([], [chess, stuck, halted]);
    const pointed = reasonOf(await removeButton("stuck"));
    const other = reasonOf(await removeButton("halted"));
    await user.hover(await removeButton("stuck"));
    expect(pointed.hasAttribute("hidden")).toBe(false);
    expect(other.hasAttribute("hidden")).toBe(true);
  });
});

const alpha = decodeStrict(ProjectIdSchema, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const beta = decodeStrict(ProjectIdSchema, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
const gamma = decodeStrict(ProjectIdSchema, "cccccccc-cccc-4ccc-8ccc-cccccccccccc");

type Listed = Readonly<{ projectId: string; name: string }>;
const alphaBeta: readonly Listed[] = [
  { projectId: alpha, name: "alpha" },
  { projectId: beta, name: "beta" },
];
const effectLines = [
  "It disappears from your Projects list.",
  "Its Ragnarok data stays saved on this computer.",
  "The repository and its files are not changed.",
  "Adding the same folder again brings this Project back: the same Project, not a copy.",
];
type RemovalAnswer = ProjectRegistrationResult | Promise<ProjectRegistrationResult>;

/**
 * Renders the app over `listed`. Each removal call takes the next of `removals` (the last one
 * repeats); a `removed` answer takes the Project out of the following list reads.
 */
function mountList(
  listed: readonly Listed[],
  removals: RemovalAnswer[] = [],
  api: Parameters<typeof readyApi>[0] = {},
) {
  let shown = listed;
  const registerProject = vi.fn(async (): Promise<ProjectRegistrationResult> => {
    const next = removals.length > 1 ? removals.shift() : removals[0];
    const result = await (next ?? { status: "broken", code: "INTERNAL_FAILURE" });
    if (result.status === "removed")
      shown = shown.filter((project) => project.projectId !== result.projectId);
    return result;
  });
  const listProjects = vi.fn(
    async (): Promise<ProjectListResult> =>
      decodeStrict(ProjectListResultSchema, {
        status: "listed",
        projects: shown.map((project) => entry(project.projectId, project.name, "registered")),
        hiddenCount: 0,
      }),
  );
  exposeApi(readyApi({ listProjects, registerProject, ...api }));
  render(<App />);
  return { user: userEvent.setup(), registerProject, listProjects };
}
const dialog = () => screen.getByRole("dialog");
const workspaceRegion = () => screen.getByRole("region", { name: "Project workspace" });
const never = <Answer,>() => new Promise<Answer>(() => undefined);

describe("Remove from list: the removal sheet", () => {
  it("RS-B1: opens the removal as one modal dialog over the Projects screen, named by its question", async () => {
    const { user } = mountList(alphaBeta);
    await user.click(await removeButton("beta"));
    const title = await heading("Remove beta from the list?");
    const dialogs = document.querySelectorAll("dialog");
    expect(dialogs).toHaveLength(1);
    const sheet = screen.getByRole("dialog", { name: "Remove beta from the list?" });
    expect(sheet).toBe(dialogs[0]);
    expect(sheet.hasAttribute("open")).toBe(true);
    expect(sheet.getAttribute("closedby")).toBe("none");
    expect(title.id).toBe(sheetHeadingId);
    expect(document.activeElement).toBe(title);
    expect(sheet.querySelector("header")?.textContent).toBe("beta");
    const flowName = within(sheet).getByText("Remove from list", { selector: "p" });
    expect(flowName.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      within(sheet)
        .getAllByRole("listitem")
        .map((line) => line.textContent?.trim()),
    ).toEqual(effectLines);
    expect(within(sheet).queryByText("Add existing repository")).toBeNull();
    expect(within(sheet).queryByText("Selected folder")).toBeNull();
    const behind = screen.getByText("Choose a Project", { selector: "h2" });
    expect(sheet.contains(behind)).toBe(false);
  });

  it("RS-B1: shows the short id in the head when two Projects share the name", async () => {
    const { user } = mountList([
      { projectId: alpha, name: "app" },
      { projectId: beta, name: "app" },
    ]);
    await user.click(await removeButton("app bbbbbbbb"));
    await heading("Remove app from the list?");
    const head = dialog().querySelector("header");
    expect(head?.querySelector("strong")?.textContent).toBe("app");
    expect(head?.querySelector("code")?.textContent).toBe("bbbbbbbb");
    expect(head?.textContent).toBe("app bbbbbbbb");
  });

  it("RS-B1: keeps the open Project's conversation behind the dialog", async () => {
    const { user } = mountList(alphaBeta, [], {
      activateProject: async (request) =>
        decodeStrict(CanonicalProjectActivationResultSchema, {
          status: "active",
          request,
          access: "read-write",
          activationId: alpha,
          writerGeneration: 1,
        }),
    });
    await user.click(await screen.findByRole("button", { name: "Open Project alpha" }));
    const message = await screen.findByRole("textbox", { name: "Message" });
    const conversation = screen.getByRole("heading", { name: "Project alpha" });
    await user.click(await removeButton("beta"));
    await heading("Remove beta from the list?");
    expect(document.contains(message)).toBe(true);
    expect(document.contains(conversation)).toBe(true);
    expect(dialog().contains(message)).toBe(false);
  });

  it("RS-B3: keeps a running removal's controls focusable, unavailable and saying why", async () => {
    const call = { answer: (_result: ProjectRegistrationResult): void => undefined };
    const answer = new Promise<ProjectRegistrationResult>((resolve) => {
      call.answer = resolve;
    });
    const { user, registerProject } = mountList(alphaBeta, [answer]);
    await user.click(await removeButton("beta"));
    const title = await heading("Remove beta from the list?");
    await user.click(within(dialog()).getByRole("button", { name: "Remove from list" }));
    expect(await within(dialog()).findByText("Removing from the list…")).toBe(
      within(dialog()).getByRole("status"),
    );
    const hint = within(dialog()).getByText("Running — cannot be cancelled");
    const controls = [
      within(dialog()).getByRole("button", { name: "Remove from list" }),
      ...within(dialog()).getAllByRole("button", { name: "Cancel" }),
    ];
    expect(controls).toHaveLength(3);
    for (const control of controls) {
      expect(control.getAttribute("aria-disabled")).toBe("true");
      expect(control.hasAttribute("disabled")).toBe(false);
      expect(control.getAttribute("aria-describedby")).toBe(hint.id);
      await user.click(control);
    }
    await user.keyboard("{Escape}{Escape}");
    expect(screen.getByRole("dialog", { name: "Remove beta from the list?" })).toBeTruthy();
    expect(document.contains(title)).toBe(true);
    expect(registerProject).toHaveBeenCalledTimes(1);
    expect(workspaceRegion().getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      call.answer({ status: "removed", projectId: beta });
      await answer;
    });
    await waitFor(() => expect(workspaceRegion().getAttribute("aria-busy")).toBe("false"));
  });

  it("RS-B3: says Esc cancels and has two Cancel buttons while idle", async () => {
    const { user } = mountList(alphaBeta, [never()]);
    await user.click(await removeButton("beta"));
    await heading("Remove beta from the list?");
    expect(within(dialog()).getByText("Esc cancels")).toBeTruthy();
    expect(within(dialog()).getAllByRole("button", { name: "Cancel" })).toHaveLength(2);
    // The primary button is last, in the page and in Tab order, as in the add flow's steps.
    expect(
      [...(dialog().querySelector("footer")?.querySelectorAll("button") ?? [])].map(
        (control) => control.textContent,
      ),
    ).toEqual(["Cancel", "Remove from list"]);
  });

  type User = ReturnType<typeof userEvent.setup>;
  const button = (name: string) => screen.getByRole("button", { name });
  const inDialog = (name: string) => within(dialog()).getByRole("button", { name });
  /** The dialog's two Cancel buttons: the head's, then the foot's. */
  const cancels = () => within(dialog()).getAllByRole("button", { name: "Cancel" });
  const activeAs = (projectId: string) => ({
    activateProject: async (request: object) =>
      decodeStrict(CanonicalProjectActivationResultSchema, {
        status: "active",
        request,
        access: "read-write",
        activationId: projectId,
        writerGeneration: 1,
      }),
  });
  /** A harness status the test changes when it chooses. */
  function drivenStatus() {
    let listener: ((status: HarnessStatus) => void) | undefined;
    const api: Parameters<typeof readyApi>[0] = {
      subscribeHarnessStatus: (next) => {
        listener = next;
        return () => undefined;
      },
    };
    return { api, becomes: (status: HarnessStatus) => act(() => listener?.(status)) };
  }
  const diagnostic = { code: "HARNESS_PROCESS_EXITED", message: "Harness exited." } as const;
  const degraded: HarnessStatus = { state: "degraded", attempt: 2, diagnostic };
  const three: readonly Listed[] = [...alphaBeta, { projectId: gamma, name: "gamma" }];
  const busyAnswer: ProjectRegistrationResult = { status: "unavailable", code: "REGISTRY_BUSY" };
  const corrupt: ProjectRegistrationResult = { status: "broken", code: "REGISTRY_CORRUPT" };
  const notFound: ProjectRegistrationResult = { status: "rejected", code: "PROJECT_NOT_FOUND" };
  const betaRemoved: ProjectRegistrationResult = { status: "removed", projectId: beta };

  /** Presses a row's Remove and, when a title is given, confirms and waits for that outcome. */
  async function openRemoval(user: User, name: string, outcome?: string) {
    await user.click(await removeButton(name));
    await heading(`Remove ${name} from the list?`);
    if (outcome === undefined) return;
    await user.click(inDialog("Remove from list"));
    await heading(outcome);
  }
  const unchanged = "beta wasn't removed";
  const damaged = "Saved Projects can't be updated";
  type Closing = Readonly<{
    way: string;
    lands: string;
    listed?: readonly Listed[];
    removals?: RemovalAnswer[];
    outcome?: string;
    close(user: User): Promise<unknown>;
  }>;
  const esc = (user: User) => user.keyboard("{Escape}");
  const pressing = (name: string) => (user: User) => user.click(inDialog(name));
  const removeBeta = "Remove beta from list";
  const closings: readonly Closing[] = [
    { way: "Esc on the confirmation", lands: removeBeta, close: esc },
    {
      way: "the foot's Cancel on the confirmation",
      lands: removeBeta,
      close: (user) => user.click(cancels()[1] as HTMLElement),
    },
    {
      way: "the head's Cancel on the confirmation",
      lands: removeBeta,
      close: (user) => user.click(cancels()[0] as HTMLElement),
    },
    ...[
      { on: "a Busy failure", answer: busyAnswer, outcome: unchanged, leave: "Cancel" },
      {
        on: "a damaged-registry failure",
        answer: corrupt,
        outcome: damaged,
        leave: "Back to Projects",
      },
      {
        on: "a rejected answer's failure",
        answer: notFound,
        outcome: unchanged,
        leave: "Back to Projects",
      },
    ].flatMap(({ on, answer, outcome, leave }): Closing[] => [
      {
        way: `"${leave}" on ${on}`,
        lands: removeBeta,
        removals: [answer],
        outcome,
        close: pressing(leave),
      },
      { way: `Esc on ${on}`, lands: removeBeta, removals: [answer], outcome, close: esc },
    ]),
    {
      way: "a removal with a following row",
      lands: "Open Project gamma",
      listed: three,
      removals: [betaRemoved],
      close: pressing("Remove from list"),
    },
    {
      way: "a removal with only preceding rows",
      lands: "Open Project alpha",
      removals: [betaRemoved],
      close: pressing("Remove from list"),
    },
    {
      way: "a removal that empties the list",
      lands: "Add existing repository",
      listed: [{ projectId: beta, name: "beta" }],
      removals: [betaRemoved],
      close: pressing("Remove from list"),
    },
  ];

  /** Runs `close` and checks that `lands` took focus after the dialog left, never the body. */
  async function expectLanding(user: User, lands: string, close: (user: User) => Promise<unknown>) {
    const watch = watchFocus();
    try {
      await close(user);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(button(lands)));
      expect(document.activeElement).not.toBe(document.body);
      const calls = watch.on(button(lands));
      expect(calls.length).toBeGreaterThan(0);
      expect(calls).not.toContain(true);
    } finally {
      watch.stop();
    }
  }

  it.each(closings)("RS-B2: lands focus on $lands after $way", async (closing) => {
    const { user } = mountList(closing.listed ?? alphaBeta, closing.removals ?? []);
    await openRemoval(user, "beta", closing.outcome);
    await expectLanding(user, closing.lands, closing.close);
  });

  it("RS-B2: lands focus on Add after Cancel when the harness stopped behind the confirmation", async () => {
    const status = drivenStatus();
    const { user } = mountList(alphaBeta, [], status.api);
    await openRemoval(user, "beta");
    await status.becomes(degraded);
    expect(screen.queryByRole("button", { name: removeBeta })).toBeNull();
    await expectLanding(user, "Add existing repository", (current) =>
      current.click(cancels()[1] as HTMLElement),
    );
  });

  it.each([
    {
      case: "a, b, c with b open and a removed",
      listed: three,
      open: "beta",
      openId: beta,
      remove: "alpha",
      removed: alpha,
      lands: "Open Project gamma",
    },
    {
      case: "a, b with a open and b removed",
      listed: alphaBeta,
      open: "alpha",
      openId: alpha,
      remove: "beta",
      removed: beta,
      lands: "Add existing repository",
    },
  ])("RS-B2: skips a row whose Open button cannot take focus ($case)", async (row) => {
    const { user } = mountList(
      row.listed,
      [{ status: "removed", projectId: row.removed }],
      activeAs(row.openId),
    );
    const open = await screen.findByRole("button", { name: `Open Project ${row.open}` });
    await user.click(open);
    await screen.findByRole("textbox", { name: "Message" });
    await user.unhover(open);
    await openRemoval(user, row.remove);
    await expectLanding(user, row.lands, pressing("Remove from list"));
  });

  /** The dialog's own polite live paragraph. */
  function liveOf(sheet: HTMLElement): HTMLElement {
    const live = sheet.querySelectorAll<HTMLElement>("[aria-live=polite]");
    if (live.length !== 1) throw new Error(`The dialog has ${live.length} live elements.`);
    return live[0] as HTMLElement;
  }
  type Row = Readonly<{
    word: string;
    title: string;
    body: string;
    reference: string;
    tone: "warn" | "error" | "broken";
    buttons: readonly string[];
    /** Whether the dialog says the list was not changed. */
    unchanged: boolean;
  }>;
  const notChanged = "Your list was not changed.";
  /** One outcome row, whole: every line of the contract's "outcome rows". */
  async function expectOutcome(row: Row) {
    const title = await heading(row.title);
    const sheet = screen.getByRole("dialog", { name: row.title });
    expect(document.activeElement).toBe(title);
    const outcome = title.closest<HTMLElement>("[data-tone]");
    expect(outcome?.getAttribute("data-tone")).toBe(row.tone);
    expect(sheet.contains(outcome)).toBe(true);
    expect(sheet.getAttribute("data-kind")).toBe("outcome");
    expect(within(sheet).getByText(row.word)).toBeTruthy();
    expect(within(sheet).getByText(row.body)).toBeTruthy();
    expect(within(sheet).getByText(`Reference: ${row.reference}`)).toBeTruthy();
    expect(
      within(sheet)
        .getAllByRole("button")
        .map((control) => control.textContent),
    ).toEqual(row.buttons);
    expect(within(sheet).queryByText(notChanged) !== null).toBe(row.unchanged);
    await waitFor(() => expect(liveOf(sheet).textContent).toBe(`${row.word}. ${row.title}`));
  }
  const busyRow: Row = {
    word: "Busy",
    title: unchanged,
    body: "Another Ragnarok window is updating your Projects. Wait a moment, then try again.",
    reference: "REGISTRY_BUSY",
    tone: "warn",
    buttons: ["Cancel", "Try again"],
    unchanged: true,
  };
  const unknownRow = (reference: string): Row => ({
    word: "Unknown result",
    title: "Ragnarok couldn't confirm what happened",
    body: "Ragnarok got an answer it can't explain. Check your Projects list before trying again.",
    reference,
    tone: "broken",
    buttons: ["Back to Projects"],
    unchanged: false,
  });
  const noAnswerRow: Row = {
    ...unknownRow("NO_ANSWER"),
    body: "Ragnarok got no answer for this step. Check your Projects list before trying again.",
  };
  /** Asks to remove "beta" and confirms; the removal call answers with the next of `removals`. */
  async function confirmRemoval(
    removals: RemovalAnswer[],
    api: Parameters<typeof readyApi>[0] = {},
  ) {
    const mounted = mountList(alphaBeta, removals, api);
    await openRemoval(mounted.user, "beta");
    const readsBefore = mounted.listProjects.mock.calls.length;
    await mounted.user.click(inDialog("Remove from list"));
    return { ...mounted, readsBefore };
  }
  /** Opens "beta", asks to remove it and confirms the question that says it is closed first. */
  async function confirmClosing(removals: RemovalAnswer[]) {
    const { user } = mountList(alphaBeta, removals, activeAs(beta));
    await user.click(await screen.findByRole("button", { name: "Open Project beta" }));
    await screen.findByRole("textbox", { name: "Message" });
    await openRemoval(user, "beta");
    await user.click(inDialog("Close and remove"));
  }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  const removedNote =
    "beta was removed from the list. Its data is still saved; adding its folder again brings it back.";

  it("RS-B4: closes the sheet, says so and reads the list again", async () => {
    const { listProjects, readsBefore } = await confirmRemoval([betaRemoved]);
    const note = await within(workspaceRegion()).findByText(removedNote, {
      selector: "p[role=status]",
    });
    expect(note).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Open Project beta" })).toBeNull(),
    );
    expect(listProjects).toHaveBeenCalledTimes(readsBefore + 1);
  });

  it("RS-B4: announces the note in a commit after the one that removes the dialog", async () => {
    const { user } = mountList(alphaBeta, [betaRemoved]);
    await openRemoval(user, "beta");
    const workspaceLive = document.querySelector<HTMLElement>(
      "main p[aria-live=polite]:not(#ws-progress)",
    );
    if (workspaceLive === null || dialog().contains(workspaceLive))
      throw new Error("The workspace's live paragraph is missing.");
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    await user.click(inDialog("Remove from list"));
    await waitFor(() => expect(workspaceLive.textContent).toBe(removedNote));
    await settled();
    records.push(...observer.takeRecords());
    observer.disconnect();
    const removed = records.findIndex((record) =>
      [...record.removedNodes].some(
        (node) => node instanceof HTMLElement && node.matches("dialog"),
      ),
    );
    const spoken = records.findIndex((record) => workspaceLive.contains(record.target));
    expect(removed).toBeGreaterThan(-1);
    expect(spoken).toBeGreaterThan(removed);
  });

  it("RS-B5: shows Busy as an outcome in the dialog, Cancel then Try again", async () => {
    await confirmRemoval([busyAnswer]);
    await expectOutcome(busyRow);
  });

  it.each(damagedRegistryCodes)(
    "RS-B5: shows a damaged registry in the Broken tone (%s)",
    async (code) => {
      await confirmRemoval([{ status: "broken", code }]);
      await expectOutcome({
        word: "Not removed",
        title: damaged,
        body: "beta is still in your list. The saved list is damaged, or a newer Ragnarok wrote it, so nothing was removed, changed or reset.",
        reference: code,
        tone: "broken",
        buttons: ["Back to Projects"],
        unchanged: false,
      });
    },
  );

  it("B8: names the saved list when a removal finds it damaged", async () => {
    await confirmRemoval([{ status: "broken", code: "REGISTRY_CORRUPT" }]);
    expect(
      await within(dialog()).findByText(
        "beta is still in your list. The saved list is damaged, or a newer Ragnarok wrote it, so nothing was removed, changed or reset.",
      ),
    ).toBeTruthy();
  });

  it.each(["PROJECT_ACTIVE", "PROJECT_NOT_FOUND", "REGISTRATION_INCOMPLETE"] as const)(
    "RS-B5: shows the owner's rejection %s as Not removed",
    async (code) => {
      const answer: ProjectRegistrationResult = { status: "rejected", code };
      // A refusal because it is open is an outcome only once the question said that it is closed.
      await (code === "PROJECT_ACTIVE" ? confirmClosing([answer]) : confirmRemoval([answer]));
      await expectOutcome({
        word: "Not removed",
        title: unchanged,
        body: "Ragnarok couldn't remove it from the list.",
        reference: code,
        tone: "error",
        buttons: ["Back to Projects"],
        unchanged: true,
      });
    },
  );

  const seals: ReadonlyArray<
    Readonly<{ failure: string; stave: RunaIconName; answer: RemovalAnswer; closing?: true }>
  > = [
    { failure: "Busy", stave: "clock", answer: busyAnswer },
    {
      failure: "owner's rejection",
      stave: "circle-x",
      answer: { status: "rejected", code: "PROJECT_ACTIVE" },
      closing: true,
    },
    {
      failure: "damaged registry",
      stave: "triangle-alert",
      answer: { status: "broken", code: "REGISTRY_CORRUPT" },
    },
    {
      failure: "Unknown result",
      stave: "triangle-alert",
      answer: { status: "broken", code: "INTERNAL_FAILURE" },
    },
  ];
  it.each(seals)("RL-B1: seals the $failure with the $stave stave", async (seal) => {
    const drawn = render(createElement(RunaIcon, { name: seal.stave }));
    const expected = drawn.container.querySelector("path")?.getAttribute("d");
    drawn.unmount();
    expect(expected).toBeTruthy();
    await (seal.closing ? confirmClosing([seal.answer]) : confirmRemoval([seal.answer]));
    const outcome = await waitFor(() => {
      // The question's effect lines carry a tone too: only the outcome's counts.
      const found = document.querySelector('dialog[data-kind="outcome"] [data-tone]');
      if (found === null) throw new Error("No outcome yet.");
      return found;
    });
    const first = outcome.querySelector("svg path");
    expect(first?.getAttribute("d")).toBe(expected);
    // The seal itself is hidden, not only its icon.
    expect(first?.closest("svg")?.parentElement?.getAttribute("aria-hidden")).toBe("true");
  });

  it("RS-B5: Try again on Busy sends one more removal call and shows it running", async () => {
    const { user, registerProject } = await confirmRemoval([busyAnswer, never()]);
    await heading(unchanged);
    await user.click(inDialog("Try again"));
    expect(await within(dialog()).findByText("Removing from the list…")).toBeTruthy();
    expect(within(dialog()).getByText("Running — cannot be cancelled")).toBeTruthy();
    expect(registerProject).toHaveBeenCalledTimes(2);
  });

  type Coded = Extract<ProjectRegistrationResult, { code: string }>;
  type PairOf<Result> = Result extends {
    status: infer Status extends string;
    code: infer Code extends string;
  }
    ? `${Status} ${Code}`
    : never;
  /** Every status and code pair the registration result can carry. */
  type Pair = PairOf<Coded>;
  /** The seven pairs the removal has words for (RS-B5). */
  type Known =
    | "unavailable REGISTRY_BUSY"
    | `broken ${RegistryBrokenCode}`
    | "rejected PROJECT_ACTIVE"
    | "rejected PROJECT_NOT_FOUND"
    | "rejected REGISTRATION_INCOMPLETE";
  /**
   * Every other pair, with the fields its schema member needs besides status and code. A pair the
   * result type has and this table lacks does not compile.
   */
  const unexplained: Record<Exclude<Pair, Known>, object> = {
    "broken INTERNAL_FAILURE": {},
    "broken PROJECT_REGISTRATION_TRANSPORT_FAILED": {},
    "unavailable PROJECT_REGISTRATION_UNAVAILABLE": {},
    "unavailable IDENTITY_CAPABILITY_UNAVAILABLE": {},
    "unavailable REPOSITORY_INACCESSIBLE": {},
    "unavailable REPOSITORY_TRUST_REQUIRED": {},
    "unavailable GIT_UNAVAILABLE": {},
    "unavailable GIT_CONFIRMATION_REQUIRED": {},
    "unavailable OBSERVATION_LIMIT_EXCEEDED": {},
    "unavailable GIT_QUERY_FAILED": { exitCode: 128 },
    "rejected REPOSITORY_NOT_FOUND": {},
    "rejected OBSERVATION_INVALID": {},
    "rejected REPOSITORY_INVALID": {},
    "rejected NOT_WORKING_TREE": {},
    "rejected BARE_REPOSITORY": {},
    "rejected REPOSITORY_UNSUPPORTED": {},
    "rejected REPOSITORY_IDENTITY_CHANGED": {},
    "rejected REGISTRATION_IDEMPOTENCY_CONFLICT": {},
    "pending-recovery REGISTRY_MISSING_WITH_WITNESS": {},
    "pending-recovery OBSERVER_CLEANUP_UNCONFIRMED": {},
    "pending-recovery REGISTRATION_INCOMPLETE": {},
    "pending-recovery PRIOR_STATE_WITNESS": {},
  };
  const unexplainedRows = Object.entries(unexplained).map(([pair, extra]) => {
    const [status, code = ""] = pair.split(" ");
    return {
      pair,
      code,
      answer: decodeStrict(ProjectRegistrationResultSchema, { status, code, ...extra }),
    };
  });

  it.each(unexplainedRows)("RS-B6: reads $pair as Unknown result", async ({ code, answer }) => {
    const { listProjects, readsBefore } = await confirmRemoval([answer]);
    await expectOutcome(unknownRow(code));
    await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(readsBefore + 1));
    await settled();
    expect(listProjects).toHaveBeenCalledTimes(readsBefore + 1);
  });

  it.each([
    decodeStrict(ProjectRegistrationResultSchema, { status: "cancelled" }),
    decodeStrict(ProjectRegistrationResultSchema, { status: "trust-recorded" }),
  ])("RS-B6: reads an answer with no code ($status) as Unknown result", async (answer) => {
    const { listProjects, readsBefore } = await confirmRemoval([answer]);
    await expectOutcome(unknownRow("UNKNOWN_RESULT"));
    await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(readsBefore + 1));
  });

  it("RS-B6: reads a rejected call as no answer", async () => {
    const { listProjects, readsBefore } = await confirmRemoval([], {
      registerProject: () => Promise.reject(new Error("The preload call rejected.")),
    });
    await expectOutcome(noAnswerRow);
    await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(readsBefore + 1));
  });

  const notReady: HarnessStatus[] = [
    degraded,
    { state: "starting", attempt: 2 },
    { state: "crashed", attempt: 3, canRetry: true, diagnostic },
    { state: "stopped" },
  ];
  it.each(notReady)(
    "RS-B6: ends a removal in flight as no answer when the harness becomes $state",
    async (stopped) => {
      const status = drivenStatus();
      const call = { answer: (_result: ProjectRegistrationResult): void => undefined };
      const late = new Promise<ProjectRegistrationResult>((resolve) => {
        call.answer = resolve;
      });
      const { listProjects, readsBefore } = await confirmRemoval([late], status.api);
      await within(dialog()).findByText("Removing from the list…");
      await status.becomes(stopped);
      await expectOutcome(noAnswerRow);
      await settled();
      expect(listProjects).toHaveBeenCalledTimes(readsBefore);
      await status.becomes({ state: "ready", attempt: 4, harnessVersion: "0.0.0" });
      await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(readsBefore + 1));
      await act(async () => {
        call.answer(betaRemoved);
        await late;
        await settled();
      });
      expect(screen.getByRole("dialog", { name: noAnswerRow.title })).toBeTruthy();
      expect(within(workspaceRegion()).queryByText(removedNote)).toBeNull();
      expect(listProjects).toHaveBeenCalledTimes(readsBefore + 1);
    },
  );

  it("RS-B6: leaves a confirmation with no call in flight as it is when the harness stops", async () => {
    const status = drivenStatus();
    const { user, registerProject } = mountList(alphaBeta, [], status.api);
    await openRemoval(user, "beta");
    await status.becomes(degraded);
    expect(screen.getByRole("dialog", { name: "Remove beta from the list?" })).toBeTruthy();
    expect(within(dialog()).getByText("Esc cancels")).toBeTruthy();
    expect(registerProject).not.toHaveBeenCalled();
  });

  const unknownAnswer: ProjectRegistrationResult = {
    status: "unavailable",
    code: "PROJECT_REGISTRATION_UNAVAILABLE",
  };
  const unknownTitle = "Ragnarok couldn't confirm what happened";

  it.each([
    { way: '"Back to Projects"', close: pressing("Back to Projects") },
    { way: "Esc", close: esc },
  ])(
    "RS-B2: lands focus on the row's Remove after $way on an Unknown result whose row is listed",
    async ({ close }) => {
      const { user, listProjects } = mountList(alphaBeta, [unknownAnswer]);
      await openRemoval(user, "beta");
      const reads = listProjects.mock.calls.length;
      await user.click(inDialog("Remove from list"));
      await heading(unknownTitle);
      await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(reads + 1));
      await screen.findByRole("button", { name: removeBeta });
      await expectLanding(user, removeBeta, close);
    },
  );

  const onlyAlpha = decodeStrict(ProjectListResultSchema, {
    status: "listed",
    projects: [entry(alpha, "alpha", "registered")],
    hiddenCount: 0,
  });
  it.each([
    {
      reread: "no longer holds the row",
      answer: (): Promise<ProjectListResult> => Promise.resolve(onlyAlpha),
      settledWhen: () => expect(screen.queryByRole("button", { name: removeBeta })).toBeNull(),
    },
    {
      reread: "is still loading",
      answer: (): Promise<ProjectListResult> => never(),
      settledWhen: () => expect(screen.queryByRole("button", { name: removeBeta })).toBeNull(),
    },
    {
      reread: "answered a broken list",
      answer: (): Promise<ProjectListResult> =>
        Promise.resolve({ status: "broken", code: "INTERNAL_FAILURE" }),
      settledWhen: () => expect(screen.getByRole("alert")).toBeTruthy(),
    },
  ])(
    "RS-B2: lands focus on Add after Back to Projects on an Unknown result whose re-read $reread",
    async ({ answer, settledWhen }) => {
      const { user, listProjects } = mountList(alphaBeta, [unknownAnswer]);
      await openRemoval(user, "beta");
      listProjects.mockImplementationOnce(answer);
      await user.click(inDialog("Remove from list"));
      await heading(unknownTitle);
      await waitFor(settledWhen);
      await expectLanding(user, "Add existing repository", pressing("Back to Projects"));
    },
  );

  const listedAs = (projects: readonly Listed[]) =>
    decodeStrict(ProjectListResultSchema, {
      status: "listed",
      projects: projects.map((project) => entry(project.projectId, project.name, "registered")),
      hiddenCount: 0,
    });

  it("RS-B2: lands focus on the next row when the re-read list arrives after Loading was drawn", async () => {
    const { user, listProjects } = mountList(three, [betaRemoved]);
    await openRemoval(user, "beta");
    listProjects.mockImplementationOnce(
      () =>
        new Promise<ProjectListResult>((resolve) => {
          setTimeout(
            () => resolve(listedAs(three.filter((project) => project.projectId !== beta))),
            30,
          );
        }),
    );
    await expectLanding(user, "Open Project gamma", async (current) => {
      await current.click(inDialog("Remove from list"));
      // The rows leave the page while the list is read again.
      await screen.findByText("Loading saved Projects…");
      expect(screen.queryByRole("button", { name: "Open Project gamma" })).toBeNull();
    });
  });

  it.each([
    { case: "nothing open", open: undefined, lands: "Open Project beta" },
    { case: "the row just before is open", open: "beta", lands: "Open Project alpha" },
  ])("RS-B2: lands focus on the nearest preceding row ($case)", async ({ open, lands }) => {
    const { user } = mountList(
      three,
      [{ status: "removed", projectId: gamma }],
      open === undefined ? {} : activeAs(beta),
    );
    if (open !== undefined) {
      const row = await screen.findByRole("button", { name: `Open Project ${open}` });
      await user.click(row);
      await screen.findByRole("textbox", { name: "Message" });
      await user.unhover(row);
    }
    await openRemoval(user, "gamma");
    await expectLanding(user, lands, pressing("Remove from list"));
  });

  type Choice = Awaited<ReturnType<typeof window.slopstop.chooseRepository>>;
  const addingReason = "A repository is being added. Try again when it finishes.";
  const dialogs = () => document.querySelectorAll("dialog").length;
  it.each([
    {
      end: "is cancelled",
      settle: (choice: { answer(value: Choice): void }) => choice.answer({ status: "cancelled" }),
      sheets: 0,
    },
    {
      end: "rejects",
      settle: (choice: { fail(): void }) => choice.fail(),
      sheets: 1,
    },
    {
      end: "selects a folder",
      settle: (choice: { answer(value: Choice): void }) =>
        choice.answer({
          status: "repository-selected",
          repositorySelectionId: "44444444-4444-4444-8444-444444444444",
          directory: "C:\\work\\repository",
        }),
      sheets: 1,
    },
  ])(
    "RS-B1: a removal cannot start while an add's folder choice is pending, and can after the choice $end",
    async ({ settle, sheets }) => {
      const choice = { answer: (_value: Choice): void => undefined, fail: (): void => undefined };
      const pending = new Promise<Choice>((resolve, reject) => {
        choice.answer = resolve;
        choice.fail = () => reject(new Error("The folder choice rejected."));
      });
      const { user } = mountList(alphaBeta, [], { chooseRepository: () => pending });
      const remove = await removeButton("beta");
      await user.click(button("Add existing repository"));
      await user.click(remove);
      expect(dialogs()).toBe(0);
      expect(remove.getAttribute("aria-disabled")).toBe("true");
      expect(remove.hasAttribute("disabled")).toBe(false);
      expect(screen.getByText(addingReason)).toBeTruthy();
      await act(async () => {
        settle(choice);
        await pending.catch(() => undefined);
      });
      // The add's own Sheet, when the choice opens one, is the only dialog.
      await waitFor(() => expect(dialogs()).toBe(sheets));
      if (sheets === 1) {
        const leave = within(dialog()).queryByRole("button", { name: "Back to Projects" });
        await user.click(leave ?? (cancels()[1] as HTMLElement));
        await waitFor(() => expect(dialogs()).toBe(0));
      }
      await waitFor(() => expect(remove.hasAttribute("aria-disabled")).toBe(false));
      await user.click(remove);
      await heading("Remove beta from the list?");
      expect(dialogs()).toBe(1);
    },
  );

  it.each([
    { status: "broken", code: "REGISTRY_BUSY" },
    { status: "unavailable", code: "REGISTRY_CORRUPT" },
  ] as const)("TG-B9: reads a removal answered $status $code as Unknown result", async (answer) => {
    await confirmRemoval([wireAnswer(answer)]);
    await expectOutcome(unknownRow(answer.code));
  });

  it.each([
    { code: "REGISTRY_BUSY", answer: busyAnswer, title: unchanged },
    { code: "REGISTRY_CORRUPT", answer: corrupt, title: damaged },
    { code: "PROJECT_NOT_FOUND", answer: notFound, title: unchanged },
  ])(
    "TG-B10: reads nothing again after a removal that failed with $code",
    async ({ answer, title }) => {
      const { listProjects, readsBefore } = await confirmRemoval([answer]);
      const outcome = (await heading(title)).closest<HTMLElement>("[data-tone]");
      const lines = [...(outcome?.querySelectorAll("p") ?? [])].map((line) => line.textContent);
      expect(lines.length).toBeGreaterThan(0);
      expect(lines).not.toContain("");
      await settled();
      expect(listProjects).toHaveBeenCalledTimes(readsBefore);
    },
  );

  it("TG-B11: lands focus on Add when the removed Project had already left the list", async () => {
    const status = drivenStatus();
    const { user, listProjects } = mountList(three, [betaRemoved], status.api);
    await openRemoval(user, "beta");
    listProjects.mockImplementation(async () =>
      listedAs(three.filter((project) => project.projectId !== beta)),
    );
    await status.becomes(degraded);
    await status.becomes({ state: "ready", attempt: 3, harnessVersion: "0.0.0" });
    await screen.findByRole("button", { name: "Open Project alpha" });
    expect(screen.queryByRole("button", { name: "Open Project beta" })).toBeNull();
    await expectLanding(user, "Add existing repository", pressing("Remove from list"));
  });

  it("MG-B4: opens a removal without the page's last announcement", async () => {
    const { user } = mountList(alphaBeta, [{ status: "removed", projectId: alpha }]);
    await openRemoval(user, "alpha");
    await user.click(inDialog("Remove from list"));
    await waitFor(() => expect(announced()).toMatch(/^alpha was removed from the list\./));
    await openRemoval(user, "beta");
    expect(liveOf(dialog()).textContent).toBe("");
    await settled();
    expect(liveOf(dialog()).textContent).toBe("");
  });
});
