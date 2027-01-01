import type { ProjectId } from "@slopstop/protocol";
import { useSyncExternalStore } from "react";
import {
  buttonLook,
  SheetFoot,
  SheetHead,
  SheetHeading,
  useEscape,
} from "../add-repository/sheet-parts.js";
import { useConversationMemoryStore } from "../conversation/conversation-memory.js";
import { RunaIcon, type RunaIconName } from "../icons/runa-icon.js";
import { Sheet, type SheetMessage } from "../sheet/sheet.js";
import styles from "../sheet/sheet.module.css";
import { sheetHeadingId } from "../shell/focus-headings.js";
import {
  closingLine,
  type RemovalFailure,
  type RemovalScreen,
  type useRemoveFromList,
} from "./use-remove-from-list.js";

type Removal = ReturnType<typeof useRemoveFromList>;

const closingEffect = ["info", "info", closingLine] as const;
const effects = [
  ["minus", "out", "It disappears from your Projects list."],
  ["circle-check", "kept", "Its Ragnarok data stays saved on this computer."],
  ["circle-check", "kept", "The repository and its files are not changed."],
  [
    "info",
    "info",
    "Adding the same folder again brings this Project back: the same Project, not a copy.",
  ],
] as const;

const draftEffect = [
  "info",
  "info",
  "Your unsaved message is kept only until Ragnarok closes.",
] as const;

/** Whether the window holds message text of this Project that is not saved, now. */
function useUnsavedText(projectId: ProjectId): boolean {
  const memory = useConversationMemoryStore();
  const { text } = useSyncExternalStore(memory.subscribe, () => memory.get(projectId));
  return text.trim() !== "";
}

/** The stave of a failure's seal: every failure of one tone has the same. */
const seals: Readonly<Record<RemovalFailure["tone"], RunaIconName>> = {
  warn: "clock",
  error: "circle-x",
  broken: "triangle-alert",
};

/**
 * The question, in the sheet: the Project in the head with the close button, the flow's name, the
 * question, what removing does and the foot. Esc is Cancel while it is idle; while the removal
 * runs nothing cancels or repeats it.
 */
function Confirmation({
  screen,
  removal,
}: Readonly<{ screen: Extract<RemovalScreen, { kind: "confirm" }>; removal: Removal }>) {
  const { target, closing } = screen;
  const cancel = () => removal.back(target);
  useEscape(!screen.busy, cancel);
  const draft = useUnsavedText(target.projectId);
  const lines = [...(closing ? [closingEffect] : []), ...effects, ...(draft ? [draftEffect] : [])];
  return (
    <>
      <SheetHead project={screen.target} close={{ busy: screen.busy, onCancel: cancel }} />
      <div className={styles["body"]}>
        <p>Remove from list</p>
        <SheetHeading focusKey={`remove-${screen.target.projectId}-${screen.busy}`}>
          Remove {screen.target.name} from the list?
        </SheetHeading>
        <ul className={styles["effects"]}>
          {lines.map(([icon, tone, line]) => (
            <li key={line} data-tone={tone}>
              <RunaIcon name={icon} /> <span>{line}</span>
            </li>
          ))}
        </ul>
        {screen.busy ? (
          <p className={styles["busy"]} role="status">
            {closing ? "Closing and removing from the list…" : "Removing from the list…"}
          </p>
        ) : null}
      </div>
      <SheetFoot
        primary={closing ? "Close and remove" : "Remove from list"}
        busy={screen.busy}
        onPrimary={() => removal.remove({ target, closing })}
        onCancel={cancel}
      />
    </>
  );
}

/**
 * A removal that did not happen, as an outcome in the sheet: no close button, the seal (decoration),
 * the status word, the heading, what it means, the reference and the buttons, the primary one last.
 * Esc goes back.
 */
function Failure({
  screen,
  removal,
}: Readonly<{ screen: Extract<RemovalScreen, { kind: "failure" }>; removal: Removal }>) {
  const { failure, target } = screen;
  const back = () => removal.back(target);
  useEscape(true, back);
  return (
    <>
      <SheetHead project={target} />
      <div className={styles["outcome"]} data-tone={failure.tone}>
        <div className={styles["body"]}>
          <span className={styles["seal"]} aria-hidden="true">
            <RunaIcon name={seals[failure.tone]} />
          </span>
          <p className={styles["word"]}>{failure.word}</p>
          <SheetHeading focusKey={`removal-${failure.title}`}>{failure.title}</SheetHeading>
          <p>{failure.body}</p>
          {failure.nothing === undefined ? null : (
            <p className={styles["nothing"]}>
              <RunaIcon name="minus" />
              {failure.nothing}
            </p>
          )}
        </div>
        <footer className={styles["foot"]}>
          <p className={styles["reference"]}>Reference: {failure.reference}</p>
          <div className={styles["buttons"]}>
            {failure.retry ? (
              <>
                <button type="button" className={buttonLook("secondary")} onClick={back}>
                  Cancel
                </button>
                <button
                  type="button"
                  className={buttonLook("primary")}
                  onClick={() => removal.remove({ target, closing: screen.closing })}
                >
                  Try again
                </button>
              </>
            ) : (
              <button type="button" className={buttonLook("primary")} onClick={back}>
                Back to Projects
              </button>
            )}
          </div>
        </footer>
      </div>
    </>
  );
}

/**
 * The removal as one modal Sheet over the Projects screen, or nothing while no removal is asked
 * for. The Sheet stays the same element from the question to a failure.
 */
export function RemovalSheet(
  props: Readonly<{ removal: Removal; message: SheetMessage; since: number }>,
) {
  const { screen } = props.removal;
  if (screen.kind === "idle") return null;
  return (
    <Sheet
      labelledBy={sheetHeadingId}
      kind={screen.kind === "failure" ? "outcome" : "step"}
      message={props.message}
      since={props.since}
    >
      {screen.kind === "confirm" ? (
        <Confirmation screen={screen} removal={props.removal} />
      ) : (
        <Failure screen={screen} removal={props.removal} />
      )}
    </Sheet>
  );
}
