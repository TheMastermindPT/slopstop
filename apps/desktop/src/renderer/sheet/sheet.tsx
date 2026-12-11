import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import seixo from "../theme/seixo.module.css";
import styles from "./sheet.module.css";

/** One announcement of the workspace, numbered so the same words twice are two messages. */
export type SheetMessage = Readonly<{ sequence: number; text: string }>;

/**
 * A modal sheet over the window: a native dialog, opened as a modal in the layout phase of its
 * mount (before any child's focus effect) and closed only by unmounting. The browser never closes
 * it by itself (`closedby="none"`); it owns no flow state and no key handler.
 *
 * The page behind a modal dialog is silent to a screen reader, so the sheet holds its own polite
 * live paragraph. It is in the page, empty, when the sheet mounts, and receives each message later
 * than `since` in a later commit: a message from before this open is never copied. Each message is
 * a new node in the paragraph (keyed by its number), so the same words twice change the page twice.
 */
export function Sheet(
  props: Readonly<{
    /** The id of the heading that names the dialog. */
    labelledBy: string;
    kind: "step" | "outcome";
    message: SheetMessage;
    /** The sequence number of the last message from before this open. */
    since: number;
    children: ReactNode;
  }>,
) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element !== null && !element.open) element.showModal();
  }, []);
  const [spoken, setSpoken] = useState<SheetMessage | null>(null);
  const { message, since } = props;
  useEffect(() => {
    if (message.sequence > since) setSpoken(message);
  }, [message, since]);
  return (
    <dialog
      ref={dialog}
      className={`${seixo["seixo"]} ${styles["sheet"]}`}
      closedby="none"
      aria-labelledby={props.labelledBy}
      data-kind={props.kind}
    >
      <p className={styles["srOnly"]} aria-live="polite">
        {spoken === null ? null : <span key={spoken.sequence}>{spoken.text}</span>}
      </p>
      {props.children}
    </dialog>
  );
}
