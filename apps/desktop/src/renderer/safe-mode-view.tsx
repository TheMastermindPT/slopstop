import type {
  CanonicalProjectSwitchResult,
  ProjectDatabaseHealth,
  ProjectId,
} from "@slopstop/protocol";
import { type ReactNode, useId } from "react";
import { RunaIcon } from "./icons/runa-icon.js";
import { databaseWords } from "./projects-list.js";
import styles from "./safe-mode-view.module.css";
import { workHeading } from "./shell/focus-headings.js";
import seixo from "./theme/seixo.module.css";

/** What the page says while a Project's update runs: the card and the progress paragraph. */
export const updatingText = "Updating Project…";

/** What the centre knows of the Project in view, whatever its mode. */
export type ProjectInView = Readonly<{ projectId: ProjectId; name: string; label: string }>;

/** A Project that opened without writes, and each of its databases' health. */
type SafeModeProject = ProjectInView &
  Readonly<{
    mode: "safe-mode";
    canonical: ProjectDatabaseHealth;
    runtime: ProjectDatabaseHealth;
  }>;

type ReleaseFailure = Extract<CanonicalProjectSwitchResult, { status: "release-failed" }>;

/**
 * A Project that could not be closed on a switch, and why. The reason leaves when a new selection
 * starts (D44); the Project stays in view.
 */
type ReleaseFailedProject = ProjectInView &
  Readonly<{ mode: "release-failed"; diagnostic: ReleaseFailure["diagnostic"] | undefined }>;

export type UnwritableProject = SafeModeProject | ReleaseFailedProject;

function healthTone(status: ProjectDatabaseHealth["status"]): "accepted" | "amber" | "fault" {
  if (status === "healthy") return "accepted";
  return status === "migration-required" || status === "recovery-required" ? "amber" : "fault";
}

/** One database: its state and, when it is not healthy, the harness's reason and code. */
function DatabaseLine(props: Readonly<{ name: string; health: ProjectDatabaseHealth }>) {
  const { name, health } = props;
  const words = databaseWords(health.status);
  return (
    <li className={styles["line"]} data-tone={healthTone(health.status)}>
      <span className={styles["database"]}>{name}</span>
      <span className={styles["state"]}>{words.charAt(0).toUpperCase() + words.slice(1)}</span>
      {health.status === "healthy" ? null : (
        <>
          <span className={styles["reason"]}>{health.diagnostic.message}</span>
          <code className={styles["code"]}>{health.diagnostic.code}</code>
        </>
      )}
    </li>
  );
}

/** What is wrong, in one sentence under the card's title. */
const sentences = {
  "safe-mode": "Storage needs attention before this Project can be used.",
  "release-failed": "This Project could not be closed, so writes stay unavailable.",
} as const;

/** Why the Project could not be closed, while that try is the latest one. */
function ReleaseProblem(props: Readonly<{ diagnostic: ReleaseFailure["diagnostic"] }>) {
  const { diagnostic } = props;
  return (
    <div className={styles["failure"]}>
      <RunaIcon name="circle-x" />
      <div className={styles["alert"]} role="alert">
        <p className={styles["text"]}>{diagnostic.message}</p>
        <p className={styles["code"]}>Reference: {diagnostic.code}</p>
      </div>
    </div>
  );
}

/** Each database of a Project that opened without writes, or why one could not be closed. */
function CardDetails({ view }: Readonly<{ view: UnwritableProject }>) {
  if (view.mode === "release-failed")
    return view.diagnostic === undefined ? null : <ReleaseProblem diagnostic={view.diagnostic} />;
  return (
    <ul className={styles["lines"]}>
      <DatabaseLine name="Canonical" health={view.canonical} />
      <DatabaseLine name="Runtime" health={view.runtime} />
    </ul>
  );
}

/**
 * A Project in view that cannot be written: its head, and one card that says why. While its update
 * runs the card shows that for the eye only: the workspace's progress paragraph announces it (D43).
 * `children` is the failed update's problem, if any, shown last in the card.
 */
export function SafeModeView(
  props: Readonly<{ view: UnwritableProject; updating: boolean; children: ReactNode }>,
) {
  const { view, updating } = props;
  const title = useId();
  return (
    <div className={`${seixo["seixo"]} ${styles["view"]}`}>
      <div className={styles["head"]}>
        <h2 {...workHeading} className={styles["name"]} tabIndex={-1}>
          {`Project ${view.name}`}
        </h2>
        <p className={styles["label"]}>{view.label}</p>
        <code className={styles["code"]}>{view.projectId}</code>
      </div>
      <section className={styles["card"]} aria-labelledby={title}>
        <div className={styles["top"]}>
          <RunaIcon name="triangle-alert" />
          <h3 id={title} className={styles["title"]}>
            Writes unavailable
          </h3>
          <p className={styles["sentence"]}>{sentences[view.mode]}</p>
        </div>
        <CardDetails view={view} />
        {updating ? (
          <p className={styles["running"]} aria-hidden="true">
            <RunaIcon name="loader-circle" />
            {updatingText}
          </p>
        ) : null}
        {props.children}
      </section>
    </div>
  );
}
