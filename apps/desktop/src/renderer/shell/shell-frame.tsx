import type { ReactNode, Ref } from "react";
import styles from "./shell-frame.module.css";

/** Where a narrow window's sidebar is: drawn over the centre, or not in the page. */
export type SidebarPlace = "overlay" | "closed";

/** The dimmed area behind an overlay sidebar: decoration, marked so a press on it can be told. */
export const dimSelector = "[data-frame-dim]";
/** The centre's place: neither the strip above it nor the sidebar. */
export const centreSelector = "[data-frame-centre]";

/**
 * The frame under the rune bar: the rail, then the work area with the one sidebar place, and beside
 * it the strip's place above the centre. Layout and landmarks only; it holds no state.
 */
export function ShellFrame(
  props: Readonly<{
    rail: ReactNode;
    /** Above the centre, beside the sidebar: the harness status and its strip. */
    strip: ReactNode;
    sidebar: ReactNode;
    /** The sidebar's place in a narrow window; `undefined` when it has its column. */
    sidebarPlace: SidebarPlace | undefined;
    /** The element that holds the sidebar, in the page only while the sidebar is. */
    sidebarRef?: Ref<HTMLDivElement> | undefined;
    children: ReactNode;
    /** The work area's look while the old shell's styles still apply to it. */
    workClassName?: string | undefined;
  }>,
) {
  return (
    <div className={styles["frame"]} data-sidebar={props.sidebarPlace}>
      {props.rail}
      <main className={[styles["work"], props.workClassName].filter(Boolean).join(" ")}>
        <div className={styles["strip"]}>{props.strip}</div>
        {props.sidebarPlace === "closed" ? null : (
          <div ref={props.sidebarRef} className={styles["side"]}>
            {props.sidebar}
          </div>
        )}
        {props.sidebarPlace === "overlay" ? (
          <div className={styles["dim"]} aria-hidden="true" data-frame-dim="" />
        ) : null}
        <div className={styles["centre"]} data-frame-centre="">
          {props.children}
        </div>
      </main>
    </div>
  );
}
