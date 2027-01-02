import { useLayoutEffect, useRef } from "react";
import type { Replies } from "./reply-view.js";

/** Whether the person asked for reduced motion; no smooth scrolling then (G26). */
function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** This close to its end, in CSS pixels, the stream is at its end. */
const endSlack = 16;

const isAtEnd = (stream: HTMLElement) =>
  stream.scrollHeight - stream.scrollTop - stream.clientHeight <= endSlack;

/**
 * How the stream moves: whether it follows its end, whether it still glides down to a new message,
 * where it was at its last scroll, and how high it was.
 */
type Follow = Readonly<{ following: boolean; gliding: boolean; top: number; height: number }>;

/**
 * What a scroll leaves. Only a way up, away from the end, stops the following: on the way down to
 * a new message the stream is not at its end yet, and still follows. With another height it was
 * the browser that scrolled, not the person.
 */
function afterScroll(before: Follow, stream: HTMLElement): Follow {
  const { scrollTop, clientHeight } = stream;
  const atEnd = isAtEnd(stream);
  const wentUp = scrollTop < before.top && clientHeight === before.height;
  const following = atEnd || (before.following && !wentUp);
  const gliding = before.gliding && following && !atEnd;
  return { following, gliding, top: scrollTop, height: clientHeight };
}

/** Moves a stream that follows to its end. */
function keepEnd(stream: HTMLElement | null, { following, gliding }: Follow) {
  if (!following) return;
  stream?.scrollTo?.({ top: stream.scrollHeight, behavior: gliding ? "smooth" : "auto" });
}

/**
 * Keeps the stream at its end: it opens there, it moves to a new message after a save, smoothly
 * unless reduced motion is on, and it follows what Claude writes and its own size. It stops following when the
 * person scrolls up, and follows again once the person is back at the end.
 */
export function useStreamEnd(count: number, loaded: boolean, replies: Replies) {
  const stream = useRef<HTMLDivElement>(null);
  const shown = useRef<number | undefined>(undefined);
  const follow = useRef<Follow>({ following: true, gliding: false, top: 0, height: 0 });
  const onScroll = () => {
    if (stream.current !== null) follow.current = afterScroll(follow.current, stream.current);
  };
  // Before paint, so the frame that shows a new row or text already shows it in view. New text of a
  // reply moves the end too, so `replies` is an input.
  useLayoutEffect(() => {
    if (!loaded) return;
    if (shown.current !== undefined && count > shown.current)
      follow.current = { ...follow.current, following: true, gliding: !reducedMotion() };
    shown.current = count;
    keepEnd(stream.current, follow.current);
  }, [count, loaded, replies]);
  // The message field takes its height from the stream as it grows; also before paint.
  useLayoutEffect(() => {
    const shownStream = stream.current;
    if (shownStream === null) return;
    const sizes = new ResizeObserver(() => {
      const following = follow.current.following || isAtEnd(shownStream);
      follow.current = { ...follow.current, following, height: shownStream.clientHeight };
      keepEnd(shownStream, follow.current);
    });
    sizes.observe(shownStream);
    return () => sizes.disconnect();
  }, []);
  return { stream, onScroll };
}
