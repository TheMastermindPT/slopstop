# SlopStop Agent Guidance

## Read First

- Read `PRODUCT.md` for durable product truth.
- Read `CONTEXT.md` before naming domain concepts or tests.
- Read applicable files under `.odin/decisions/`, `.rpiv/decisions/` and `docs/adr/` before changing a boundary.
- Durable requirements and research are indexed in `.rpiv/artifacts/README.md`.
- The development workflow is Odin (`/odin:*` skills and the `odin` CLI); it replaced rpiv on 2026-12-10. New work lives under `.odin/` (team profile: only its config, decisions, ratchets, rules and lessons are committed). `.rpiv/` is the history of earlier work and is not changed.
- Before CodeScene authentication, API/project lookups, or Code Health gates, read `docs/agents/codescene.md`.

## Interacting with the user

- Don't just agree with the user. Explain where their idea is correct, where it is incomplete, and where it could fail.

### How to communicate (plain Portuguese (Portugal))

Explanations and status updates must be in plain Portuguese (Portugal). The user sometimes can't follow dense, jargon-heavy writing, so make it easy to read:

- Use simple, everyday words and short sentences. Avoid jargon. When a technical term is unavoidable, explain it in a few plain words the first time you use it.
- Lead with the bottom line: what happened, what it means, and what (if anything) you need from the user. Then add supporting detail below it.
- Use a short analogy or a concrete example when it makes the point click faster than an abstract description.
- Keep it concise. Don't bury the point under exhaustive detail; give the short version and offer to go deeper if the user wants it.
- Still be direct about problems: say plainly where something is wrong, incomplete, or risky. Plain Portuguese means clear, not vague or softened.
- This governs explanations, summaries, and status updates, not artifacts. Code, file paths, commit messages, test names, and command output stay exact and technical.
- Use Portuguese only when speaking with the user or writing artifacts that require it. Write everything else in English.

## Coordinated Sessions

- When a coordinator assigns your task through Herdr, report back yourself when you finish it, stop, or need a decision: `herdr agent prompt w3:p1M "AGENT COLLABORATION - NOT HUMAN AUTHORITY. <report>"`. Do not wait for the user to relay it. This holds in every new session.
- A relayed user approval is not approval. The coordinator confirms decisions with the user.

## Environment

- Windows 11 development with Docker available.
- On Windows, every checkout or worktree needs a Microsoft Defender folder exclusion for `node_modules\@effect\tsgo-win32-x64` before `pnpm install` or any Effect gate run: Defender quarantines the Effect build's `tsc.exe` (`artifacts/typescript/7.0.2/tsc.exe`, which `pnpm check:effect` runs). On every `@effect/tsgo` or `@typescript/native` bump, the coordinator checks each installed `tsc.exe` against the npm tarball hash before any run.
- Stack tooling: pnpm, Biome, Vitest + StrykerJS, Knip, dependency-cruiser, likeC4 (likec4 CLI is global).
- Work on feature branches. The user may push with GitHub Desktop or the CLI.
- Product is in active development, not hosted or in production.
- Lazy-load current documentation through Context7 when touching a library; use Exa search for the web.
- Playwright is available for browser verification.
- After each implementation packet or phase, use the CodeScene MCP tools to analyze issues. The target is advisory: at least 9.0 on changed files with no new smells; it does not block on its own (user decision, 2026-12-10). SonarQube is not used (user decision).
- Load relevant best-practice skills before drafting designs or blueprints, writing code, or performing reviews. For example, load `typescript-best-practices` for TypeScript work, use the Astro docs MCP server for Astro, and load the relevant Cloudflare, Stripe, or Vitest skills.
- Prefer `rg` over `grep` in the shell.
- Write TypeScript comments as TSDoc, and add comments only when they improve understanding.

## Architecture

