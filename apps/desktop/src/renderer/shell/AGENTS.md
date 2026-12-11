# Renderer Shell

## Responsibility

The renderer's window chrome: skip button, rune title bar (the banner), frame grid, activity rail, Attention sidebar, harness status line and strip, the single owner of the focus headings, and F6 zone cycling. Components hold almost no state; data and callbacks arrive as props.

## Architectural Dependencies

- React function components with `Readonly<>` props; only `useEffect`, `useLayoutEffect`, `useRef`, `useState`. No Effect runtime.
- One CSS Module per component, unlayered so it wins over the legacy shell's layered rules; shares `../theme/seixo.module.css` and theme tokens.
- Electron drag regions through CSS only (`app-region`, `env(titlebar-area-*)`), which work because main sets `titleBarStyle: "hidden"` plus `titleBarOverlay`.
- From protocol, only the `HarnessStatus` type. No shell file calls `window.slopstop`.

## Consumers

- `../projects-workspace.tsx` mounts SkipLink, TitleBar, then ShellFrame around Rail, strip and sidebar, and calls `useZoneKeys()`.
- `../app.tsx` builds the strip (`HarnessStatusLine`, `useStripShown`, `HarnessStrip`) and passes `onRetry`.
- `workHeading` is imported by `add-repository/flow-screens.tsx`, `conversation/conversation-region.tsx` and `workspace-view.tsx`; `sheetHeading` by `add-repository/sheet-parts.tsx`.
- Listed in the shell and port-foundation mutation configs.

## Module Structure

- Layout: `shell-frame.tsx` owns `<main>` and the grid (rail 72px, sidebar 272px; 56/248px below 1280px; stacked below 480px).
- Title bar and skip: `title-bar.tsx` (the page's only `<h1>`), `skip-link.tsx` (first Tab stop, a `<button>` because navigation is denied).
- Navigation: `rail.tsx` (`aria-pressed` on the current destination), `attention-sidebar.tsx`.
- Harness strip: `harness-strip.tsx` (one polite `role="status"` line; shows after 1 s while starting, at once otherwise; Retry while retrying or crashed).
- Focus and keyboard: `focus-headings.ts`, `use-zone-keys.ts`.

## Focus Headings (One Owner)

```ts
<h2 {...attentionHeading} tabIndex={-1}>Attention</h2>   // id + data-focus-heading travel together
```

`focus-headings.ts` defines the ids (`projects-heading`, `attention-heading`, `ws-heading`, and `sheet-heading` for the heading of an open Sheet, which names its dialog) and the `data-focus-heading` attribute; every heading spreads one prop object. The only other spelling is the ring rule in `shell-frame.module.css`, because CSS cannot import a name.

## F6 Zones (Found By DOM Selectors)

Order: banner button, pressed rail button, sidebar heading, `#ws-heading`, `textarea[aria-label="Message"]`. A zone exists only if its target exists; F6 wraps, Shift+F6 goes back, and F6 changes focus only. Zones are found by `nav[aria-label="Activity"]`, `aside[aria-label=...]` and `[data-conversation-field]`, so renaming those labels breaks F6. While a `dialog[open]` is in the page F6 moves nothing and leaves the key alone: a modal Sheet keeps focus and every zone is behind it.

## Drag Regions (Bar Drags, Controls Do Not)

The whole `.bar` drags; only the Project name button is `no-drag`. The skip button is `no-drag` only while focused, and a `:global(body:has(#skip-to-attention:focus) ...)` rule frees the brand while it has focus. The bar stays inside `env(titlebar-area-x/width)`; sizes are `calc(env(titlebar-area-height, 44px) * n / 44)` so the brand keeps proportions at every zoom.

## Critical Invariants and Boundaries

- NO retyped heading id or focus attribute: import them from `focus-headings.ts` (shared-vocab-union).
- NO preload calls in the shell; callbacks come from `app.tsx` or the workspace.
- When the strip unmounts while Retry has focus, focus moves to `#ws-heading`.
- Forced colours replace fills with borders; reduced motion turns transitions off; below 1280px the rail hides labels but keeps `aria-label`.
- The zoom floor lives in main (`src/main/zoom-floor.ts`), not here.
