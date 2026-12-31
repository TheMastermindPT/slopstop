# Renderer Conversation

## Responsibility

The Project conversation region: load and show a Project's saved messages, save a new one, and say honestly what happened to each save. Per-Project memory survives Project switches inside the window.

## Architectural Dependencies

- React with `useSyncExternalStore` over an external memory store; no Effect runtime.
- `@slopstop/protocol`: conversation request and result types and `projectConversationDiagnostics`.
- `../theme/seixo.module.css` and `../icons/runa-icon.tsx`.

## Consumers

The workspace view mounts `conversation-region.tsx`; `../shell/use-zone-keys.ts` finds the composer by `aria-label="Message"` and `data-conversation-field`.

## Module Structure

- Memory store: `conversation-memory.ts` (`createConversationMemory`, provider, `useConversationMemoryStore`).
- Pure rules: `save-outcome.ts` (`SaveOutcome`, `StatusLine`, `sendBlock`, `resendBlock`), `settle-save.ts`, `saved-at.ts`.
- Hooks: `use-project-conversation.ts`, `use-conversation-load.ts`, `use-conversation-save.ts`.
- Views: `conversation-region.tsx`, `conversation-parts.tsx`, `status-row.tsx`, `load-notice.tsx`, with their CSS Modules.
- Test support: `conversation-test-harness.tsx` (`renderWindow`, `openProject`, `gate`, answer builders).

## Save Outcome (Four Kinds)

```ts
type SaveOutcome =
  | { kind: "none" } | { kind: "pending" } | { kind: "dropped" }
  | { kind: "answered"; answer: SaveAnswer };   // SaveAnswer includes { status: "rejected-call" }
```

## May A Press Send (One Rule Each)

`sendBlock` says why a message may not be sent, and `resendBlock` why Try again may not send; `undefined` means it may. The Save button's state and the save hook both ask `sendBlock`, and no other file decides it again. Whether Try again shows is the view's own rule.

## Settle Save (A Late Answer Never Overwrites Newer State)

`settleSave(memory, request, answer, staleEpoch)` is a pure reducer. It changes nothing unless the memory still holds this `saveId` with the save pending for this activation, or dropped and not yet resent. An answer from an older harness epoch only marks a pending save as dropped. `saved` clears the draft; a replay or a conflict reads the conversation again.

## Status Line (One Slot, Fixed Tones)

Each status is `{tone, title, message?, code?, tryAgain}` with tone `plain | failure | unknown | broken | saved`. A stale activation says only an app restart recovers; the harness message stays for diagnostics and logs.

## Critical Invariants and Boundaries

- NO unknown shown as saved: an unconfirmed or rejected save reads "Not confirmed.", never "Saved".
- NO preload call outside the hooks; views take data and callbacks.
- Disabled controls use `aria-disabled` with an announced reason, so they stay focusable.
- Keep the composer's `aria-label` and `data-conversation-field`: F6 zone cycling depends on them.

<important if="writing conversation tests">
Render through `renderWindow(...)` with the fake API, open a Project with `openProject`, and hold answers with `gate<T>()` to test ordering (late answers, epoch changes). Build answers with `readAnswer`/`savedAnswer`; query by role and accessible name.
</important>