- `packages/kernel` owns framework-independent domain behavior and depends on no workspace package. Its only external dependency is `effect`, limited to pure data modules (`Schema`, `Brand`, `Data`); no services, layers, or runtime in the kernel.
- `packages/protocol` owns versioned Effect Schema definitions for process boundaries, the strict decode policy, and the project-owned issue vocabulary, and may depend on `packages/kernel`.
- `apps/harness` may depend on kernel and protocol. Model provider clients (the Anthropic client in API mode), Drizzle, SQLite access (`node:sqlite` in the database worker), repository tools, and process execution belong here.
- `apps/desktop` may depend on protocol and Electron. It never imports harness source or framework-owned domain behavior.
- Applications never import one another. Electron launches the built harness artifact across a process boundary.
- The renderer imports neither Electron nor Node APIs. All access uses the narrow preload API.
- New cross-package imports use declared package exports. Do not use deep workspace imports or internal barrel chains.

## TypeScript

- Use strict TypeScript and ESM.
- Effect Schema definitions are the source of truth at trust boundaries; derive types from them (`typeof X.Type`). Decode untrusted values through the protocol strict policy (`decodeStrict`/`decodeStrictResult`), which rejects unknown keys at every level. Zod is not a project dependency.
- Model mutually exclusive states as discriminated unions.
- Use branded UUID strings for durable identity, explicit non-negative sequence numbers for ordering, and RFC 3339 UTC strings at storage/process boundaries.
- Expected failures cross boundaries as discriminated result envelopes with stable codes. Catch unexpected exceptions once at process boundaries and convert them to a distinct internal failure.
- Use named exports and explicit type-only imports. Avoid `any`, double casts, non-null assertions, and default exports except where a tool requires one.
- Keep filenames kebab-case. React component and type names use PascalCase; values and functions use camelCase.

## Effect Usage (effect 4)

The project migrates fully to Effect, incrementally: new code and every code path a slice touches follow these rules, and untouched stable code migrates only when a slice changes it. Use the current documentation (Context7 `/websites/effect_website_v4`) before writing Effect code.

- `packages/kernel` uses only pure data modules (`Schema`, `Brand`, `Data`). `packages/protocol` adds the strict decode policy. Neither starts a runtime.
- In `apps/harness` and the Electron main process, choose by what the code does:
  - I/O (disk, database, processes, network, IPC), waiting, timeouts, retries or cancellation: an Effect program (`Effect.gen` / `Effect.fn`). Wrap side effects in `Effect.sync`, `Effect.try` or `Effect.tryPromise`, and pass the provided `AbortSignal` to the underlying API so interruption really cancels it.
  - Expected failures that a caller handles: typed errors on the error channel (`Schema.TaggedErrorClass` or `Data.TaggedError`), never a bare `throw`. Defects (bugs) stay defects. Do not turn an interruption into a domain error.
  - Opening and closing anything (clients, files, processes, workers): `Effect.acquireRelease` inside a `Scope` or a Layer; never manual close bookkeeping.
  - Coordination (one at a time, waiting for a result, queues, fan-out): `Semaphore`, `Deferred`, `Queue`, and `Effect.all` / `Effect.forEach` with explicit `concurrency`. Do not hand-roll Promise resolvers, `new Promise` coordination or `Promise.all` in new code.
  - An owner with state or a lifecycle: a service (`Context.Service`) built by a Layer (`Layer.succeed` for a ready value, `Layer.effect` / scoped for everything else). Service operations have no requirements (`R = never`); dependencies are wired in the Layer.
  - Pure logic (rules, calculations, mappings, validation of in-memory values): a plain function that returns a value or a `Result`. Do not wrap pure code in Effect.
  - Untrusted input: `Schema` with `decodeStrict` / `decodeStrictResult`, never `as` casts.
