import type { ProjectActivationId, ProjectId } from "@slopstop/protocol";
import { flowRunning } from "./add-repository/flow-view.js";
import type { FlowScreen, useAddRepository } from "./add-repository/use-add-repository.js";
import { ConversationRegion } from "./conversation/conversation-region.js";
import { RunaIcon } from "./icons/runa-icon.js";
import { ChooseProject } from "./projects/choose-project.js";
import styles from "./projects-workspace.module.css";
import type { RemovalScreen, useRemoveFromList } from "./remove-from-list/use-remove-from-list.js";
import { type ProjectInView, SafeModeView, type UnwritableProject } from "./safe-mode-view.js";
import { UpgradeProblem } from "./upgrade-problem.js";
import type { UpgradeProblem as Problem } from "./use-project-upgrade.js";

/** An active Project, with its current activation and that activation's access. */
type ActiveProject = ProjectInView &
  Readonly<{ mode: "active"; activationId: ProjectActivationId; readOnly: boolean }>;

export type View = ActiveProject | UnwritableProject | null;

const removalRunning = (screen: RemovalScreen) => screen.kind === "confirm" && screen.busy;

// The latest note of what just happened: a removal, or what a cancelled add ran.
function idleNote(flow: FlowScreen, removal: RemovalScreen): string | undefined {
  const fromRemoval = removal.kind === "idle" ? removal.note : undefined;
  return fromRemoval ?? (flow.kind === "idle" ? flow.note : undefined);
}

/**
 * The workspace region: the Project view. The add flow and the removal are Sheets over it, so the
 * view stays behind them; the region is busy while either runs.
 */
export function WorkspaceSection(
  props: Readonly<{
    flow: ReturnType<typeof useAddRepository>;
    removal: ReturnType<typeof useRemoveFromList>;
    view: View;
    error: string | null;
    busy: boolean;
    /** An update runs, not only an opening. */
    updating: boolean;
    problem: Problem | null;
    onRetry(projectId: ProjectId): void;
  }>,
) {
  const { flow, removal } = props;
  const regionShown = props.view?.mode === "active";
  return (
    <section
      className={
        regionShown ? `${styles["workspace"]} ${styles["regionShown"]}` : styles["workspace"]
      }
      aria-label="Project workspace"
      aria-busy={props.busy || flowRunning(flow.screen) || removalRunning(removal.screen)}
    >
      <WorkspaceView
        view={props.view}
        error={props.error}
        note={idleNote(flow.screen, removal.screen)}
        updating={props.updating}
        problem={props.problem}
        onRetry={props.onRetry}
      />
    </section>
  );
}

/** The workspace outside the add flow: the opened Project, or a prompt to choose one. */
function WorkspaceView(
  props: Readonly<{
    view: View;
    error: string | null;
    note: string | undefined;
    updating: boolean;
    problem: Problem | null;
    onRetry(projectId: ProjectId): void;
  }>,
) {
  const { view, problem } = props;
  if (view?.mode === "active") {
    return <ActiveWorkspace view={view} note={props.note} error={props.error} />;
  }
  if (view === null)
    return (
      <>
        <WorkspaceNotes note={props.note} error={props.error} />
        <ChooseProject />
      </>
    );
  return (
    <>
      <WorkspaceNotes note={props.note} error={props.error} />
      <SafeModeView view={view} updating={props.updating}>
        {problem === null ? null : (
          <UpgradeProblem
            key={problem.result.diagnostic.code}
            problem={problem}
            onRetry={() => props.onRetry(problem.projectId)}
          />
        )}
      </SafeModeView>
    </>
  );
}

/** An active Project: the Conversation region, with the note and the error in a strip above it. */
function ActiveWorkspace(
  props: Readonly<{
    view: ActiveProject;
    note: string | undefined;
    error: string | null;
  }>,
) {
  const { view } = props;
  const notes = props.note !== undefined || props.error;
  return (
    <>
      {notes ? (
        <div className={styles["noteStrip"]}>
          <WorkspaceNotes note={props.note} error={props.error} />
        </div>
      ) : null}
      <ConversationRegion
        key={view.activationId}
        name={view.name}
        access={view.label}
        activation={{
          projectId: view.projectId,
          activationId: view.activationId,
          readOnly: view.readOnly,
        }}
      />
    </>
  );
}

/** The latest note of what just happened, and the selection error, as the list's notices look. */
function WorkspaceNotes(props: Readonly<{ note: string | undefined; error: string | null }>) {
  return (
    <>
      {props.note === undefined ? null : (
        <p className={styles["note"]} role="status">
          <RunaIcon name="info" className={styles["noteIcon"]} />
          {props.note}
        </p>
      )}
      {props.error ? (
        <p className={styles["error"]} role="alert">
          <RunaIcon name="circle-x" className={styles["errorIcon"]} />
          {props.error}
        </p>
      ) : null}
    </>
  );
}
