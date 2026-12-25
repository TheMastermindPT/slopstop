import type { ProjectId, ProjectListResult, RegistrationCapability } from "@slopstop/protocol";
import { useEffect, useState } from "react";
import type { FlowHost } from "./add-repository/use-add-repository.js";
import { projectName } from "./projects-list.js";
import type { RemovalHost } from "./remove-from-list/use-remove-from-list.js";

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
    focusProject: (projectId: ProjectId) =>
      focusInProjects(actions, `[data-project="${projectId}"]`),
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
    // The row's Open is natively disabled for the open Project, among others; its Remove never is.
    show: (projectId: ProjectId) =>
      focusInProjects(actions, `[data-project="${projectId}"]`) ||
      focusInProjects(actions, `[data-remove="${projectId}"]`)
        ? undefined
        : whyNoRow(),
  };
}
