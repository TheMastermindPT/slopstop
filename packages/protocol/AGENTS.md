# Protocol

## Responsibility

Versioned Effect Schema contracts for every process boundary (desktop to harness envelopes, harness bootstrap, harness log lines, the writer smoke proof), the strict decode policy and the project-owned schema-issue vocabulary. Pure code: it never runs an Effect.

## Architectural Dependencies

- `effect`: `Schema`, `SchemaTransformation`, `Result` values and `SchemaAST`/`SchemaIssue` types only.
- `@slopstop/kernel`: identity text and ordering schemas, imported in three files only.

## Consumers

- Desktop main (`harness-session.ts`, `harness-supervisor.ts`, `ipc-gate.ts`), preload, `shared/desktop-api.ts` and renderer hooks (schemas and types only).
- Harness: `harness-runtime.ts` (`parseDesktopMessage`, dispatch), `process-bootstrap.ts` (bootstrap decode), and the storage, registration and conversation modules (payload schemas).
- All through the bare `@slopstop/protocol` specifier; subpaths do not resolve.

## Module Structure

- `src/protocol.ts`: the envelope, `protocolVersion`, the `DesktopMessage`/`HarnessMessage` unions, the bootstrap schema, `parse*Message` and one `create*Command`/`create*Event` builder per message.
- `src/schema-codec.ts`: `decodeStrict`, `decodeStrictResult`, `acceptsStrict`, shared scalars (`UtcInstantSchema`, `Sha256HexSchema`, text schemas) and the issue walk that maps Effect issues to project codes.
- `src/*-protocol.ts`: one request/result payload module per feature (canonical project, storage, registration and its flow, list, upgrade, conversation, reply, workspace). A reply's text travels in answers of at most 256 KiB (`maximumReplyAnswerBytes`), each with its attempt and its position; no event pushes it.
- Failure vocabulary: `harness-failure-protocol.ts`, `harness-fatal-log-protocol.ts`, `availability-messages.ts`.
- `src/index.ts`: the only export; internal helpers (`wholeUnion`, `schemaIssueLeaves`, `exactRowSchema`) stay unexported.

## Strict Decode (Unknown Keys Fail At Every Level)

```ts
const result = decodeStrictResult(ProjectConversationReadResultSchema, value);
// onExcessProperty: "error", errors: "all" — nested structs included
```

Builders re-validate what they produce (`createCommand`/`createEvent` call `decodeStrict`), so no side can send a malformed envelope. The one deliberate lax read is `EnvelopeProbeSchema`, which reads only `protocolVersion`.

## Version Gate Before Shape

`parseMessage` checks the version first: a mismatched integer gives `PROTOCOL_VERSION_UNSUPPORTED` (issue `unsupported_value@protocolVersion`) before any shape decode. Everything else gives `PROTOCOL_MESSAGE_INVALID` with `{code, path}` issues. The parse seam returns an `{ok}` result, never throws.

## Result Envelopes (Discriminated Status, Exact Diagnostic Rows)

Results are unions on `status` with diagnostics shaped `{code, message, retryable}`; each code maps to one fixed message row. Effect issue tags map to stable project codes; unrecognized keys are reported once at the owning object, and a `wholeUnion` stays one `invalid_union` issue.

## Critical Invariants and Boundaries

- NO app imports and NO Node or Electron API: the package runs in Node and in the renderer (`protocol-does-not-import-apps`).
- NO deep imports: only `"."` is exported.
- NO wire change without a `protocolVersion` bump; literal versions in fixtures (for example desktop smoke peers) move with it.
- Kernel must not import protocol; desktop reaches kernel values only through protocol re-exports.

<important if="adding or changing a protocol message">
1. Add the payload schemas in `<feature>-protocol.ts` and export them from `index.ts`.
2. Add the union member in `protocol.ts` and its `create*` builder.
3. Add the harness dispatch branch in `apps/harness/src/harness-runtime.ts` and the desktop bridge or preload use.
4. Bump `protocolVersion` if the wire format breaks, and update literal versions in fixtures.
5. Add schema rows to the protocol tests beside the source.
</important>
