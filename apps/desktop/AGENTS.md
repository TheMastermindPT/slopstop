# Desktop

## Responsibility

The Electron application root: Forge config that packages four Vite targets (main, preload, the harness bundle, renderer) behind restrictive fuses, the preload bridge that exposes one narrow API, and the code shared by main, preload, renderer and the build. This guide covers configs, `build/`, `scripts/`, `src/preload/`, `src/shared/`, `src/types/` and `tests/integration/`; `src/main/`, `src/renderer/` (with `shell/` and `conversation/`) and `tests/e2e/` have their own guides.

## Architectural Dependencies

- Electron and Electron Forge (VitePlugin, FusesPlugin, AutoUnpackNativesPlugin); Vite, with `@vitejs/plugin-react` for the renderer.
- `@slopstop/protocol`: IPC contract types and `decodeStrict`.
- Vitest projects split by environment; Playwright for journeys.

## Consumers

- Root scripts through `pnpm --filter @slopstop/desktop` (dev, package, package:smoke, test:e2e, postinstall `install-electron`).
- The root Vitest and integration configs include the desktop projects; each `stryker.*.config.json` points at a desktop `vitest.*-mutation.config.ts`.
- `src/shared/desktop-api.ts` is used by main IPC handlers, preload and the renderer (type-only); `content-security-policy.ts` by main and the renderer build.

## Module Structure

- Root configs: `forge.config.ts`, `vite.{main,preload,harness,renderer}.config.ts`, Vitest configs (main/preload/shared/build in forks, renderer in happy-dom with jsdom exceptions, integration, per-slice mutation), `playwright.config.ts`.
- `build/`: Vite build plugins; harness staging runs in `writeBundle`, before Forge's `closeBundle`.
- `scripts/`: dev helpers that call Vite directly (not referenced by package scripts).
- `src/preload/`: the single bridge to `window.slopstop`.
- `src/shared/`: Electron-free code: the IPC channel table and `SlopStopApi`, the CSP owner, protocol-derived fixtures.
- `src/types/`: ambient declarations for untyped Forge plugins.
- `tests/integration/`: main adapters against real disk.

## Preload Bridge (Decode Both Ways)

```ts
const request = decodeStrict(WorkspaceQuerySchema, query);
const result = await ipcRenderer.invoke(desktopIpcChannels.queryWorkspace, request);
return decodeStrict(WorkspaceQueryResultSchema, result);
```

Untyped inputs are decoded before they are sent; push channels return an unsubscribe. Channel names come only from `desktopIpcChannels`.

## One CSP Owner

`src/shared/content-security-policy.ts` delivers the policy twice from one source: as a header from main and as a `<meta>` in the renderer build. Fonts are not inlined because of `font-src 'self'`.

## Critical Invariants and Boundaries

- NO Electron in `src/shared/`, so the renderer build can use it.
- NO import of harness source or kernel: Forge bundles `../harness/src/process-entry.ts` by path into `harness.cjs` and main forks it. Bundling by path is not an import edge, so dependency-cruiser does not see it.
- NO Electron, `@electron/*` or `@electron-forge/*` outside `apps/desktop`.
- NO import of `src/main/main.ts` except the two named test files.
- Fuses stay: RunAsNode, NODE_OPTIONS and inspect arguments off; asar integrity and OnlyLoadAppFromAsar on. Migrations ship as `extraResource`, outside the asar.
- The window runs with context isolation, sandbox and no Node integration; the renderer reaches the system only through `window.slopstop`.

<important if="adding a new IPC channel">
1. Protocol: request and result schemas plus envelope codes, exported from `packages/protocol/src/index.ts`.
2. `src/shared/desktop-api.ts`: the channel in `desktopIpcChannels` and the method in `SlopStopApi`.
3. Main: a bridge operation and `register<X>Ipc` with `handleGatedIpc` (see `src/main/AGENTS.md`).
4. Preload: strict decode of the request, `invoke`, strict decode of the result; subscriptions return an unsubscribe.
5. Renderer: add the method to `unusedWorkspaceApi` in `src/renderer/test-api.ts`.
6. Tests: the IPC test, the bridge test and `preload.test.ts`.
</important>
