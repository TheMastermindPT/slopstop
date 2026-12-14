import type {
  ProjectDatabaseHealth,
  ProjectId,
  ProjectList,
  ProjectListResult,
} from "@slopstop/protocol";
import { Fragment, useState } from "react";
import { RunaIcon } from "./icons/runa-icon.js";
import { ListProblem } from "./project-list-problem.js";
import styles from "./projects/projects-sidebar.module.css";
import { RemoveButton } from "./remove-from-list/remove-button.js";

export type Entry = ProjectList["projects"][number];
export type ListState = ProjectListResult | { status: "loading" | "idle" };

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

/** Whether the repository is somewhere other than where it was bound, or cannot be read. */
function hasRepositoryProblem(project: Entry): boolean {
  const { status } = project.repositoryLocation;
  return status !== "present" && status !== "not-bound";
}

function storageLabel(project: Entry) {
  if (project.registration === "incomplete") return "Registration incomplete — recovery required";
  if (project.storage.status === "safe-mode")
    return safeModeLabel(project.storage.canonical, project.storage.runtime);
  if (hasRepositoryProblem(project)) return `Repository ${project.repositoryLocation.status}`;
  return `Storage ${project.storage.status.replaceAll("-", " ")}`;
}

/**
 * A registered Project opens while its repository is present; a Project without a repository
 * opens in safe mode (to update or recover it) and, once healthy, read-write.
 */
function canOpen(project: Entry): boolean {
  if (project.registration === "registered") return project.repositoryLocation.status === "present";
  return (
    project.registration === "unbound" &&
    (project.storage.status === "safe-mode" || project.storage.status === "healthy")
  );
}

/** The Project the centre shows: active, in safe mode, or still there after a failed release. */
type InView = Readonly<{
  projectId: ProjectId;
  mode: "active" | "safe-mode" | "release-failed";
  /** The access of an active Project; otherwise why it is not active. */
  label: string;
}>;

/** A user's list read: whether it may start now, and the press, which reads or announces why not. */
export type UserRefresh = Readonly<{ blocked: boolean; run(): void }>;

export type RowProps = Readonly<{
  inView: InView | undefined;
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

type Tone = "amber" | "frost" | "dim" | "accepted";

/** A listed row's tone, first match wins: a problem is amber, a repository not there is dim. */
function listedTone(project: Entry): Tone {
  if (project.registration === "incomplete" || project.storage.status === "safe-mode")
    return "amber";
  if (hasRepositoryProblem(project)) return "dim";
  return project.storage.status === "healthy" ? "accepted" : "amber";
}

/**
 * The row's tone and its one state line. The row still in view after a failed release says so in
 * amber (D18). The active row reads its access, then its problem when its repository or its
 * storage has one: the open Project never hides a problem (D20). A row in view in safe mode keeps
 * its own state line, in frost. The line is given as its parts, in order.
 */
function rowState(
  project: Entry,
  view: InView | undefined,
): { tone: Tone; parts: readonly string[] } {
  if (view === undefined) return { tone: listedTone(project), parts: [storageLabel(project)] };
  if (view.mode === "release-failed") return { tone: "amber", parts: [view.label] };
  if (view.mode === "safe-mode") return { tone: "frost", parts: [storageLabel(project)] };
  return hasRepositoryProblem(project) || project.storage.status !== "healthy"
    ? { tone: "amber", parts: ["Active", view.label, storageLabel(project)] }
    : { tone: "frost", parts: ["Active", view.label] };
}

/**
 * The state line, read "first · second · third". Each part is its own element, kept whole when
 * the line wraps; a part after the first carries its separator, so no element's text is exactly
 * the access words the Project view also shows.
 */
function StateLine(props: Readonly<{ parts: readonly string[] }>) {
  return (
    <span className={styles["state"]}>
      {props.parts.map((part, index) => (
        <Fragment key={part}>
          {index === 0 ? null : " "}
          <span className={styles["part"]}>{index === 0 ? part : `· ${part}`}</span>
        </Fragment>
      ))}
    </span>
  );
}

function ProjectRow({
  project,
  sharesName,
  ...props
}: RowProps & Readonly<{ project: Entry; sharesName: boolean }>) {
  const view = props.inView?.projectId === project.projectId ? props.inView : undefined;
  const selected = view?.mode === "active";
  const { tone, parts } = rowState(project, view);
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
        disabled={props.disabled || !canOpen(project) || selected}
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
        <StateLine parts={parts} />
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
        Connect to the harness to read saved Projects.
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
