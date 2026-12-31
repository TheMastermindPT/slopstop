import type {
  ProjectDatabaseHealth,
  ProjectId,
  ProjectList,
  ProjectListResult,
} from "@slopstop/protocol";
import { useState } from "react";
import { RunaIcon } from "./icons/runa-icon.js";
import { ListProblem } from "./project-list-problem.js";
import { canOpen, type Findings, type InView, newest, rowState } from "./project-row-state.js";
import styles from "./projects/projects-sidebar.module.css";
import { RemoveButton } from "./remove-from-list/remove-button.js";

export type Entry = ProjectList["projects"][number];
export type ListState = ProjectListResult | { status: "loading" | "idle" };

/** Why nothing can be read or opened while the harness is not ready. */
export const notReadyWords = "Ragnarok isn't ready. Your Projects show here when it is.";

/** How the Project is named everywhere: its folder name, or a short id when it has none. */
export function projectName(project: Entry): string {
  return project.registration === "unbound"
    ? `without a repository ${project.projectId.slice(0, 8)}`
    : project.name;
}

/** The words for a database's state: "migration required". */
export function databaseWords(status: ProjectDatabaseHealth["status"]): string {
  return status.replaceAll("-", " ");
}

export function safeModeLabel(
  canonical: ProjectDatabaseHealth["status"],
  runtime: ProjectDatabaseHealth["status"],
) {
  const failures = [
    { name: "Canonical", status: canonical },
    { name: "Runtime", status: runtime },
  ]
    .filter(({ status }) => status !== "healthy")
    .map(({ name, status }) => `${name} ${databaseWords(status)}`);
  return ["Safe mode", ...failures].join(" · ");
}

/** A user's list read: whether it may start now, and the press, which reads or announces why not. */
export type UserRefresh = Readonly<{ blocked: boolean; run(): void }>;

export type RowProps = Readonly<{
  inView: InView | undefined;
  /** The Project in view is being updated: the workspace's `busy` alone does not say whose. */
  updating: boolean;
  findings: Findings;
  newProjectId?: ProjectId | undefined;
  disabled: boolean;
  /** A Project is being opened or updated: Remove stays focusable but does not start. */
  busy: boolean;
  /** An add's folder choice is pending: Remove stays focusable but does not start. */
  adding: boolean;
  onOpen(project: Entry): void;
  onRemove(project: Entry): void;
  announce(message: string): void;
}>;

function ProjectRow({
  project,
  sharesName,
  ...props
}: RowProps & Readonly<{ project: Entry; sharesName: boolean }>) {
  const view = props.inView?.projectId === project.projectId ? props.inView : undefined;
  const selected = view?.mode === "active";
  const known = newest(project, props.findings);
  const { tone, line } = rowState(known, {
    view,
    updating: props.updating,
    findings: props.findings,
  });
  const [hot, setHot] = useState(false);
  const isNew = props.newProjectId === project.projectId;
  const shortId = project.projectId.slice(0, 8);
  const unbound = project.registration === "unbound";
  // A Project without a repository already carries its short id in its name.
  const name = sharesName ? `${projectName(project)} ${shortId}` : projectName(project);
  return (
    <li
      className={styles["row"]}
      data-tone={tone}
      onPointerEnter={() => setHot(true)}
      onPointerLeave={() => setHot(false)}
    >
      <button
        type="button"
        className={styles["open"]}
        data-project={project.projectId}
        aria-label={`Open Project ${name}${isNew ? ", new" : ""}`}
        aria-current={view === undefined ? undefined : "true"}
        disabled={props.disabled || !canOpen(known) || selected}
        onClick={() => props.onOpen(project)}
      >
        <span className={styles["diamond"]} aria-hidden="true" />
        <span className={styles["line"]}>
          <span className={styles["name"]}>
            {unbound ? "Project without a repository" : project.name}
          </span>
          {unbound || sharesName ? <code>{shortId}</code> : null}
          {isNew ? <span className={styles["new"]}>New</span> : null}
        </span>
        <span className={styles["state"]}>{line}</span>
      </button>
      <RemoveButton project={project} name={name} selected={selected} hot={hot} {...props} />
    </li>
  );
}

/**
 * The names more than one listed Project has. Such a row shows its short id and its buttons' names
 * carry it; any other named row shows no id.
 */
export function sharedNames(projects: readonly Entry[]): ReadonlySet<string> {
  const names = projects.flatMap((project) =>
    project.registration === "unbound" ? [] : [project.name],
  );
  return new Set(names.filter((name, index) => names.indexOf(name) !== index));
}

/** An empty list: a hollow diamond (decoration) over its one line. */
function Empty(props: Readonly<{ children: string }>) {
  return (
    <div className={styles["empty"]}>
      <span className={styles["emptyDiamond"]} aria-hidden="true" />
      <p>{props.children}</p>
    </div>
  );
}

/** The saved Projects, or the truthful reason they are not shown. */
export function ProjectRows({
  list,
  refresh,
  ...props
}: RowProps & Readonly<{ list: ListState; refresh: UserRefresh }>) {
  if (list.status === "idle")
    return (
      <p className={styles["quiet"]}>
        <RunaIcon name="minus" />
        {notReadyWords}
      </p>
    );
  if (list.status === "loading")
    return (
      <p className={styles["quiet"]} aria-live="polite">
        <RunaIcon name="loader-circle" className={styles["spin"]} />
        Loading saved Projects…
      </p>
    );
  if (list.status !== "listed") return <ListProblem list={list} refresh={refresh} />;
  if (list.projects.length === 0 && list.hiddenCount > 0)
    return (
      <Empty>
        No Projects in your list. Removed Projects come back when you add their folder again.
      </Empty>
    );
  if (list.projects.length === 0)
    return <Empty>No saved Projects yet. Add an existing repository to start.</Empty>;
  const shared = sharedNames(list.projects);
  return (
    <ul className={styles["rows"]}>
      {list.projects.map((project) => (
        <ProjectRow
          key={project.projectId}
          project={project}
          sharesName={project.registration !== "unbound" && shared.has(project.name)}
          {...props}
        />
      ))}
    </ul>
  );
}
