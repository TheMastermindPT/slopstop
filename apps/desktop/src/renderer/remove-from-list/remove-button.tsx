import { useState } from "react";
import { addingAnnouncement, busyAnnouncement } from "../busy-announcement.js";
import { RunaIcon } from "../icons/runa-icon.js";
import styles from "../projects/projects-sidebar.module.css";
import type { Entry, RowProps } from "../projects-list.js";

const cantRepair = "adding it was interrupted, and this version can't repair it.";

// Why Remove is blocked for this row: the open Project, or one whose add was interrupted (Q23).
function removeBlock(project: Entry, selected: boolean) {
  if (selected)
    return {
      reason: "Open now. Switch to another Project first to remove it.",
      announcement: "This Project is open. Switch to another Project first to remove it.",
    };
  if (project.registration === "incomplete")
    return {
      reason: `Can't be removed: ${cantRepair}`,
      announcement: `This Project can't be removed: ${cantRepair}`,
    };
  return undefined;
}

/**
 * The row's Remove action. A blocked row keeps it focusable; its reason is always in the page (the
 * button names it as its description) and shows on demand: while the pointer is in the row or the
 * button has focus, which also covers a press. Component state shows it, never a style rule alone.
 */
export function RemoveButton({
  project,
  name,
  selected,
  hot,
  ...props
}: RowProps &
  Readonly<{
    project: Entry;
    /** The row's name, as its Open button reads it. */
    name: string;
    selected: boolean;
    /** The pointer is inside the row. */
    hot: boolean;
  }>) {
  const [focused, setFocused] = useState(false);
  if (project.registration === "unbound") return null;
  const block = removeBlock(project, selected);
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
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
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
        <p className={styles["reason"]} id={reasonId} hidden={!(hot || focused)}>
          <RunaIcon name="lock" />
          <span>{block.reason}</span>
        </p>
      )}
    </>
  );
}
