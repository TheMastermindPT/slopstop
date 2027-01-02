import type { ProjectDatabaseHealth } from "@slopstop/protocol";
import type { ReactNode } from "react";
import { RunaIcon } from "./icons/runa-icon.js";
import type {
  CentreAction,
  CentreState,
  CentreTone,
  Database,
  UnwritableView,
} from "./project-row-state.js";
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

const toneWords = {
  amber: "Needs you",
  blood: "Failed",
  broken: "Broken",
  frost: "Working",
} as const satisfies Record<CentreTone, string>;

const outer = "M12 1.5L22.5 12L12 22.5L1.5 12Z";

/** What is inside each tone's diamond, so that the shape alone tells them apart. */
const glyphs = {
  amber: null,
  blood: <path d="M9.7 9.7L14.3 14.3M14.3 9.7L9.7 14.3" />,
  broken: <path d="M12 4.6L19.4 12L12 19.4L4.6 12ZM12 8.4V12.6M12 15.3V15.5" />,
  frost: <circle className={styles["pulse"]} cx="12" cy="12" r="1.6" />,
} as const satisfies Record<CentreTone, ReactNode>;

/** The diamond of a tone with its glyph, over its halo: decoration, since the word says it too. */
function Sign({ tone }: Readonly<{ tone: CentreTone }>) {
  return (
    <span className={styles["sign"]} aria-hidden="true">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path className={styles["diamond"]} d={outer} />
        {glyphs[tone]}
      </svg>
      {tone === "amber" ? <RunaIcon name="flame" className={styles["flame"]} /> : null}
    </span>
  );
}

/**
 * The eclipse: one sign, one state word, one title and one sentence for something that stops the
 * person's work. Broken also shows its reference. A failure is an alert, so each new answer needs
 * a new element: the caller gives it a new key. `children` are its button and its Details.
 */
function Eclipse(
  props: Readonly<{
    tone: CentreTone;
    title: string;
    sentence: string;
    reference: string | undefined;
    children: ReactNode;
  }>,
) {
  const { tone } = props;
  return (
    <section className={styles["eclipse"]} data-tone={tone} aria-labelledby={titleId}>
      <Sign tone={tone} />
      <div
        className={styles["says"]}
        role={tone === "blood" || tone === "broken" ? "alert" : undefined}
      >
        <p className={styles["word"]}>{toneWords[tone]}</p>
        <h3 id={titleId} className={styles["title"]} tabIndex={-1}>
          {props.title}
        </h3>
        <div className={styles["rule"]} aria-hidden="true">
          <span className={styles["knot"]} />
        </div>
        <p className={styles["sentence"]}>{props.sentence}</p>
        {tone === "broken" && props.reference !== undefined ? (
          <Reference code={props.reference} />
        ) : null}
      </div>
      {props.children}
    </section>
  );
}

const Reference = ({ code }: Readonly<{ code: string }>) => (
  <p className={styles["reference"]}>Reference: {code}</p>
);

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
          <code className={styles["reference"]}>Reference: {diagnostic.code}</code>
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
      <summary>
        <RunaIcon name="chevron-right" />
        Details
      </summary>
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
      {[...codes].map((code) => (code === undefined ? null : <Reference key={code} code={code} />))}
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
