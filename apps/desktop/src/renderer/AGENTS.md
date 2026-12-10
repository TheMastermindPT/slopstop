# Renderer

## Responsibility

The React UI of the Projects workspace: `App` holds the harness status and retry, `ProjectsWorkspace` owns the Project list and the open, switch and upgrade session, and the add and removal flows plug in through host objects. This guide covers the top level, `add-repository/`, `remove-from-list/`, `theme/`, `brand/` and `icons/`; `shell/` and `conversation/` have their own guides.

## Architectural Dependencies

- React and `react-dom`; CSS Modules; `@phosphor-icons/react`; `@fontsource/*` fonts.
- The preload API `window.slopstop`, typed by `window.d.ts` from `../shared/desktop-api.ts`.
- `@slopstop/protocol` types and pure helpers. `effect` only as the pure `Match` matcher; no Effect runtime.

## Consumers

- `apps/desktop/index.html` loads `main.tsx`; `vite.renderer.config.ts` builds it and main loads the built page.
- `shell/` and `conversation/` use `icons/`, `brand/` and `theme/seixo.module.css`.

## Module Structure

- Entry and app state: `main.tsx`, `app.tsx`, `window.d.ts`.
- Workspace composition: `projects-workspace.tsx` (session union, epoch guard, host adapters), `workspace-view.tsx`, `workspace-hooks.ts`.
- Project list and upgrade: `projects-list.tsx`, `project-list-problem.tsx`, `use-project-upgrade.ts`, `upgrade-problem.tsx`, `add-repository-button.tsx`.
- `add-repository/`: the multi-step registration flow (hook, outcome mapper, views, `registration-fake.ts`).
- `remove-from-list/`: the removal flow.
- Visual primitives and theme: `brand/`, `icons/`, `theme/tokens.css`, `theme/seixo.module.css`, legacy `global.css` and `legacy-shell.css`.
- Test support: `test-api.ts`, `test-setup.ts`.

## Flow Hook (Screen Union, Host Port, Run Token)

```ts
const [screen, setScreen] = useState<RemovalScreen>({ kind: "idle" });
const run = useRef(0);
const token = ++run.current;
void window.slopstop.registerProject({...}).then((result) => {
  if (token !== run.current) return;            // a cancelled run's late answer is dropped
  setScreen({ kind: "failure", target, failure }); host.announce(`${failure.word}. ${failure.title}`);
});
```

Views never call the preload; focus, announce and refresh come through a `Host` the workspace injects. `use-project-upgrade.ts` uses a generation epoch through `host.isCurrent(generation)` instead.

## Outcome Mapper (Pure, Status Then Code)

`outcomeFor` switches on `status`, falls back to a `byCode` record, then to a generic outcome with `tone`, `word`, `title`, `body`, `actions[]` and `reference`. Busy and broken-registry cases stay distinct. Actions dispatch through `Record<OutcomeAction, handler>` so the compiler checks every action.

## Seixo Tokens (One Owner, Checked Against DESIGN.md)

`theme/tokens.css` holds every custom property in one `:root` rule, with values equal to the `DESIGN.md` front matter (`theme/seixo-tokens.test.ts`). No colour literals outside tokens; derived tones use `rgb(from var(--x) r g b / a)`. Region selectors are scoped to a module class. `.seixo` resets with `all: revert` so legacy values do not leak in.

## Critical Invariants and Boundaries

- NO Electron or Node imports in renderer source: all I/O goes through `window.slopstop` (no gate enforces this; the package tsconfig includes `node` types).
- NO Effect runtime; pure `Match` is the only `effect` use.
- `legacy-shell.css`, `global.css` and `projects-workspace.module.css` are transitional, inside `@layer legacy-shell`, and may only use `--legacy-*` properties that `legacy-shell.css` declares (until PORT-PLAN slice 3).
- Accessibility: `aria-disabled` with an announced reason instead of `disabled`; one polite live region fed by `host.announce`; step headings take focus; every icon is `aria-hidden`.

<important if="adding a screen or flow">
1. Red test first: `<flow>/<flow>.test.tsx` renders `<App/>` with `exposeApi(readyApi({...}))` or a fake modelled on `registration-fake.ts`; assert roles, heading focus and live-region text.
2. `use-<flow>.ts` with a screen union, a `Host` type, a run token and `host.announce` on every outcome.
3. A pure mapping module in the `outcomes.ts` style.
4. The view: a switch on `kind`, reusing `StepFrame`, `StepHeading` and `BusyLine`.
5. Wire it in `projects-workspace.tsx` through a `workspace…Host` adapter.
6. A new preload method goes into `unusedWorkspaceApi` (the `satisfies` check fails until it does).
7. Only if happy-dom misbehaves, add the file to `jsdomRendererFiles` with a reason comment.
</important>

<important if="adding a design token">
Add it to the `DESIGN.md` front matter, then to the `:root` of `theme/tokens.css`; a new token kind needs an `expectedProperties` entry in `seixo-tokens.test.ts`, and a text colour needs a contrast pair. Use it only through `var(--name)`.
</important>
