import { useSyncExternalStore } from "react";

/**
 * The one owner of the 860 CSS px threshold (DESIGN.md, "Below 860px"). The style sheets follow the
 * frame's `data-sidebar` attribute, never a query of their own.
 */
const narrowQuery = "(width < 860px)";

/** The page's answer, asked each time; `undefined` on a page with no media queries. */
const answer = () => window.matchMedia?.(narrowQuery);

/**
 * Whether the window is narrow now, for code that runs outside a render: a `resize` event can come
 * before the render that follows the new width.
 */
export const isNarrowNow = () => answer()?.matches ?? false;

function follow(changed: () => void) {
  const list = answer();
  list?.addEventListener("change", changed);
  return () => list?.removeEventListener("change", changed);
}

/**
 * Whether the window is narrower than 860 CSS px, following every resize and zoom. A page with no
 * media-query support reads as wide.
 */
export function useNarrowWindow(): boolean {
  return useSyncExternalStore(follow, isNarrowNow);
}
