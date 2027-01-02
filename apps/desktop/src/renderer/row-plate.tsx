import type { ProjectId } from "@slopstop/protocol";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

/** What a row can say beside the list: what to do about it, or why its Remove waits. */
export type RowText = "solution" | "reason";
/** A row's button: its Open, which stands for the whole row, or its Remove. */
type Part = "open" | "remove";
type Place = Readonly<{ projectId: ProjectId; part: Part }>;
/** The texts that each listed row has now. */
type Texts = ReadonlyMap<ProjectId, Readonly<Record<RowText, boolean>>>;

/** How long a text stays once the pointer left its place, so that the pointer can reach it. */
const stays = 300;
/** How long the pointer is on a row before its text lies over the rows of a stacked window. */
const opensAfter = 350;

/** The text that a place asks for: on a Remove that waits its reason, else the row's solution. */
function textAt(place: Place | null, texts: Texts): RowText | undefined {
  const row = place === null ? undefined : texts.get(place.projectId);
  if (row === undefined) return undefined;
  if (place?.part === "remove" && row.reason) return "reason";
  return row.solution ? "solution" : undefined;
}

const inOneRow = (one: Place | null, other: Place | null) =>
  one !== null && one.projectId === other?.projectId;

/** Whose text shows: the pointer's row if it has one, but a focused Remove keeps its reason there. */
function placeThatShows(pointed: Place | null, focused: Place | null, texts: Texts): Place | null {
  if (textAt(pointed, texts) === undefined) return focused;
  const reasonStays = inOneRow(pointed, focused) && textAt(focused, texts) === "reason";
  return reasonStays ? focused : pointed;
}

/** Runs one thing after its time. What already waits keeps its time until it is stopped. */
function useTimer() {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stop = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    stop,
    start(time: number, run: () => void) {
      timer.current ??= setTimeout(() => {
        timer.current = undefined;
        run();
      }, time);
    },
  };
}

/** Where in a row the pointer is, from what it is on; on the row's text it is in no part. */
function partUnder(target: EventTarget): Part | "text" {
  if (!(target instanceof Element)) return "open";
  if (target.closest("[popover]") !== null) return "text";
  return target.closest("[data-remove]") === null ? "open" : "remove";
}

/**
 * The one owner of which row's text shows: at most one in the list. The row under the pointer wins
 * when it has a text, else the row with the focus.
 */
export function useRowPlate({
  texts,
  covered,
  switchedOff,
  stacked,
}: Readonly<{
  texts: Texts;
  /** A Sheet is open over the page. */
  covered: boolean;
  /** Every Open button is natively disabled. */
  switchedOff: boolean;
  /** Whether the text lies over the rows now, for want of room beside the list. */
  stacked(): boolean;
}>) {
  /** Where the pointer is; on a row's text it is in no row. */
  const pointer = useRef<Place | null>(null);
  /** The place whose text the pointer asks for: it follows `pointer`, at once or after a time. */
  const [pointed, setPointed] = useState<Place | null>(null);
  const [focused, setFocused] = useState<Place | null>(null);
  /** Esc closed the pointer's text until it changes row, and the focus's until the focus moves. */
  const [pointerClosed, setPointerClosed] = useState(false);
  const [focusClosed, setFocusClosed] = useState(false);
  const timer = useTimer();
  // A button that is switched off loses the focus with no event that tells of it.
  if (switchedOff && focused?.part === "open") setFocused(null);

  const byPointer = pointerClosed ? null : pointed;
  const place = placeThatShows(byPointer, focusClosed ? null : focused, texts);
  const text = covered ? undefined : textAt(place, texts);

  const showing = text !== undefined;
  useEffect(() => {
    if (!showing) return;
    // Heard, never stopped: what Esc does elsewhere it still does.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setPointerClosed(true);
      setFocusClosed(true);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [showing]);

  const follow = () => setPointed(pointer.current);

  /** Over the rows: a row's text waits from the moment that the pointer came onto the row. */
  function moveOverRows(next: Place | null, sameRow: boolean) {
    if (sameRow && !inOneRow(pointed, next)) return;
    timer.stop();
    if (sameRow || next === null) return follow();
    setPointed(null);
    timer.start(opensAfter, follow);
  }

  /** Beside the list: a text that shows stays for a while, unless another one takes over. */
  function moveBeside(next: Place | null) {
    const before = textAt(byPointer, texts);
    const after = textAt(next, texts);
    const backInRow = inOneRow(byPointer, next) && before === "reason" && after === "solution";
    if (before !== undefined && (after === undefined || backInRow))
      return timer.start(stays, follow);
    timer.stop();
    follow();
  }

  function movePointer(next: Place | null) {
    const before = pointer.current;
    const sameRow = inOneRow(before, next);
    pointer.current = next;
    // From no row to no row: a text that closed under the pointer, which went nowhere.
    if (!sameRow && before !== next) setPointerClosed(false);
    if (stacked()) moveOverRows(next, sameRow);
    else moveBeside(next);
  }

  return {
    /** What a row shows now. */
    shownOf: (projectId: ProjectId) => (place?.projectId === projectId ? text : undefined),
    /** The pointer came onto something in a row. */
    pointerOver(projectId: ProjectId, target: EventTarget) {
      const part = partUnder(target);
      if (part !== "text") return movePointer({ projectId, part });
      // The text that shows stays, whoever asked for it.
      pointer.current = null;
      timer.stop();
    },
    pointerLeft: () => movePointer(null),
    moveFocus(next: Place | null) {
      setFocusClosed(false);
      setFocused(next);
    },
  };
}

export type RowPlates = ReturnType<typeof useRowPlate>;

/**
 * A row's text in the page's top layer, so the list neither cuts it nor moves for it. The style
 * places it at its row. It stays in the row's element, which hears the pointer on it.
 */
export function RowPlate(
  props: Readonly<{
    shown: boolean;
    className: string | undefined;
    id?: string;
    children: ReactNode;
  }>,
) {
  const plate = useRef<HTMLParagraphElement>(null);
  const { shown } = props;
  useLayoutEffect(() => {
    const element = plate.current;
    if (!shown || element === null) return;
    element.showPopover();
    // A text that shows keeps the side it opened on while its list scrolls, and the window's edge
    // would cut it. Shown again, it gets its place anew; the page tells of a scroll once per frame.
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node && event.target.contains(element))) return;
      element.hidePopover();
      element.showPopover();
    };
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      element.hidePopover();
    };
  }, [shown]);
  return (
    <p
      ref={plate}
      className={props.className}
      id={props.id}
      popover="manual"
      hidden={!shown}
      // A press on a text does nothing: it would take the focus from the row, and its text with it.
      onMouseDown={(event) => event.preventDefault()}
    >
      {props.children}
    </p>
  );
}
