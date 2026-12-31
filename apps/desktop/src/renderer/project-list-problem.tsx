import type { ReactNode } from "react";
import { isRegistryBroken } from "./add-repository-button.js";
import { RunaIcon, type RunaIconName } from "./icons/runa-icon.js";
import styles from "./projects/projects-sidebar.module.css";
import type { ListState, UserRefresh } from "./projects-list.js";
import { registryBrokenWords } from "./registry-broken-words.js";
import { projectsHeadingId } from "./shell/focus-headings.js";

/** A list notice: an icon in the tone's colour, a strong title, then its lines. */
function Notice(
  props: Readonly<{
    tone: "warn" | "broken" | "error";
    role: "status" | "alert";
    icon: RunaIconName;
    title: string;
    children: ReactNode;
  }>,
) {
  return (
    <div className={styles["notice"]} data-tone={props.tone} role={props.role}>
      <RunaIcon name={props.icon} />
      <div>
        <strong>{props.title}</strong>
        {props.children}
      </div>
    </div>
  );
}

/**
 * Why the saved list is not shown. A busy registry, a damaged one and any other failed read stay
 * distinct; the last one has its own button, under the same rule as Refresh.
 */
export function ListProblem({
  list,
  refresh,
}: Readonly<{ list: ListState; refresh: UserRefresh }>) {
  if (list.status === "unavailable" && list.code === "REGISTRY_BUSY")
    return (
      <Notice tone="warn" role="status" icon="clock" title="Saved Projects are busy">
        <p>Another Ragnarok window is updating them. Use Refresh in a moment.</p>
        <p className={styles["reference"]}>Reference: {list.code}</p>
      </Notice>
    );
  if (list.status === "broken" && isRegistryBroken(list))
    return (
      <Notice tone="broken" role="alert" icon="triangle-alert" title={registryBrokenWords.title}>
        <p>{registryBrokenWords.body}</p>
        <p className={styles["reference"]}>Reference: {list.code}</p>
      </Notice>
    );
  return (
    <Notice tone="error" role="alert" icon="circle-x" title="Projects could not be read">
      <p>Use Refresh to try again.</p>
      <p className={styles["reference"]}>
        {"code" in list ? `Reference: ${list.code}` : "Request cancelled"}
      </p>
      <button
        type="button"
        className={styles["noticeButton"]}
        aria-disabled={refresh.blocked ? "true" : undefined}
        onClick={() => {
          refresh.run();
          // A read that starts takes this notice away: focus goes to the heading, which stays.
          if (!refresh.blocked) document.getElementById(projectsHeadingId)?.focus();
        }}
      >
        <RunaIcon name="refresh-cw" />
        Refresh to try again
      </button>
    </Notice>
  );
}