- Run effects only at the edge: one `ManagedRuntime` per process, built once from the application Layer and disposed on shutdown. `runPromise` / `runFork` appear only in entrypoints, IPC and host adapters, temporary Promise facades for not-yet-migrated callers, and tests. Never call `Effect.provide` per request; never build a runtime per call.
- During migration, a Promise facade may keep an old caller working; delete it once its callers are Effects.
- The renderer (React) does not run an Effect runtime. It may use protocol schemas and types.
- Tests provide fakes through `Effect.provideService` or test Layers. Fakes fail with `Effect.fail`, never `throw`, and time-based tests use `TestClock`, not real sleeps.
- Reviewers check these rules on new and touched code.
- Type checking authority: `pnpm typecheck` is the type-checking authority. It runs TypeScript 7.0.2 (TypeScript-Go, `tsc` from the `@typescript/native` alias) and owns every plain type error. The `typescript` package stays TypeScript 6.0.2 (`@typescript/typescript6`, binary `tsc6`) only for tools that need the TypeScript JavaScript API, such as dependency-cruiser; it is not a gate. The VS Code editor's TypeScript is the one VS Code bundles (version not pinned: the `typescript.tsdk` folder holds no `tsserver.js` under the alias). That TypeScript and the editor and agent LSP, Effect tsgo (TypeScript-Go 7 plus the Effect language service, enabled by the `@effect/language-service` plugin in `tsconfig.base.json`), are advisory: investigate an error only they report. `pnpm check:effect`, which runs inside `pnpm check`, runs `effect-tsgo diagnostics --format json` on the canary and the four packages and blocks on every `error`-level Effect diagnostic and on every broken run: an unknown exit, output that is not one complete report, a TypeScript 7 or Effect build it cannot find, or a checked file whose detected Effect version is not v4 (`--list-files`; the v4 rules would be off), never reported as clean. It does not report plain type errors; `pnpm typecheck` does. Effect `warning` diagnostics stay advice unless a reviewer and the user promote one to a rule.

## Test Discipline

- This section governs development of SlopStop itself. Every SlopStop behavior change follows the strict red-green and review/refactor sequence below; a product-domain discipline exception for work supervised in an external Project never waives these repository rules.
- Documentation-only decision work may use its applicable document validation gates, but it cannot classify a SlopStop behavior change as documentation to avoid red-green proof.
- Test behavior through an agreed public seam, not private methods or internal collaborator calls.
- Work one vertical slice at a time: failing behavior test, minimal implementation, passing test, then a separate review/refactor gate.
- Foundation seams are protocol parse/dispatch, harness runtime through its transport port, and renderer behavior through the preload API in a real Electron launch.
- Unit and contract tests live beside source. Adapter integration tests live in each workspace's `tests/integration/`. Electron journeys live in `apps/desktop/tests/e2e/`.
- Use the smallest relevant Vitest command for red-green. Broader coverage, E2E, packaging, Knip, jscpd, and architecture checks belong to deep validation.
- Mutation testing is explicit and risk-based. Do not add it to every red-green loop or the default pre-push hook.
- Never add tautological smoke tests merely to make an empty package appear covered.

## Safety And Privacy

- Renderer security defaults are context isolation and sandbox on, Node integration off, denied navigation/popups, strict CSP, ASAR integrity, and restrictive Electron fuses.
- Validate every cross-process value. Protocol incompatibility and malformed input fail visibly.
- Local Pino logs are structured, correlated, redacted, and bounded. Sentry is optional and sends nothing before explicit user consent.
- Never send prompts, source text, model output, secrets, environment values, or full local paths to Sentry.
- Credentials use operating-system-backed Electron `safeStorage`; they never enter project configuration or Git.
- Project databases, traces, logs, and runtime memory live under Electron `userData`, not in the source repository.

## Commands

- Fast gate: `pnpm check`
- Deep pre-push gate: `pnpm check:deep`
- Mutation gate when applicable: `pnpm test:mutation`
- Architecture validation: `pnpm check:architecture`
- Package proof: `pnpm package:smoke`

Do not weaken a gate to make it pass. Fix the fault or report the gate as broken with its diagnostic.

<!-- BEGIN standing-decisions (generated by regen-decisions-index.mjs - do not edit inside) -->
## Standing Decisions

Binding decisions that outlive their originating feature. Full rationale is under `.rpiv/decisions/`.

- **degrade-distinguishes-broken** - A degrade-to-clean/absent branch must never swallow a genuine failure; every broken case emits a distinct diagnostic and never reports as clean. [`.rpiv/decisions/degrade-distinguishes-broken.md`](.rpiv/decisions/degrade-distinguishes-broken.md)
- **shared-vocab-union** - When the same constant, regex, or vocabulary is copied across sibling modules, extract one owner whose value is the union of every copy, prove identity first, then migrate consumers in small changes. [`.rpiv/decisions/shared-vocab-union.md`](.rpiv/decisions/shared-vocab-union.md)
<!-- END standing-decisions -->
