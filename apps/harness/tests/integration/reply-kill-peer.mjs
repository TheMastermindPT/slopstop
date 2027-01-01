import "./registration-peer-loader.mjs";

// A harness in the middle of a reply. argv: <fake program script> <scenario file> <storage root>.
// It reports once the program is asked, and then only waits to be killed.
const [script, scenario, storageRoot] = process.argv.slice(2);
const { Effect } = await import("effect");
const { openClaudeProcess } = await import("../../src/execution/claude-cli-process.ts");

await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const claude = yield* openClaudeProcess({
        program: { executable: process.execPath, before: [script, scenario] },
        environment: process.env,
        storageRoot,
        systemPrompt: "p",
      });
      claude.listen(() => undefined);
      yield* claude.send(JSON.stringify({ type: "user", message: { role: "user", content: [] } }));
      yield* Effect.sync(() => process.send({ kind: "asked" }));
      yield* Effect.never;
    }),
  ),
);
