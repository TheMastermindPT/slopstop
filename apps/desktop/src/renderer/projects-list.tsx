import type { ProjectId, ProjectList, ProjectListResult } from "@slopstop/protocol";
import { RunaIcon } from "./icons/runa-icon.js";
import { ListProblem } from "./project-list-problem.js";
import {
  canOpen,
  type Findings,
  type InView,
  newest,
  type RowState,
  rowDescription,
  rowState,
} from "./project-row-state.js";
import styles from "./projects/projects-sidebar.module.css";
import { RemoveButton, removeBlock } from "./remove-from-list/remove-button.js";
import { RowPlate, type RowPlates, useRowPlate } from "./row-plate.js";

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

/** A user's list read: whether it may start now, and the press, which reads or announces why not. */
export type UserRefresh = Readonly<{ blocked: boolean; run(): void }>;

export type RowProps = Readonly<{
  inView: InView | undefined;
  /** The Project in view is being updated: the workspace's `busy` alone does not say whose. */
  updating: boolean;
  /** The Project whose activation the window still has, so that it can switch from it. */
  switchable: ProjectId | undefined;
  findings: Findings;
  newProjectId?: ProjectId | undefined;
  disabled: boolean;
  /** A Project is being opened or updated: Remove stays focusable but does not start. */
  busy: boolean;
  /** An add's folder choice is pending: Remove stays focusable but does not start. */
  adding: boolean;
  /** A Sheet is open over the page: no row shows its text. */
  covered: boolean;
  /** Whether the page is stacked now, with no room beside the list. */
  stacked(): boolean;
  onOpen(project: Entry): void;
  onRemove(project: Entry): void;
  announce(message: string): void;
}>;

/** What to do about a row: its plate, and the whole description that its button names. */
function Solution(props: Readonly<{ state: RowState; descriptionId: string; shown: boolean }>) {
  const { solution } = props.state;
  if (solution === undefined) return null;
  return (
    <>
      <RowPlate className={styles["solution"]} shown={props.shown}>
        {solution}
      </RowPlate>
      <p className={styles["description"]} id={props.descriptionId} hidden>
        {rowDescription(props.state)}
      </p>
    </>
  );
}

/** What the window knows of a listed Project, and so what its row says. */
function readRow(project: Entry, props: RowProps) {
  const view = props.inView?.projectId === project.projectId ? props.inView : undefined;
  const known = newest(project, props.findings);
  const { updating, switchable, findings } = props;
  return {
    project,
    view,
    state: rowState(known, { view, updating, switchable, findings }),
    opens: canOpen(known) && view?.mode !== "active",
  };
}

function ProjectRow({
  row: { project, view, state, opens },
  sharesName,
  plates,
  ...props
}: RowProps &
  Readonly<{ row: ReturnType<typeof readRow>; sharesName: boolean; plates: RowPlates }>) {
  const { tone, words, solution } = state;
  const { projectId } = project;
  const text = plates.shownOf(projectId);
  const wordsId = `words-${project.projectId}`;
  const descriptionId = `description-${project.projectId}`;
  const isNew = props.newProjectId === project.projectId;
  const shortId = project.projectId.slice(0, 8);
  const unbound = project.registration === "unbound";
  // A Project without a repository already carries its short id in its name.
  const name = sharesName ? `${projectName(project)} ${shortId}` : projectName(project);
  return (
    <li
      className={styles["row"]}
      data-tone={tone}
      onPointerOver={(event) => plates.pointerOver(projectId, event.target)}
      onPointerLeave={plates.pointerLeft}
    >
      <button
        type="button"
        className={styles["open"]}
        data-project={project.projectId}
        aria-label={`Open Project ${name}${isNew ? ", new" : ""}`}
        aria-current={view === undefined ? undefined : "true"}
        aria-describedby={solution === undefined ? wordsId : descriptionId}
        aria-disabled={opens ? undefined : "true"}
        disabled={props.disabled}
        onFocus={() => plates.moveFocus({ projectId, part: "open" })}
        onBlur={() => plates.moveFocus(null)}
        onClick={() => (opens ? props.onOpen(project) : props.announce(rowDescription(state)))}
      >
        <span className={styles["diamond"]} aria-hidden="true" />
        <span className={styles["line"]}>
          <span className={styles["name"]}>
            {unbound ? "Project without a repository" : project.name}
          </span>
          {unbound || sharesName ? <code>{shortId}</code> : null}
          {isNew ? <span className={styles["new"]}>New</span> : null}
        </span>
        <span className={styles["state"]} id={wordsId}>
          {words}
        </span>
      </button>
      <Solution state={state} descriptionId={descriptionId} shown={text === "solution"} />
      <RemoveButton
        project={project}
        name={name}
        reasonShown={text === "reason"}
        onFocused={(on) => plates.moveFocus(on ? { projectId, part: "remove" } : null)}
        {...props}
      />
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

/** The rows, with at most one text beside them. */
function Rows({ projects, ...props }: RowProps & Readonly<{ projects: readonly Entry[] }>) {
  const shared = sharedNames(projects);
  const rows = projects.map((project) => readRow(project, props));
  const plates = useRowPlate({
    texts: new Map(
      rows.map(({ project, state }) => [
        project.projectId,
        { solution: state.solution !== undefined, reason: removeBlock(project) !== undefined },
      ]),
    ),
    covered: props.covered,
    switchedOff: props.disabled,
    stacked: props.stacked,
  });
  return (
    <ul className={styles["rows"]}>
      {rows.map((row) => (
        <ProjectRow
          key={row.project.projectId}
          row={row}
          sharesName={row.project.registration !== "unbound" && shared.has(row.project.name)}
          plates={plates}
          {...props}
        />
      ))}
    </ul>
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
  return <Rows projects={list.projects} {...props} />;
}
