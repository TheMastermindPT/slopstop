import type { ProjectActivationId, ProjectId } from "@slopstop/protocol";
import { flowRunning } from "./add-repository/flow-view.js";
import type { useAddRepository } from "./add-repository/use-add-repository.js";
import { ConversationRegion } from "./conversation/conversation-region.js";
import { RunaIcon } from "./icons/runa-icon.js";
import { type CentreAction, centreState, type RowContext } from "./project-row-state.js";
import { ChooseProject } from "./projects/choose-project.js";
import styles from "./projects-workspace.module.css";
import type { RemovalScreen, useRemoveFromList } from "./remove-from-list/use-remove-from-list.js";
import { SafeModeView, type UnwritableProject } from "./safe-mode-view.js";

/** An active Project, with its current activation and that activation's access. */
type ActiveProject = Readonly<{
  projectId: ProjectId;
  name: string;
  label: string;
  mode: "active";
  activationId: ProjectActivationId;
  readOnly: boolean;
}>;

export type View = ActiveProject | UnwritableProject | null;

const removalRunning = (screen: RemovalScreen) => screen.kind === "confirm" && screen.busy;

type ViewProps = Readonly<{
  view: View;
  error: string | null;
  /** How the latest add or removal ended, when it left a note. */
  note: string | undefined;
  busy: boolean;
  /** What the window knows of the Project in view: the same facts that its row reads. */
  known: Pick<RowContext, "updating" | "switchable" | "findings">;
  /** The number of the latest answer that left the Project in view not open normally. */
  answer: number;
  onTry(projectId: ProjectId, action: CentreAction): void;
}>;

/**
 * The workspace region: the Project view. The add flow and the removal are Sheets over it, so the
 * view stays behind them; the region is busy while either runs.
 */
export function WorkspaceSection({
  flow,
  removal,
  ...props
}: ViewProps &
  Readonly<{
    flow: ReturnType<typeof useAddRepository>;
    removal: ReturnType<typeof useRemoveFromList>;
  }>) {
  const regionShown = props.view?.mode === "active";
  return (
    <section
      className={
        regionShown ? `${styles["workspace"]} ${styles["regionShown"]}` : styles["workspace"]
      }
      aria-label="Project workspace"
      aria-busy={props.busy || flowRunning(flow.screen) || removalRunning(removal.screen)}
    >
      <WorkspaceView {...props} />
    </section>
  );
}

/** The workspace outside the add flow: the opened Project, or a prompt to choose one. */
function WorkspaceView(props: ViewProps) {
  const { view } = props;
  if (view?.mode === "active") {
    return <ActiveWorkspace view={view} note={props.note} error={props.error} />;
  }
  return (
    <>
      <WorkspaceNotes note={props.note} error={props.error} />
      {view === null ? (
        <ChooseProject />
      ) : (
        <SafeModeView
          view={view}
          state={centreState(view, props.known)}
          answer={props.answer}
          busy={props.busy}
          onTry={(action) => props.onTry(view.projectId, action)}
        />
      )}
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
