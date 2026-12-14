import type {
  CanonicalProjectSwitchResult,
  ProjectDatabaseHealth,
  ProjectId,
} from "@slopstop/protocol";
import { type ReactNode, useId } from "react";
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
      <span>{name}</span>
      <span>{words.charAt(0).toUpperCase() + words.slice(1)}</span>
      {health.status === "healthy" ? null : (
        <>
          <span className={styles["reason"]}>{health.diagnostic.message}</span>
          <code className={styles["code"]}>{health.diagnostic.code}</code>
        </>
      )}
    </li>
  );
}

/** Why a Project opened without writes: what is wrong, then each of its databases. */
function StorageProblem(props: Readonly<{ view: SafeModeProject }>) {
  return (
    <>
      <p className={styles["text"]}>Storage needs attention before this Project can be used.</p>
      <ul className={styles["lines"]}>
        <DatabaseLine name="Canonical" health={props.view.canonical} />
        <DatabaseLine name="Runtime" health={props.view.runtime} />
      </ul>
    </>
  );
}

/** Why a Project that could not be closed stays in view without writes. */
function ReleaseProblem(props: Readonly<{ view: ReleaseFailedProject }>) {
  const { diagnostic } = props.view;
  return (
    <>
      <p className={styles["text"]}>
        This Project could not be closed, so writes stay unavailable.
      </p>
      {diagnostic === undefined ? null : (
        <div className={styles["alert"]} role="alert">
          <p className={styles["text"]}>{diagnostic.message}</p>
          <p className={styles["code"]}>Reference: {diagnostic.code}</p>
        </div>
      )}
    </>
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
      <h2 {...workHeading} className={styles["name"]} tabIndex={-1}>
        {`Project ${view.name}`}
      </h2>
      <p className={styles["text"]}>{view.label}</p>
      <code className={styles["code"]}>{view.projectId}</code>
      <section className={styles["card"]} aria-labelledby={title}>
        <h3 id={title} className={styles["title"]}>
          Writes unavailable
        </h3>
        {view.mode === "safe-mode" ? (
          <StorageProblem view={view} />
        ) : (
          <ReleaseProblem view={view} />
        )}
        {updating ? (
          <p className={styles["text"]} aria-hidden="true">
            {updatingText}
          </p>
        ) : null}
        {props.children}
      </section>
    </div>
  );
}
