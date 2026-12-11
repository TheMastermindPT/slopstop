import { type ReactNode, useEffect, useRef } from "react";
import styles from "../projects-workspace.module.css";
import { workHeading } from "../shell/focus-headings.js";
import type { FlowScreen } from "./use-add-repository.js";

/*
 * The parts the removal screens draw until `sp-s4-removal-sheet`: the step heading with the work
 * heading's id, the step actions, the busy line and Esc as Cancel. The add flow's own parts are in
 * `sheet-parts.tsx`.
 */

/** The step heading; it takes focus whenever a new step or state is shown. */
export function StepHeading({
  children,
  focusKey,
}: Readonly<{ children: ReactNode; focusKey: string }>) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [focusKey]);
  return (
    <h2 {...workHeading} tabIndex={-1} ref={heading}>
      {children}
    </h2>
  );
}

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

export function StepActions(
  props: Readonly<{ primary: string; busy: boolean; onPrimary(): void; onCancel(): void }>,
) {
  return (
    <div className={styles["actions"]}>
      <button type="button" disabled={props.busy} onClick={props.onPrimary}>
        {props.primary}
      </button>
      <button type="button" disabled={props.busy} onClick={props.onCancel}>
        Cancel
      </button>
      <span>{props.busy ? "Running — cannot be cancelled" : "Esc cancels"}</span>
    </div>
  );
}

export function BusyLine({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <p className={styles["busyLine"]} role="status">
      {children}
    </p>
  );
}

export type ScreenOf<Kind extends FlowScreen["kind"]> = Extract<FlowScreen, { kind: Kind }>;
