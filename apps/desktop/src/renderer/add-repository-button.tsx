import { isRegistryBrokenCode, type RegistrationCapability } from "@slopstop/protocol";
import { busyAnnouncement } from "./busy-announcement.js";
import { RunaIcon } from "./icons/runa-icon.js";
import styles from "./projects/projects-sidebar.module.css";
import type { ListState } from "./projects-list.js";

/** Whether the saved list says the registry itself is damaged; adding is blocked then. */
export function isRegistryBroken(list: ListState): boolean {
  return list.status === "broken" && isRegistryBrokenCode(list.code);
}

function addHint(capability: RegistrationCapability, broken: boolean) {
  if (capability.status !== "available")
    return "Not available on Linux in this version. Adding repositories works on Windows only.";
  if (broken) return "Unavailable while saved Projects can't be read.";
  return "Choose a Git repository folder on this computer.";
}

/**
 * The entry point for adding a repository; blocked reasons stay focusable and readable. While
 * a Project is being opened or updated, the button stays focusable but does nothing.
 */
export function AddRepositoryButton(
  props: Readonly<{
    capability: RegistrationCapability;
    list: ListState;
    busy: boolean;
    onAdd(): void;
    announce(message: string): void;
  }>,
) {
  const broken = isRegistryBroken(props.list);
  const blocked = broken || props.capability.status !== "available";
  return (
    <div className={styles["add"]}>
      <button
        id="add-repository"
        type="button"
        className={styles["addButton"]}
        aria-describedby="add-hint"
        aria-disabled={blocked || props.busy ? "true" : undefined}
        onClick={() => {
          if (props.busy) props.announce(busyAnnouncement);
          else if (broken)
            props.announce("Adding is unavailable while saved Projects can't be read.");
          else if (blocked)
            props.announce("Adding repositories isn't available on Linux in this version.");
          else props.onAdd();
        }}
      >
        <RunaIcon name="plus" />
        Add existing repository
      </button>
      <p id="add-hint" className={styles["addHint"]} data-blocked={blocked ? "true" : undefined}>
        {addHint(props.capability, broken)}
      </p>
    </div>
  );
}
