import { type RefObject, useCallback, useEffect, useRef } from "react";

/**
 * How long the words wait once a Sheet has closed and focus is back on the page. The browser tells
 * a screen reader about changes in groups, at most 150 ms apart; words written in the same group as
 * the page's return from behind the Sheet, or as the emptying before them, are not read. The rest
 * is for the change to be drawn and sent.
 */
const settleMs = 200;

/** Writes the page's announcement; `fromFlow` for one the open Sheet may copy. */
type Write = (text: string, fromFlow: boolean) => void;

/**
 * The one owner of when the page's words for a screen reader are written. An announcement is
 * written at once, except in two cases that empty the page's live paragraph first and write the
 * words after a wait: the note that follows a closing Sheet, and words that repeat the last ones
 * with no Sheet open (the same words over themselves are not a change).
 *
 * Only the latest request counts, from the moment it is made: a newer announcement, `drop` or an
 * unmount leaves the waiting words unwritten. `sheetShown` says whether a Sheet is open now.
 */
export function useAfterSheet(write: Write, sheetShown: RefObject<boolean>) {
  const latest = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** The last words written, also after the paragraph was emptied. */
  const lastWords = useRef("");

  const drop = useCallback(() => {
    latest.current += 1;
    clearTimeout(timer.current);
  }, []);
  useEffect(() => drop, [drop]);

  const writeNow = useCallback(
    (text: string, fromFlow: boolean) => {
      lastWords.current = text;
      write(text, fromFlow);
    },
    [write],
  );

  /**
   * Announces `text` once the Sheet has closed: empties the paragraph, runs `handBack` (which moves
   * focus back to the page, and always runs whole), waits, and writes.
   */
  const announceAfterSheet = useCallback(
    async (text: string, handBack: () => void | Promise<void>) => {
      drop();
      const request = latest.current;
      write("", false);
      await handBack();
      if (request !== latest.current) return;
      timer.current = setTimeout(() => {
        if (!sheetShown.current) writeNow(text, false);
      }, settleMs);
    },
    [drop, write, writeNow, sheetShown],
  );

  /** Announces something the page itself did or refused. */
  const announce = useCallback(
    (text: string) => {
      if (!sheetShown.current && text === lastWords.current) {
        void announceAfterSheet(text, () => undefined);
        return;
      }
      drop();
      writeNow(text, false);
    },
    [announceAfterSheet, drop, writeNow, sheetShown],
  );

  /** Announces a flow's own step, for its Sheet to copy: always at once. */
  const announceInFlow = useCallback(
    (text: string) => {
      drop();
      writeNow(text, true);
    },
    [drop, writeNow],
  );

  return { announce, announceInFlow, announceAfterSheet, drop };
}
