import { RunaIcon, type RunaIconName } from "../icons/runa-icon.js";
import styles from "../sheet/sheet.module.css";
import type { Outcome, OutcomeAction } from "./outcomes.js";
import {
  buttonLook,
  type ScreenOf,
  SheetHead,
  SheetHeading,
  SheetHint,
  whileBusy,
} from "./sheet-parts.js";

const labels: Readonly<Record<OutcomeAction, (outcome: Outcome, name: string) => string>> = {
  open: (outcome, name) => (outcome.word === "Added" ? "Open Project" : `Open ${name}`),
  show: (_outcome, name) => `Show ${name}`,
  "add-another": () => "Add another repository",
  "choose-another": () => "Choose another folder",
  back: () => "Back to Projects",
  "check-git": () => "Check Git again",
  cancel: () => "Cancel",
  "retry-git": () => "Try again",
  "retry-preparation": () => "Try again",
  "retry-step": () => "Try again",
};

/** The outcome's buttons in page order: its first action is the primary one and is drawn last. */
const drawn = (actions: readonly OutcomeAction[]) => [...actions.slice(1), ...actions.slice(0, 1)];

/** The seal's stave: the tone's, with the drawing's own for four outcomes. */
function sealOf(outcome: Outcome): RunaIconName {
  if (outcome.tone === "broken") return "triangle-alert";
  if (outcome.tone === "success") return "circle-check";
  if (outcome.tone === "neutral") return outcome.word === "Not added" ? "git-branch" : "info";
  if (outcome.tone === "error") return outcome.word === "Not supported" ? "ban" : "circle-x";
  if (outcome.word === "Busy") return "clock";
  return outcome.forgetsGit ? "shield-check" : "triangle-alert";
}

/** The code to report, or an empty place that keeps the buttons at the foot's end. */
const Reference = ({ code }: Readonly<{ code: string | undefined }>) =>
  code === undefined ? <span /> : <p className={styles["reference"]}>Reference: {code}</p>;

/**
 * One outcome in the sheet: the head without a close button, then the seal, the status word, the
 * heading, what to do next, the reference and the buttons, all inside the element that carries
 * the tone. While "Try again" runs the step again, the buttons wait and the foot says so.
 */
export function OutcomeView(
  props: Readonly<{ screen: ScreenOf<"outcome">; onAction(action: OutcomeAction): void }>,
) {
  const { outcome, busy = false } = props.screen;
  const subject = outcome.projectName ?? "";
  return (
    <>
      <SheetHead selection={props.screen.selection} />
      <div className={styles["outcome"]} data-tone={outcome.tone}>
        <div className={styles["body"]}>
          <span className={styles["seal"]} aria-hidden="true">
            <RunaIcon name={sealOf(outcome)} />
          </span>
          <p className={styles["word"]}>{outcome.word}</p>
          <SheetHeading focusKey={`outcome-${outcome.title}`}>{outcome.title}</SheetHeading>
          {outcome.body.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
          {outcome.nothing === undefined ? null : (
            <p className={styles["nothing"]}>
              <RunaIcon name="minus" />
              {outcome.nothing}
            </p>
          )}
        </div>
        <footer className={styles["foot"]}>
          {busy ? <SheetHint busy /> : <Reference code={outcome.reference} />}
          <div className={styles["buttons"]}>
            {drawn(outcome.actions).map((action, index, all) => (
              <button
                key={action}
                type="button"
                className={buttonLook(index === all.length - 1 ? "primary" : "secondary")}
                {...whileBusy(busy)}
                onClick={busy ? undefined : () => props.onAction(action)}
              >
                {labels[action](outcome, subject)}
              </button>
            ))}
          </div>
        </footer>
      </div>
    </>
  );
}
