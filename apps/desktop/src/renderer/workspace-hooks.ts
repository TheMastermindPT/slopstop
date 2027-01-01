import type {
  CanonicalProjectActivationResult,
  ProjectId,
  ProjectListResult,
  RegistrationCapability,
  ReleaseFailureDiagnostic,
} from "@slopstop/protocol";
import { useEffect, useState } from "react";
import type { FlowHost } from "./add-repository/use-add-repository.js";
import type { RemovalTold } from "./project-row-state.js";
import { projectName } from "./projects-list.js";
import type { RemovalHost } from "./remove-from-list/use-remove-from-list.js";
import type { View } from "./workspace-view.js";

type Active = Extract<CanonicalProjectActivationResult, { status: "active" }>;
/** The Project the window asks the harness to switch from; `none` opens the next one afresh. */
export type Session =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "active" | "release-failed"; activation: Active }>;

/** The centre of a Project that could not be closed, and why. */
export const releaseFailedView = (
  project: Readonly<{ projectId: ProjectId; name: string }>,
  diagnostic: ReleaseFailureDiagnostic,
): View => ({
  projectId: project.projectId,
  name: project.name,
  mode: "release-failed",
  diagnostic,
});

/**
 * Whether what a removal proved ends what the window remembered of another Project as held: the
 * harness holds one at a time.
 */
const endsOthers = (told: RemovalTold) => told.kind !== "not-held" && told.kind !== "unconfirmed";

/** The session after a removal of `projectId` ended. */
export function sessionAfterRemoval(
  session: Session,
  projectId: ProjectId,
  told: RemovalTold,
): Session {
  if (session.kind === "none") return session;
  const { activation } = session;
  if (activation.request.projectId !== projectId)
    return endsOthers(told) ? { kind: "none" } : session;
  if (told.kind === "held") return session;
  return told.kind === "not-closed" ? { kind: "release-failed", activation } : { kind: "none" };
}

/** The centre after a removal of `projectId` ended. A Project in safe mode is not held. */
export function viewAfterRemoval(view: View, projectId: ProjectId, told: RemovalTold): View {
  if (view === null) return null;
  if (view.projectId !== projectId)
    return endsOthers(told) && view.mode !== "safe-mode" ? null : view;
  if (told.kind === "held") return view;
  return told.kind === "not-closed" ? releaseFailedView(view, told.diagnostic) : null;
}

/** Keeps each listed Project's name so the opened view can show it. */
export function rememberNames(names: Map<ProjectId, string>, result: ProjectListResult) {
  if (result.status !== "listed") return;
  for (const project of result.projects) names.set(project.projectId, projectName(project));
}

/** Whether this platform can add repositories, read once per harness connection. */
export function useRegistrationCapability(ready: boolean, attempt: number) {
  const [capability, setCapability] = useState<RegistrationCapability>({ status: "available" });
  useEffect(() => {
    if (!ready) return;
    let current = true;
    void window.slopstop.getRegistrationCapability().then(
      (value) => current && setCapability(value),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [ready, attempt]);
  return capability;
}

/** Makes the Projects sidebar current, so the controls a flow hands focus back to are there. */
type ShowProjects = Readonly<{ showProjects: () => void }>;

/** A row's Open, unless it opens nothing now: a hand-back never leaves the focus on one. */
const openOf = (projectId: ProjectId) =>
  `[data-project="${projectId}"]:not([aria-disabled="true"])`;

/**
 * Focuses the first element matching `selector`, after making the Projects sidebar current, and
 * answers whether it took focus: `false` when it is not in the page or cannot be focused (a
 * natively disabled button), so the caller can fall back to another control.
 */
const focusInProjects = (actions: ShowProjects, selector: string): boolean => {
  actions.showProjects();
  const target = document.querySelector<HTMLElement>(selector);
  if (target === null) return false;
  target.focus();
  return document.activeElement === target;
};

/** The removal's host: focus targets in the document plus the workspace's list. */
export function workspaceRemovalHost(
  actions: Omit<RemovalHost, "focusAdd" | "focusProject" | "focusRemove"> & ShowProjects,
): RemovalHost {
  const { showProjects: _, ...rest } = actions;
  return {
    ...rest,
    focusAdd: () => void focusInProjects(actions, "#add-repository"),
    focusProject: (projectId: ProjectId) => focusInProjects(actions, openOf(projectId)),
    focusRemove: (projectId: ProjectId) => focusInProjects(actions, `[data-remove="${projectId}"]`),
  };
}

/** Why a Project's row is not in the page now, in the page's words. */
type WhyNoRow = Readonly<{ whyNoRow: () => string }>;

/** The add flow's host: focus targets in the document plus the workspace's own actions. */
export function workspaceFlowHost(
  actions: Omit<FlowHost, "focusAdd" | "show"> & ShowProjects & WhyNoRow,
): FlowHost {
  const { showProjects: _, whyNoRow, ...rest } = actions;
  return {
    ...rest,
    focusAdd: () => void focusInProjects(actions, "#add-repository"),
    // The row's Open opens nothing for the open Project, among others; its Remove takes the focus.
    show: (projectId: ProjectId) =>
      focusInProjects(actions, openOf(projectId)) ||
      focusInProjects(actions, `[data-remove="${projectId}"]`)
        ? undefined
        : whyNoRow(),
  };
}
