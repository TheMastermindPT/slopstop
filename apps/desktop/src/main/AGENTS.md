# Desktop Main Process

## Responsibility

The Electron main process: one lazy `ManagedRuntime` that owns the logger, the harness supervisor, the harness bridges and the window chrome; the harness `utilityProcess` and its `MessageChannelMain` port; sender-checked, strictly decoded IPC; session security, window chrome, zoom and menu rules; and the package-smoke proofs.

## Architectural Dependencies

- Electron: `app`, `BrowserWindow`, `ipcMain`, `utilityProcess`, `MessageChannelMain`, `session`, `dialog`, `nativeTheme`, `Menu`.
- `effect` 4: `Context`, `Layer`, `ManagedRuntime`, `Scope`, `Deferred`, `Data.TaggedError`.
- `@slopstop/protocol`: `decodeStrict`/`decodeStrictResult` and the schemas.
- `pino` (bounded, redacted log) and `@sentry/electron/main` (consent-gated).

## Consumers

- Build entry `main.ts` (Forge and `vite.main.config.ts`); preload shares channel names through `src/shared/desktop-api.ts`.
- `tests/e2e/package-smoke.mjs` imports `package-smoke-runtime.ts`; desktop integration tests import the logger and smoke authorization.
- Stryker pins line ranges of `main.ts`, and `check:mutation-ranges` checks them.

## Module Structure

- Entry and runtime: `main.ts` (wiring only), `desktop-runtime.ts` (services, Layers, owners in a child scope), `desktop-shutdown.ts`, `window-reopen.ts`.
- Harness supervision and session: `harness-supervisor.ts`, `harness-session.ts`, `harness-bridges.ts`, `harness-request-core.ts`, storage bootstrap and fault meaning.
- IPC: `ipc-gate.ts`, `ipc-sender.ts`, one `<feature>-ipc.ts` registrar per feature, `<feature>-bridge.ts`.
- Security and chrome: `security.ts`, `window-chrome.ts`.
- Menu and zoom: `application-menu.ts`, `zoom-keys.ts`, `zoom-floor.ts`.
- Package-smoke: authorization, verifier, runtime witness and the scenario proofs.
- Logging and crash reporting: `logger.ts`, `bounded-log-destination.ts`, `harness-log-lines.ts`, `crash-reporting.ts`.

## Gated IPC Handler (Sender, Decode, Gate)

```ts
handleGatedIpc(desktopIpcChannels.queryWorkspace, WorkspaceQuerySchema, { gate, sender },
  { closing: workspaceQueryClosing, forward: (q) => bridge.query(q) });
```

Never call `ipcMain.handle` directly. A bad value throws before the gate is read; a closed gate returns the closing envelope. Results and broadcasts are decoded strictly again before `send`.

## Bridge Operation (Faults Are Values)

A bridge is built by `<x>BridgeOver(core, clock)`; each operation declares `requestSchema`, `command`, `event`, `resultSchema`, `echo` and `broken(request, fault)`. The core maps `ProjectRequestFault` values to envelopes and never rejects. `stop()` latches and fails the bridge with `{kind: "stopped"}`. Bridges are still Promise facades over the Effect core.

## Platform Ports (Thunks Into Layers)

`makeDesktopRuntime(ports)` receives every platform value as a thunk; owners use `Effect.acquireRelease` with a latched stop shared by shutdown and Layer release. Pure decisions (`ownsZoomKeys`, `overlayFor`, zoom levels) stay plain functions behind thin Electron adapters that take narrowed ports.

## Critical Invariants and Boundaries

- NO IPC without the sender rule: only the current main frame of a tracked window is admitted; refusals log only the channel.
- NO renderer-supplied paths: folders come from main's own dialog.
- NO new global `Effect.runPromise`: run through the desktop runtime; the existing global calls are legacy.
- Security: permissions always denied, navigation and popups blocked, devTools only when unpackaged, Sentry only with consent and a DSN.
- Editing `main.ts` shifts Stryker anchors: update the range anchors and run `pnpm check:mutation-ranges`.

<important if="writing a main-process unit test">
Put `<module>.test.ts` beside the source. Mock `electron` only through `vi.hoisted` plus `vi.mock`, inject ports or `*-test-peers.ts` fakes (`ScriptedHarnessSession`, `RecordingHarnessSession`), check fake ports with `satisfies <X>Ports`, and use `TestClock` for time. Run only that file.
</important>
