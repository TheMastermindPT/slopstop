# Renderer

## Responsibility

The React UI of the Projects workspace: `App` holds the harness status and retry, `ProjectsWorkspace` owns the Project list and the open, switch and upgrade session, and the add and removal flows plug in through host objects. This guide covers the top level, `add-repository/`, `sheet/`, `remove-from-list/`, `projects/`, `theme/`, `brand/` and `icons/`; `shell/` and `conversation/` have their own guides.

## Architectural Dependencies

- React and `react-dom`; CSS Modules; `@fontsource/*` fonts.
- The preload API `window.slopstop`, typed by `window.d.ts` from `../shared/desktop-api.ts`.
- `@slopstop/protocol` types and pure helpers. `effect` only as the pure `Match` matcher; no Effect runtime.

## Consumers

- `apps/desktop/index.html` loads `main.tsx`; `vite.renderer.config.ts` builds it and main loads the built page.
- `shell/` and `conversation/` use `icons/`, `brand/` and `theme/seixo.module.css`.

## Module Structure

- Entry and app state: `main.tsx`, `app.tsx`, `window.d.ts`.
- Workspace composition: `projects-workspace.tsx` (session union, epoch guard, host adapters), `workspace-view.tsx` (the region and its three centres), `safe-mode-view.tsx` (a Project in view that does not open normally: its heading over the eclipse, with at most one button and a closed Details; it decides nothing, see One State), `eclipse.tsx` (the eclipse itself: sign, state word, title, sentence and reference, and the `compact` one and the small signs of a reply in a conversation), `workspace-hooks.ts`.
- Project list and upgrade: `projects-list.tsx`, `row-plate.tsx` (a row's text beside the list), `project-row-state.ts` (see One State), `project-list-problem.tsx`, `use-project-upgrade.ts` (the update flow; no state of its own), `add-repository-button.tsx`.
- `projects/`: the Projects sidebar (`projects-sidebar.tsx`: head with Refresh, add button, rows or notice, foot; no state, no scroll memory) and the centre with no Project in view (`choose-project.tsx`), each with its unlayered Seixo style sheet. The workspace owns the Refresh rule, the sidebar's scroll position, and whether a narrow window has the sidebar in the page.
- `sheet/`: the Sheet (`sheet.tsx`, `sheet.module.css`): a native modal `<dialog closedby="none">` opened with `showModal()` in the layout phase and closed only by unmounting, with its own polite live paragraph. It knows nothing about the add flow. `use-after-sheet.ts` is the one owner of when the page's announcements are written.
- `add-repository/`: the multi-step registration flow, shown as a Sheet over the centre (hook, outcome mapper, `flow-view.tsx` and `outcome-view.tsx` as the Sheet's content, `sheet-parts.tsx` for its head, progress, queries, foot and the Esc hook, which the removal's Sheet also uses, `registration-fake.ts`). `outcomes.ts` owns the Unknown result and no-answer words (`unknownResult`) for both flows.
- `remove-from-list/`: the removal flow, shown as a Sheet over the centre (`use-remove-from-list.ts` and `removal-view.tsx` as the Sheet's content: the confirmation, then a failure as an outcome).
- Visual primitives and theme: `brand/`, `icons/`, `theme/tokens.css`, `theme/base.css` (the window-wide rules), `theme/seixo.module.css`.
- Test support: `test-api.ts`, `test-setup.ts`.

## One State (`project-row-state.ts`)

The one owner of every word and tone of a Project's state, in its row and in the centre, and of what the window found by itself. Pure functions: no state and no component.

- `conditions` holds, in one entry for both places, the tone, the row's words and solution, and the centre's title and sentence. `rowState` and `centreState` pick the entry with the same functions, so the two cannot disagree when an answer has just come. Later the row follows a newer list, and the centre keeps what the last opening or update answered.
- A calm row needs proof: ready, only its own update missing (`onlyUpdateMissing`, the rule the update itself uses), updating now, or open with no known fault. The tables are `satisfies Record<…>` over the protocol's states, so a new state does not compile without words.
- The first match speaks, one fault and never two joined: a close that failed, a running update, the folder (row only), the data (of two databases the worse one, `faultOrder`), a failed update, then the row's doubts. One exception to the tone: a folder's `amber` is `dim` while nothing else is wrong and the Project is not in view.
- The centre's button comes from the facts, never from the words: `retryable`, and for a close also the activation that the window still has (`switchable`).
- `Findings` holds facts that never replace each other: `held` (the one Project the harness may still hold after a bad close, with its `retryable`), `notOpened`, and `notUpdated` (each failed update, whole). Only a new answer about the update ends `notUpdated`: the next update, an opening that works, or a proof that the harness does not hold the Project. Refresh, Add and Remove end none of them; a new connection forgets all. `seen` is the state that an opening gave: a list read that started later replaces it (`read` numbers the reads). `repairTried` keeps a repair that an opening could not do broken, until a list says something else.
- The workspace feeds it through `learn`, one `Finding` for each answer or failed call, always after its epoch check. `newest` puts `seen` over the listed Project, for the words and for whether Open works.

## The Row And The Eclipse On The Page

- A row that cannot be opened stays focusable (`aria-disabled`): its description is its words and its solution, and a press announces them. A hand-back of focus skips it (`openOf` in `workspace-hooks.ts`). While a Project opens or updates every Open is natively disabled.
- A row's text (on a Remove that waits its reason, anywhere else the solution) shows in a plate in the page's top layer, so no row moves for it: a list that moved sent presses to the next Project. `useRowPlate` in `row-plate.tsx` is the one owner of which text shows, at most one in the list: the pointer's row wins, else the focused one. A text stays 300 ms after the pointer leaves, so that the pointer can reach it. The pointer on a text is in no row: a text can open under a mouse at rest, and it must not take the keyboard's place. Esc closes the pointer's text until the pointer changes row, and the focus's until the focus moves. The style sheet hangs the plate from its row by CSS anchors, and `RowPlate` shows it again when its list scrolls, since the browser chooses its side only as it opens; below 480 CSS px it lies over the rows, after 350 ms for the pointer, and lets presses through. No test page has a top layer or places anything: `hidden` tells what shows, and the place is proved in a window (B11).
- The eclipse is keyed by the workspace's `answer`, which counts the answers that leave a Project in view not open normally: a new failure is a new alert element and is read out, and Refresh is not one. Nothing in it is live while an update runs: the progress paragraph announces that.
- `useFocusOnFailure` moves the focus to the eclipse's button, else its title, after a try that the centre asked for or an update that failed by itself; never after another opening.

## Narrow Window Rules (`useSidebar` in `projects-workspace.tsx`)

Below 860 CSS px the sidebar is over the centre or not in the page.

- Start rule, asked when the window becomes narrow: open while a Sheet shows or no Project is in view (an open that still waits counts as one). A changed harness connection clears the view, so it opens.
- It closes on Esc, on a press on the dimmed centre, when focus moves into the centre (not when stacked below 480 CSS px, where it covers nothing) and as a Project opens. Nothing closes it while a Sheet is open; the strip and an open Sheet do not count as the centre. A repeated keydown of a held Esc closes nothing.
- An overlay never covers focus in the centre. A resize or a zoom sends no focus event, so `useUncoveredFocus` asks on `resize` too: the sidebar closes, or, while the start rule needs it open, its heading takes the focus and the list does not scroll. `resize` can arrive before or after the frame is redrawn for the new width, so a rule that runs on it asks the width again (`isNarrowNow`).
- Focus: a sidebar that leaves with focus inside hands it to the rail's current item; an open hands it to the work area's heading, and again to the new heading if the view replaced it; the strip that leaves for a new connection loses it to the sidebar's heading.
- The Projects scroll position is read in the element's ref cleanup, so every way out is covered. A flow's hand-back (`showProjects`) opens the sidebar and sets no position back.

## Flow Hook (Screen Union, Host Port, Run Token)

```ts
const [screen, setScreen] = useState<FlowScreen>({ kind: "idle" });
const run = useRef(0);
const token = run.current; // `start` and `cancel` add one to `run.current`
const answered = (result) => finish(outcomeFor(result, folder)); // sets the outcome screen and announces it
// `guarded` drops a cancelled run's late answer or rejection. The rejection handler is the second
// argument of the same `then`, never a chained `catch`: a fault thrown by `answered` is not "no answer".
void window.slopstop.registerProject({...}).then(guarded(token, answered), guarded(token, noAnswer));
```

This is the add flow (`use-add-repository.ts`). The removal flow (`use-remove-from-list.ts`) does the same with `landed`, and also takes `ready`: a removal call in flight when the harness stops being ready ends as the no-answer outcome. It knows an answer only by status and code together (Busy, a damaged registry, the owner's three rejections, `not-closed` and `closed-not-removed`); every other answer is the Unknown result, which reads the list again while the harness is ready. When its Sheet closes, focus goes to a control that took it: the host's `focusRemove` and `focusProject` answer `false` for a target that is not in the page or cannot act on a press (an Open that is `aria-disabled` or natively disabled), and the flow falls back to the next row, then to Add.

Remove also works on the open Project (`closing` in the removal's screens):

- `closesFirst` decides the question: a Project that is open, or whose close failed, is asked with "It's open now, so Ragnarok closes it first.". Only that question sends `closeFirst`. When the harness answers `PROJECT_ACTIVE` to a question without it, the same Sheet asks again with it.
- `toldBy` turns an answer into what it proves of the Project (`RemovalTold`), and `closedBy` holds, for every failure code, whether a removal with the consent can have closed it. A new code does not compile without a place there.
- `host.settle` takes that proof. The workspace gives it to the rows (`found`), the session (`sessionAfterRemoval`) and the centre (`viewAfterRemoval`), so the next opening is a switch only from a Project that the harness may still hold. An answer that crosses a new harness connection (`host.connection()`) proves nothing.
- After `closed-not-removed`, "Try again" sends no consent: the Project is closed already.
- The question's last line follows the unsaved message in `conversation/conversation-memory.ts` while the Sheet is open.

The add flow also takes `ready` (the harness is ready). It counts the registration calls of the current run that have not answered; when `ready` turns false with one in flight, the run ends as the no-answer outcome and its token moves on, so a late answer is dropped. A step pressed while the harness is already not ready makes no call and gets no answer at once. Known gap: a ready harness that never answers keeps a running step with no exit (no timeout yet). `cancel` and the outcome's open and show actions commit the idle screen with `flushSync` before the page announces anything: the note and the opening progress belong to the page, after the dialog has left. The host's `open` and `show` answer why they could not act; the flow then speaks that reason and puts focus on Add, so no press ends in silence. Each step screen is `busy` from its press until the answer, so its step is sent once and nothing cancels it; an outcome's "Try again" and "Check Git again" that ask for Git do not wait yet. "Try again" after Busy repeats the latest step (`repeatStep`), whichever it was, and the outcome's buttons wait (`busy`) until it answers. An outcome's Open puts focus on the work area's heading at any width, since the Sheet leaves it nowhere. A step ends with the latest render's host (`hostNow`), never the one it started with. A note that follows a closing Sheet goes through `host.announceAfterSheet(note, handBack)`: the page's hidden paragraph is emptied, `handBack` moves focus (the removal reads the list in it first), and the words are written 200 ms later. Words written with the page's return, or over the same words, are not read. The visible note shows at once: the flow gives it to `host.showNote` inside the same `flushSync`. The workspace owns that one note, and no flow keeps one in its screen. It goes at the press that starts an add or a removal (`clearForFlow`) and never comes back; a blocked press, Refresh, an open and a new connection leave it. The Sheet renders each copied message in a node keyed by its number, so the same words twice are announced twice.

Views never call the preload; focus, announce and refresh come through a `Host` the workspace injects. `use-project-upgrade.ts` uses a generation epoch through `host.isCurrent(generation)` instead.

## Outcome Mapper (Pure, Status Then Code)

`outcomeFor` switches on `status`, falls back to the code lookups (registry-broken codes, then a `byCode` record whose keys are the protocol's code union), then to "Unknown result" in the Broken tone, with `tone`, `word`, `title`, `body`, `actions[]` and `reference` (the code, `UNKNOWN_RESULT` or `NO_ANSWER`). A rejected call enters the mapper as `{ status: "no-answer" }`. The outcome itself says whether the list must be read again (`rereadsList`): one that names a Project already there does, unless the list shows it. A failure after the confirmation was sent may follow a Project that was saved, so the hook keeps that as one fact of the run (`unsettled`, until a new add or a new proposal): every later outcome goes through `unsettledOutcomeFor` and every Cancel leaves the unsettled note, and no later failure or note says that nothing was created or changed. Busy and broken-registry cases stay distinct. Actions dispatch through `Record<OutcomeAction, handler>` so the compiler checks every action.

## Seixo Tokens (One Owner, Checked Against DESIGN.md)

`theme/tokens.css` holds every custom property in one `:root` rule, with values equal to the `DESIGN.md` front matter (`theme/seixo-tokens.test.ts`). No colour literals outside tokens; derived tones use `rgb(from var(--x) r g b / a)`. Region selectors are scoped to a module class. `.seixo` resets its descendants with `all: revert`, with no specificity, so each class wins over it.

## Critical Invariants and Boundaries

- NO Electron or Node imports in renderer source: all I/O goes through `window.slopstop` (no gate enforces this; the package tsconfig includes `node` types).
- NO Effect runtime; pure `Match` is the only `effect` use.
- `theme/base.css` owns the window-wide rules: the page, the selection, the scrollbars and the focus line of anything no screen styles (a container that scrolls). It names NO element of a screen, such as a button or a heading: such a rule would win over the Seixo reset. No sheet uses a layer.
- `projects-workspace.module.css` holds the section every screen sits in, so each of its selectors is one compound of classes, with no combinator and no element.
- Accessibility: `aria-disabled` with an announced reason instead of `disabled`; one polite live region in the page fed by `host.announce` and `host.announceAfterSheet` (only the latest counts, and opening a Sheet drops words that still wait), and the Sheet's own, which copies only the announcements numbered after the Sheet was asked for, and none the page made while the Sheet was still closed (the page behind a modal dialog is not read); step headings take focus; every icon is `aria-hidden`.
- The Sheet renders inside the frame's work area (the focus ring rule lives there) and the centre keeps the Project view behind it. The removal is a Sheet too; only one of the two can be open, since the page behind a modal Sheet cannot be reached. The add flow shows no Sheet while its folder choice is pending (`choosing`); a row's Remove is unavailable then (`aria-disabled`, says why when pressed), so a removal can never start under an add.

<important if="adding a screen or flow">
1. Red test first: `<flow>/<flow>.test.tsx` renders `<App/>` with `exposeApi(readyApi({...}))` or a fake modelled on `registration-fake.ts`; assert roles, heading focus and live-region text.
2. `use-<flow>.ts` with a screen union, a `Host` type, a run token and `host.announce` on every outcome.
3. A pure mapping module in the `outcomes.ts` style.
4. The view: a switch on `kind`. A Sheet flow composes `Sheet` with a head, body and foot (`add-repository/sheet-parts.tsx`); a centre flow reuses `StepHeading`, `StepActions` and `BusyLine`.
5. Wire it in `projects-workspace.tsx` through a `workspace…Host` adapter.
6. A new preload method goes into `unusedWorkspaceApi` (the `satisfies` check fails until it does).
7. Only if happy-dom misbehaves, add the file to `jsdomRendererFiles` with a reason comment. jsdom has no `showModal`; `test-setup.ts` gives it a stand-in that sets the `open` attribute. No unit DOM blocks the page behind a modal dialog: prove that in a real-window step.
</important>

<important if="adding a design token">
Add it to the `DESIGN.md` front matter, then to the `:root` of `theme/tokens.css`; a new token kind needs an `expectedProperties` entry in `seixo-tokens.test.ts`, and a text colour needs a contrast pair. Use it only through `var(--name)`.
</important>
