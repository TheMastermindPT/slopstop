import { type ReactNode, useEffect, useRef } from "react";
import { RunaIcon } from "../icons/runa-icon.js";
import styles from "../sheet/sheet.module.css";
import { sheetHeading } from "../shell/focus-headings.js";
import seixo from "../theme/seixo.module.css";
import type { FlowScreen, Selection } from "./use-add-repository.js";

/** The add flow's screen of one kind. */
export type ScreenOf<Kind extends FlowScreen["kind"]> = Extract<FlowScreen, { kind: Kind }>;

const steps = ["Folder", "Trust", "Git version", "Git access", "Confirm"] as const;

const queries = [
  ["--is-inside-work-tree", "Is this a working folder?"],
  ["--is-bare-repository", "Is it a bare repository?"],
  ["--is-inside-git-dir", "Is it inside a .git folder?"],
  ["--path-format=absolute --show-toplevel", "Where does the working folder start?"],
  ["--absolute-git-dir", "Where is this folder's .git data?"],
  ["--path-format=absolute --git-common-dir", "Which repository does it share history with?"],
] as const;

/** The element that says whether Esc cancels; a button that cannot act points at it. */
const hintId = "sheet-hint";

/** The foot's words on whether Esc cancels: the reason of every button that waits. */
export const SheetHint = ({ busy }: Readonly<{ busy: boolean }>) => (
  <span id={hintId} className={styles["hint"]} data-busy={busy || undefined}>
    {busy ? "Running — cannot be cancelled" : "Esc cancels"}
  </span>
);

/** What a sheet button carries while a step runs: focusable, unavailable, and saying why. */
export const whileBusy = (busy: boolean) =>
  busy ? ({ "aria-disabled": "true", "aria-describedby": hintId } as const) : {};

/** A sheet button's look: the Seixo button (its unavailable look and ring) in one of three fills. */
export const buttonLook = (fill: "primary" | "secondary" | "ghost") =>
  fill === "primary"
    ? `${seixo["button"]} ${seixo["primary"]} ${styles["button"]} ${styles["primary"]}`
    : `${seixo["button"]} ${styles["button"]} ${styles[fill]}`;

/** Esc acts as Cancel while a decision step is idle. */
export function useEscape(cancellable: boolean, onCancel: () => void) {
  useEffect(() => {
    if (!cancellable) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onCancel();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [cancellable, onCancel]);
}

/** The sheet's heading: it names the dialog and takes focus whenever a new step or state shows. */
export function SheetHeading({
  children,
  focusKey,
}: Readonly<{ children: ReactNode; focusKey: string }>) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [focusKey]);
  return (
    <h2 {...sheetHeading} tabIndex={-1} ref={heading}>
      {children}
    </h2>
  );
}

/**
 * The sheet's head: its subject and, on a step, the close button. The add flow's subject is the
 * chosen folder, under the flow's name and a label for a screen reader (an outcome of a failed
 * folder choice has neither folder nor label). The removal's subject is the Project, with its
 * short id when its name is not enough; its flow name is in the sheet's body, so the head says
 * none. An outcome has no close button.
 */
export function SheetHead(
  props: Readonly<{
    selection?: Selection | undefined;
    project?: Readonly<{ name: string; shortId?: string | undefined }> | undefined;
    /** The close button of a step: it ignores a press while the step runs. */
    close?: Readonly<{ busy: boolean; onCancel(): void }> | undefined;
  }>,
) {
  const { selection, project, close } = props;
  return (
    <header className={styles["head"]}>
      {project === undefined ? <p className={styles["srOnly"]}>Add existing repository</p> : null}
      {project === undefined ? null : (
        <div className={styles["subject"]}>
          <RunaIcon name="folder-git-2" />
          <strong>{project.name}</strong>
          {project.shortId === undefined ? null : (
            <>
              {" "}
              <code>{project.shortId}</code>
            </>
          )}
        </div>
      )}
      {selection === undefined ? null : (
        <div className={styles["subject"]}>
          <RunaIcon name="folder-git-2" />
          <span className={styles["srOnly"]}>Selected folder</span>{" "}
          <strong>{selection.folder}</strong> <code>{selection.directory}</code>
        </div>
      )}
      {close === undefined ? null : (
        <button
          type="button"
          className={`${seixo["button"]} ${styles["close"]}`}
          aria-label="Cancel"
          {...whileBusy(close.busy)}
          onClick={close.busy ? undefined : close.onCancel}
        >
          <RunaIcon name="x" />
        </button>
      )}
    </header>
  );
}

/** The five steps, with the current one and the ones done said in words. */
export function Progress({ current }: Readonly<{ current: number }>) {
  return (
    <ol className={styles["progress"]} aria-label="Progress">
      {steps.map((label, index) => {
        if (index === current)
          return (
            <li key={label} aria-current="step" data-mark="current">
              <span className={styles["node"]} aria-hidden="true" />
              {label}
              <span className={styles["srOnly"]}> (current, step {index + 1} of 5)</span>
            </li>
          );
        return (
          <li key={label} data-mark={index < current ? "done" : "upcoming"}>
            <span className={styles["node"]} aria-hidden="true" />
            {label}
            {index < current ? <span className={styles["srOnly"]}> (done)</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

/** The six queries, folded until asked for; open while they run. */
export function Queries({ open }: Readonly<{ open: boolean }>) {
  return (
    <details className={styles["queries"]} open={open || undefined}>
      <summary>
        <RunaIcon name="chevron-right" />
        The six read-only queries
      </summary>
      <ol>
        {queries.map(([query, meaning]) => (
          <li key={query}>
            <code>git rev-parse {query}</code> {meaning}
          </li>
        ))}
      </ol>
    </details>
  );
}

/**
 * The foot of a step: the Esc hint and the two buttons. While the step runs the buttons stay
 * focusable (Tab has somewhere to go inside the sheet), say they are unavailable and ignore a press.
 */
export function SheetFoot(
  props: Readonly<{ primary: string; busy: boolean; onPrimary(): void; onCancel(): void }>,
) {
  const { busy } = props;
  return (
    <footer className={styles["foot"]}>
      <SheetHint busy={busy} />
      <div className={styles["buttons"]}>
        <button
          type="button"
          className={buttonLook("ghost")}
          {...whileBusy(busy)}
          onClick={busy ? undefined : props.onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className={buttonLook("primary")}
          {...whileBusy(busy)}
          onClick={busy ? undefined : props.onPrimary}
        >
          {props.primary}
        </button>
      </div>
    </footer>
  );
}
