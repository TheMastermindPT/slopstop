import {
  CanonicalProjectActivationResultSchema,
  decodeStrict,
  ProjectIdSchema,
  type ProjectListResult,
  ProjectListResultSchema,
  type ProjectRegistrationResult,
} from "@slopstop/protocol";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../app.js";
import { workHeadingId } from "../shell/focus-headings.js";
import { exposeApi, readyApi } from "../test-api.js";

/** Every code of a registry that cannot be read, listed apart from the protocol tuple. */
const damagedRegistryCodes = [
  "REGISTRY_SCHEMA_UNKNOWN",
  "REGISTRY_SCHEMA_NEWER",
  "REGISTRY_CORRUPT",
] as const;

const chess = decodeStrict(ProjectIdSchema, "11111111-1111-4111-8111-111111111111");
const maxreps = decodeStrict(ProjectIdSchema, "22222222-2222-4222-8222-222222222222");
const stuck = decodeStrict(ProjectIdSchema, "33333333-3333-4333-8333-333333333333");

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

/** Renders the list with "chess" opened read-write, so its Remove is blocked. */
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
const openReason = "Open now. Switch to another Project first to remove it.";

const removeButton = (name: string) =>
  screen.findByRole("button", { name: `Remove ${name} from list` });
const heading = (name: string) => screen.findByRole("heading", { level: 2, name });

describe("Remove from list", () => {
  it("keeps an incomplete registration in the list with its reason", async () => {
    const { user, registerProject } = renderList([]);
    const stuckRemove = await removeButton("stuck");
    expect(stuckRemove.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Needs recovery; it stays visible until recovered.")).toBeTruthy();
    await user.click(stuckRemove);
    expect(
      await screen.findByText("This Project needs recovery; it stays visible until recovered."),
    ).toBeTruthy();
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
    expect(document.activeElement).toBe(await heading("chess wasn't removed"));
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

  it("SL-B4: shows a blocked Remove's reason on focus and on press, and announces it", async () => {
    const user = await renderWithChessOpen();
    const remove = await removeButton("chess");
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    const reason = reasonOf(remove);
    expect(reason.textContent).toBe(openReason);
    expect(reason.hasAttribute("hidden")).toBe(true);
    act(() => remove.focus());
    expect(reason.hasAttribute("hidden")).toBe(false);
    act(() => remove.blur());
    expect(reason.hasAttribute("hidden")).toBe(true);
    await user.click(remove);
    expect(reason.hasAttribute("hidden")).toBe(false);
    expect(announced()).toBe("This Project is open. Switch to another Project first to remove it.");
  });

  it("SL-B4: shows the reason while the pointer is in the row", async () => {
    const user = await renderWithChessOpen();
    const remove = await removeButton("chess");
    const reason = reasonOf(remove);
    await user.hover(rowOf(remove));
    expect(reason.hasAttribute("hidden")).toBe(false);
    await user.hover(reason);
    expect(reason.hasAttribute("hidden")).toBe(false);
    await user.unhover(rowOf(remove));
    expect(reason.hasAttribute("hidden")).toBe(true);
  });

  it("SL-B4: keeps a pressed Remove's reason while it has focus, not after", async () => {
    const user = await renderWithChessOpen();
    const remove = await removeButton("chess");
    const reason = reasonOf(remove);
    await user.click(remove);
    await user.unhover(rowOf(remove));
    expect(document.activeElement).toBe(remove);
    expect(reason.hasAttribute("hidden")).toBe(false);
    act(() => remove.blur());
    expect(reason.hasAttribute("hidden")).toBe(true);
  });

  it("SL-B4: shows an incomplete Project's reason on demand and announces it", async () => {
    const { user } = renderList([]);
    const remove = await removeButton("stuck");
    const reason = reasonOf(remove);
    expect(reason.textContent).toBe("Needs recovery; it stays visible until recovered.");
    expect(reason.hasAttribute("hidden")).toBe(true);
    await user.click(remove);
    expect(reason.hasAttribute("hidden")).toBe(false);
    expect(announced()).toBe("This Project needs recovery; it stays visible until recovered.");
  });

  it("SL-B4: gives a free row's Remove no reason", async () => {
    renderList([]);
    const remove = await removeButton("maxreps");
    expect(remove.getAttribute("aria-describedby")).toBeNull();
    expect(rowOf(remove).querySelector("[id^=reason-]")).toBeNull();
  });

  it("SL-B4: shows one row's reason, not another blocked row's", async () => {
    const user = await renderWithChessOpen();
    const open = reasonOf(await removeButton("chess"));
    const recovery = reasonOf(await removeButton("stuck"));
    await user.hover(rowOf(await removeButton("chess")));
    expect(open.hasAttribute("hidden")).toBe(false);
    expect(recovery.hasAttribute("hidden")).toBe(true);
  });
});

describe("Remove from list: the screens before the removal sheet", () => {
  // AS-B11 (pin); the title is the contract's own, word for word.
  it("keeps a running removal's buttons disabled and its heading in the work zone", async () => {
    const registerProject = vi.fn(() => new Promise<ProjectRegistrationResult>(() => undefined));
    exposeApi(readyApi({ listProjects: async () => listOf(chess, maxreps), registerProject }));
    render(<App />);
    const user = userEvent.setup();
    await user.click(await removeButton("chess"));
    const title = await heading("Remove chess from the list?");
    expect(title.id).toBe(workHeadingId);
    const confirm = screen.getByRole("button", { name: "Remove from list" });
    await user.click(confirm);
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(true);
    await user.click(confirm);
    expect(registerProject).toHaveBeenCalledTimes(1);
  });
});
