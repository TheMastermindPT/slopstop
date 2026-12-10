import eclipse from "../brand/eclipse-slot.svg";
import { workHeading } from "../shell/focus-headings.js";
import seixo from "../theme/seixo.module.css";
import styles from "./choose-project.module.css";

/**
 * The centre while no Project is in view: the eclipse (decoration), the work area's heading, the
 * rune rule (decoration) and one line of what to do.
 */
export function ChooseProject() {
  return (
    <div className={`${seixo["seixo"]} ${styles["choose"]}`}>
      <img className={styles["eclipse"]} src={eclipse} alt="" width="193" height="193" />
      <h2 {...workHeading} className={styles["title"]} tabIndex={-1}>
        Choose a Project
      </h2>
      <div aria-hidden="true" className={styles["rule"]}>
        <span className={styles["diamond"]} />
      </div>
      <p className={styles["text"]}>
        Open a saved Project to continue its work, or add an existing repository. Access is checked
        when you open a Project.
      </p>
    </div>
  );
}
