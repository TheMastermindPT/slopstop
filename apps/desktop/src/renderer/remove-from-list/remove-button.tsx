import { addingAnnouncement, busyAnnouncement } from "../busy-announcement.js";
import { RunaIcon } from "../icons/runa-icon.js";
import styles from "../projects/projects-sidebar.module.css";
import type { Entry, RowProps } from "../projects-list.js";
import { RowPlate } from "../row-plate.js";

const cantRepair = "adding it was interrupted, and this version can't repair it.";

/** Why Remove is blocked for this row: its add was interrupted (Q23). */
export function removeBlock(project: Entry) {
  if (project.registration === "incomplete")
    return {
      reason: `Can't be removed: ${cantRepair}`,
      announcement: `This Project can't be removed: ${cantRepair}`,
    };
  return undefined;
}

/**
 * The row's Remove action. A blocked row keeps it focusable; its reason is always in the page (the
 * button names it as its description) and shows on demand: while the pointer is on the button or it
 * has focus, which also covers a press. The row says when, since it shows one text at a time.
 */
export function RemoveButton({
  project,
  name,
  reasonShown,
  onFocused,
  ...props
}: RowProps &
  Readonly<{
    project: Entry;
    /** The row's name, as its Open button reads it. */
    name: string;
    /** Whether the reason why it waits shows now. */
    reasonShown: boolean;
    /** The button took the focus, or lost it. */
    onFocused(focused: boolean): void;
  }>) {
  if (project.registration === "unbound") return null;
  const block = removeBlock(project);
  const reasonId = `reason-${project.projectId}`;
  return (
    <>
      <button
        type="button"
        className={styles["remove"]}
        data-remove={project.projectId}
        aria-label={`Remove ${name} from list`}
        aria-disabled={block === undefined && !props.busy && !props.adding ? undefined : "true"}
        aria-describedby={block === undefined ? undefined : reasonId}
        onFocus={() => onFocused(true)}
        onBlur={() => onFocused(false)}
        onClick={() => {
          if (block !== undefined) props.announce(block.announcement);
          else if (props.busy) props.announce(busyAnnouncement);
          else if (props.adding) props.announce(addingAnnouncement);
          else props.onRemove(project);
        }}
      >
        Remove
      </button>
      {block === undefined ? null : (
        <RowPlate className={styles["reason"]} id={reasonId} shown={reasonShown}>
          <RunaIcon name="lock" />
          <span>{block.reason}</span>
        </RowPlate>
      )}
    </>
  );
}
