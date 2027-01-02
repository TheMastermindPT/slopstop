# Renderer Conversation

## Responsibility

The Project conversation region: load and show a Project's saved messages with Claude's replies, send a new message, and say honestly what happened to each save and each reply. Per-Project memory survives Project switches inside the window.

## Architectural Dependencies

- React with `useSyncExternalStore` over an external memory store; no Effect runtime.
- `@slopstop/protocol`: conversation request and result types and `projectConversationDiagnostics`.
- `../theme/seixo.module.css` and `../icons/runa-icon.tsx`.

## Consumers

The workspace view mounts `conversation-region.tsx`; `../shell/use-zone-keys.ts` finds the composer by `aria-label="Message"` and `data-conversation-field`.

## Module Structure

- Memory store: `conversation-memory.ts` (`createConversationMemory`, provider, `useConversationMemoryStore`).
- Reply store: `reply-store.ts` (`createReplyStore`, provider, `useReplyStore`), over `reply-reading.ts`, which pages and joins what the harness answers.
- Pure rules: `save-outcome.ts` (`SaveOutcome`, `StatusLine`, `sendBlock`, `resendBlock`, `pressBlock`), `settle-save.ts`, `saved-at.ts`, `reply-view.ts` (the replies and what each answer does to them, `replyBlock`), `reply-lines.ts` (the look, words, code and button of every line of a reply, and what a screen reader hears).
- Hooks: `use-project-conversation.ts`, `use-conversation-load.ts`, `use-conversation-save.ts`, `use-replies.ts`, `use-stream-end.ts`.
- Views: `conversation-region.tsx`, `conversation-parts.tsx`, `reply-parts.tsx`, `status-row.tsx`, `load-notice.tsx`, with their CSS Modules. The compact eclipse and the small signs are in `../eclipse.tsx`.
- Test support: `conversation-test-harness.tsx` (`renderWindow`, `openProject`, `gate`, answer builders), `reply-fake.ts` (stored replies, and one that runs until the test ends it).

## Save Outcome (Four Kinds)

```ts
type SaveOutcome =
  | { kind: "none" } | { kind: "pending" } | { kind: "dropped" }
  | { kind: "answered"; answer: SaveAnswer };   // SaveAnswer includes { status: "rejected-call" }
```

## May A Press Send (One Rule Each)

`sendBlock` says why a message may not be sent, and `resendBlock` why Try again may not send; `undefined` means it may. Both begin with `pressBlock`, which ends with `replyBlock`: a reply that runs, is not stored or could not be read holds the next message back. The Send button's state and the save hook both ask `sendBlock`, and no other file decides it again. Whether Try again shows is the view's own rule.

## Replies (Apart From The Messages)

- The store belongs to the workspace, holds the replies of the one Project in view by its activation, and is emptied on a new harness connection. It is not in the conversation memory and not in `SaveOutcome`.
- A saved answer asks for its reply (`askFor`), and a replayed one only when no reply stands under the message. A start that was not confirmed is asked again as the same attempt.
- The window asks for text from the position it has; `withAnswer` leaves no letter twice and no hole. An ended reply settles from the answer that carries its end, never by reading the conversation again.
- A reply that is being asked for already stands under its message as running (`shownUnder`), with the attempt's own key, so Stop is one button from the press to the end.
- `tailLine` is what stands after the last message: replies that could not be read, a start that gave no reply, or no reply yet.
- The compact eclipse is for the last reply when it failed and for the broken lines; everything else is a small line. Both failures announce themselves as alerts; `spokenLine` fills the one polite paragraph for the rest, and never with the text of a reply.
- The stream follows new text and its own size while the person is at its end, and stops when they scroll up (`useStreamEnd`). A scroll that comes with another height is the browser's, not theirs. A button of a line that leaves with the focus gives it to the message field.
- The text of a reply is shown as text, in one paragraph.

## The Message Field (As High As Its Text)

CSS alone gives the field its height (`field-sizing: content`): one line at rest, and at most `max(90px, 40vh - 80px)`, then it scrolls inside. Nothing measures it in script, so a draft that comes back has its height at once. The row under it (`.under`) is always there and holds the status, then why Send waits. A short status and the reason share it, and a long status (`data-fills`) keeps a line for the reason, so the field does not move when the reason comes or goes; it moves only when a long status does. Below 480 CSS px the two can still wrap. Send is beside the text, and under it only below 300 CSS px.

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
