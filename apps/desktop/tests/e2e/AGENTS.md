# Desktop Journeys And Package Smoke

## Responsibility

Electron journeys that drive the real main process, preload and renderer plus a real forked harness through Playwright, and the packaged-app smoke (resource preflight, authorization matrix and the bootstrap, registration, writer-proof, missing-runtime and witnessed-staging scenarios).

## Architectural Dependencies

- Playwright `_electron` and `@axe-core/playwright`.
- `@slopstop/protocol` `decodeStrict` for seeded fixtures; the harness Vitest integration config runs as a subprocess to seed.
- `package-smoke.mjs` imports `src/main/package-smoke-runtime.ts`; its load-order guard uses the TypeScript compiler API.

## Consumers

- `pnpm test:e2e` (`electron-forge package` first, then Playwright) and `pnpm package:launch-smoke` / `package:smoke`; both run inside `check:deep`.
- Vitest runs `package-smoke-load-order.test.mjs`; Playwright ignores it.

## Module Structure

- Launch and log helpers: `electron-launch.ts` (userData shim, `launchBuiltDesktop`, log assertions).
- Fixtures: `temporary-root.ts`, `harness-seed.ts`, `crashed-harness.ts`, `fake-claude.ts` (compiles `fake-claude.cs` to a real `claude.exe` in a made-up profile; pass that profile to `launchBuiltDesktop`).
- Seal: `sealed-environment.ts`, applied by `playwright.config.ts` and `package-smoke.mjs`.
- Renderer probes: `computed-style.ts`, `accessibility.ts` (CSP recorder, `sizeContent`, `setZoom`, axe), `conversation-window.ts`.
- Journeys: `*.test.ts` (shell, frame, title bar, strip, zoom floor, projects, registration, upgrade, conversation, single instance, and more).
- Packaged smoke: `package-smoke.mjs`, `package-smoke-load-order.mjs` and its test.

## Launch The Built App (Not The Packaged One)

```ts
const proof = await temporaryRoot("sh-bar-");
const userData = path.join(proof, "user-data");
const application = await launchBuiltDesktop(proof, userData, ["--force-device-scale-factor=1"]);
try { /* journey */ } finally { await application.close(); }
await expectNoHarnessRequestFailure(userData);
```

Journeys run `.vite/build/main.cjs` with the dev `electron.exe`; only `package-smoke.mjs` launches the packaged `SlopStop.exe`.

## Zoom Rows (Factor Per Row)

`const rows = [...] as const` plus `for (const row of rows) test(...)`; call `sizeContent`, then `setZoom` only when `factor !== 1`, and multiply CSS px by the factor. `page.screenshot` ignores `setZoomFactor`; for page-only zoom shots use `webContents.capturePage()` through `application.evaluate`, handling a missing window without `!`.

The viewport has its new size a moment before the page answers it: after a resize or a zoom that crosses 860 CSS px, wait for the frame's `data-sidebar` mark to come or go before reading the layout.

## Critical Invariants and Boundaries

- NO journey reaches the person's own Claude: every app starts with the sealed `USERPROFILE` and `PATH`, so a sent message gets a reply that fails with `cli-not-found`. `reply.test.ts` proves it first; run it before the other journeys when the launchers, the seal or the search for Claude change.
- Fresh build under test: journeys need a fresh `.vite/build`; `package:launch-smoke` reuses `out/`, so run it only after packaging.
- Geometry and screenshots pass `--force-device-scale-factor=1`; `title-bar.test.ts` hard-codes the native caption strip at that scale.
- Each journey gets a fresh userData through the shim. An app that looks for its default userData ends at once under the seal, because the sealed profile folder does not exist.
- Wait for the first rendered heading before any reload: reloading during the first `loadFile` exits the app.
- Every journey ends with `expectNoHarnessRequestFailure` after its last close.
- Windows only: `launchBuiltDesktop` hard-codes `electron.exe`; `check:deep:posix` leaves e2e and the smoke out.
- Load sensitive: one worker, long per-test timeouts and hard inner deadlines (seed 120 s, crash polls 30 s, smoke launches 30-120 s). Heavy runs need the coordinator's go-ahead.
- The E2E never imports harness code; it reaches fixtures only through the harness's own test runner.

<important if="adding a journey">
1. Create `<kebab>.test.ts`; call `test.setTimeout(...)` in any launching test.
2. Write an `open…Window()` helper: temporary root, optional seed (`seedProjectsNamed`, `seedTwoProjects`), launch, wait for the heading, try/finally close, then the log assertion.
3. Locate by role and accessible name; use the shared probes in `accessibility.ts` and `computed-style.ts`.
4. Name tests with behavior IDs where they exist, with row names in the title.
</important>
