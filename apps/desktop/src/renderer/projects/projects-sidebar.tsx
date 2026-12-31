import type { RegistrationCapability } from "@slopstop/protocol";
import type { Ref } from "react";
import { AddRepositoryButton } from "../add-repository-button.js";
import { RunaIcon } from "../icons/runa-icon.js";
import { type ListState, ProjectRows, type RowProps, type UserRefresh } from "../projects-list.js";
import { projectsHeading } from "../shell/focus-headings.js";
import seixo from "../theme/seixo.module.css";
import styles from "./projects-sidebar.module.css";

/**
 * The Projects sidebar: the section name with Refresh, the rune rule (decoration), the add button,
 * the rows or the reason they are not shown, and the foot line. It keeps no state and no scroll
 * memory: the workspace owns both, and reads this element's scroll position through `ref`.
 */
export function ProjectsSidebar(
  props: Readonly<{
    ref?: Ref<HTMLElement>;
    list: ListState;
    capability: RegistrationCapability;
    /** A Project is being opened or updated. */
    busy: boolean;
    refresh: UserRefresh;
    rows: RowProps;
    onAdd(): void;
  }>,
) {
  return (
    <aside
      ref={props.ref}
      aria-label="Projects"
      className={`${seixo["seixo"]} ${styles["sidebar"]}`}
    >
      <div className={styles["head"]}>
        <h2 {...projectsHeading} className={styles["heading"]} tabIndex={-1}>
          Projects
        </h2>
        <button
          type="button"
          className={styles["iconButton"]}
          aria-label="Refresh"
          aria-disabled={props.refresh.blocked ? "true" : undefined}
          onClick={props.refresh.run}
        >
          <RunaIcon name="refresh-cw" />
        </button>
      </div>
      <div aria-hidden="true" className={styles["rule"]}>
        <span className={styles["ruleDiamond"]} />
      </div>
      <AddRepositoryButton
        capability={props.capability}
        list={props.list}
        busy={props.busy}
        onAdd={props.onAdd}
        announce={props.rows.announce}
      />
      <div aria-busy={props.list.status === "loading"}>
        <ProjectRows list={props.list} refresh={props.refresh} {...props.rows} />
      </div>
      <p className={styles["foot"]}>Local Projects. No repository commands run while listing.</p>
    </aside>
  );
}
