import type { ProjectDatabaseHealth } from "@slopstop/protocol";
import { DetailsSummary, Eclipse, Reference, referenceLook } from "./eclipse.js";
import { RunaIcon } from "./icons/runa-icon.js";
import type { CentreAction, CentreState, Database, UnwritableView } from "./project-row-state.js";
import styles from "./safe-mode-view.module.css";
import { workHeading } from "./shell/focus-headings.js";
import seixo from "./theme/seixo.module.css";

/** A Project in view that cannot be written, and how it is named. */
export type UnwritableProject = UnwritableView & Readonly<{ name: string }>;

const titleId = "eclipse-title";
const actionId = "eclipse-action";

/** Moves the focus to the eclipse in the centre: to its button, else to its title. */
export const focusEclipse = () =>
  (document.getElementById(actionId) ?? document.getElementById(titleId))?.focus();

const databaseWords = {
  healthy: "Healthy",
  "migration-required": "Needs its update",
  corrupt: "Damaged",
  "unsupported-newer": "Saved by a newer version",
  missing: "Missing",
  "identity-conflict": "Doesn't match",
  "recovery-required": "Needs repair",
  unavailable: "Can't be read now",
  broken: "Unknown problem",
} as const satisfies Record<ProjectDatabaseHealth["status"], string>;

const databaseNames = {
  canonical: { name: "Project data", technical: "Canonical" },
  runtime: { name: "Working data", technical: "Runtime" },
} as const satisfies Record<Database, object>;

/** One database: its state and the harness's own message. `coded` also shows its code. */
function DatabaseLine(
  props: Readonly<{
    database: Database;
    /** Not given for a Project that could not be closed: nobody looked. */
    health: ProjectDatabaseHealth | undefined;
    coded: boolean;
  }>,
) {
  const { health } = props;
  const { name, technical } = databaseNames[props.database];
  const diagnostic =
    health === undefined || health.status === "healthy" ? undefined : health.diagnostic;
  return (
    <div className={styles["database"]}>
      <dt>
        {name} <small>{technical}</small>
      </dt>
      <dd>
        <b>{health === undefined ? "Not checked" : databaseWords[health.status]}</b>
        {diagnostic === undefined ? null : <span>{diagnostic.message}</span>}
        {diagnostic !== undefined && props.coded ? (
          <code className={referenceLook}>Reference: {diagnostic.code}</code>
        ) : null}
      </dd>
    </div>
  );
}

const accessWords = {
  "safe-mode": "Opened without saving. Nothing is written until this is solved.",
  "release-failed": "Nothing can be saved in it now.",
} as const satisfies Record<UnwritableView["mode"], string>;

/** The facts behind the sentence, closed until the person asks: access, id, databases, reason. */
function Details({ view, state }: Readonly<{ view: UnwritableView; state: CentreState }>) {
  const { failure, other, reference } = state;
  const health = view.mode === "safe-mode" ? view : undefined;
  // Broken shows its reference outside; a failure behind another fault has a code of its own.
  const codes = new Set([failure?.code, reference]);
  if (state.tone === "broken") codes.delete(reference);
  return (
    <details className={styles["details"]}>
      <DetailsSummary />
      <dl className={styles["facts"]}>
        <dt>Access</dt>
        <dd>{accessWords[view.mode]}</dd>
        <dt>Project ID</dt>
        <dd>
          <code>{view.projectId}</code>
        </dd>
      </dl>
      <dl className={styles["databases"]}>
        <DatabaseLine
          database="canonical"
          health={health?.canonical}
          coded={other === "canonical"}
        />
        <DatabaseLine database="runtime" health={health?.runtime} coded={other === "runtime"} />
      </dl>
      {failure === undefined ? null : <p className={styles["reason"]}>{failure.message}</p>}
      {[...codes].map((code) =>
        code === undefined ? null : <Reference key={code} code={code} className={styles["code"]} />,
      )}
    </details>
  );
}

/**
 * A Project in view that does not open normally: its heading, which F6 finds, over the eclipse
 * that says how it is. While its update runs nothing here is live: the workspace's progress
 * paragraph announces it (D43).
 */
export function SafeModeView(
  props: Readonly<{
    view: UnwritableProject;
    state: CentreState;
    /** The number of the answer that this shows: each new one is read out again. */
    answer: number;
    /** A Project opens or is updated: the button stays, and waits. */
    busy: boolean;
    onTry(action: CentreAction): void;
  }>,
) {
  const { view, state } = props;
  const { action } = state;
  return (
    <div className={`${seixo["seixo"]} ${styles["view"]}`}>
      <h2 {...workHeading} className={styles["name"]} tabIndex={-1}>
        {`Project ${view.name}`}
      </h2>
      <Eclipse
        key={props.answer}
        titleId={titleId}
        tone={state.tone}
        title={state.title}
        sentence={state.sentence}
        reference={state.reference}
      >
        {action === undefined ? null : (
          <button
            id={actionId}
            type="button"
            className={`${seixo["button"]} ${seixo["primary"]} ${styles["action"]}`}
            aria-disabled={props.busy ? "true" : undefined}
            onClick={() => props.onTry(action)}
          >
            <RunaIcon name="rotate-ccw" />
            Try again
          </button>
        )}
        <Details view={view} state={state} />
      </Eclipse>
    </div>
  );
}
