import { useEffect, useRef } from "react";
import { RunaIcon } from "./icons/runa-icon.js";
import styles from "./safe-mode-view.module.css";
import seixo from "./theme/seixo.module.css";
import type { UpgradeProblem as Problem } from "./use-project-upgrade.js";

/**
 * Why the update failed, inside the safe-mode card: the sentence, the reason and the reference
 * in one alert, then "Try again" only when the diagnostic says the same request can succeed
 * unchanged. Focus moves into the panel.
 */
export function UpgradeProblem(props: Readonly<{ problem: Problem; onRetry(): void }>) {
  const { diagnostic } = props.problem.result;
  const first = useRef<HTMLParagraphElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    (retry.current ?? first.current)?.focus();
  }, []);
  return (
    <div className={styles["problem"]}>
      <div className={styles["failure"]}>
        <RunaIcon name="circle-x" />
        <div className={styles["alert"]} role="alert">
          <p ref={first} className={styles["lead"]} tabIndex={-1}>
            This Project could not be updated. Your data is intact.
          </p>
          <p className={styles["sentence"]}>{diagnostic.message}</p>
          <p className={styles["code"]}>Reference: {diagnostic.code}</p>
        </div>
      </div>
      {diagnostic.retryable ? (
        <button
          ref={retry}
          type="button"
          className={`${seixo["button"]} ${seixo["primary"]} ${styles["retry"]}`}
          onClick={props.onRetry}
        >
          <RunaIcon name="rotate-ccw" />
          Try again
        </button>
      ) : null}
    </div>
  );
}
