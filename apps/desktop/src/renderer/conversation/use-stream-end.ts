import { useLayoutEffect, useRef } from "react";
import type { Replies } from "./reply-view.js";

/** Whether the person asked for reduced motion; no smooth scrolling then (G26). */
function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** This close to its end, in CSS pixels, the stream is at its end. */
const endSlack = 16;

/**
 * How the stream moves: whether it follows its end, whether it still glides down to a new message,
 * and where it was at its last scroll.
 */
type Follow = Readonly<{ following: boolean; gliding: boolean; top: number }>;

/**
 * What a scroll leaves. Only a way up, away from the end, stops the following: on the way down to
 * a new message the stream is not at its end yet, and still follows.
 */
function afterScroll(before: Follow, stream: HTMLElement): Follow {
  const { scrollTop, scrollHeight, clientHeight } = stream;
  const atEnd = scrollHeight - scrollTop - clientHeight <= endSlack;
  const following = atEnd || (before.following && scrollTop >= before.top);
  return { following, gliding: before.gliding && following && !atEnd, top: scrollTop };
}

/**
 * Keeps the stream at its end: it opens there, it moves to a new message after a save, smoothly
 * unless reduced motion is on, and it follows what Claude writes. It stops following when the
 * person scrolls up, and follows again once the person is back at the end.
 */
export function useStreamEnd(count: number, loaded: boolean, replies: Replies) {
  const stream = useRef<HTMLDivElement>(null);
  const shown = useRef<number | undefined>(undefined);
  const follow = useRef<Follow>({ following: true, gliding: false, top: 0 });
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
    if (!follow.current.following) return;
    const behavior = follow.current.gliding ? "smooth" : "auto";
    stream.current?.scrollTo?.({ top: stream.current.scrollHeight, behavior });
  }, [count, loaded, replies]);
  return { stream, onScroll };
}
