import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { afterEach, expect, it } from "vitest";
import { ClaudeUnavailable, openClaudeProcess } from "../../src/execution/claude-cli-process.js";
import { messageStart, openingReport } from "./claude-session-lines.js";
import { fakeClaude, isAlive } from "./fake-claude-fixture.js";
import { hold } from "./project-conversation-closure-fixture.js";
import { conversationWorkHolds } from "./project-storage-upgrade-fixture.js";
import { clearFaults, saved, timeout } from "./reply-runtime-cases.js";
import { eventually, inReplyRuntime, projectA } from "./reply-runtime-fixture.js";

afterEach(clearFaults);

it.runIf(process.platform === "win32")(
  "B16: a failed reply ends its program and its child, also while its end waits to be stored",
  { timeout },
  () =>
    inReplyRuntime(async (runtime, root) => {
      // Another model answers, and the program goes on by itself: only the owner can end it.
      const fake = fakeClaude(root, {
        steps: [
          { line: openingReport() },
          { child: true },
          { pause: 500 },
          { line: messageStart("another-model") },
        ],
        answersStop: false,
      });
      runtime.claude.program = (systemPrompt) =>
        openClaudeProcess({
          program: fake.program,
          environment: process.env,
          storageRoot: root,
          systemPrompt,
        }).pipe(Effect.mapError(() => new ClaudeUnavailable({ code: "cli-not-started" })));
      const target = await runtime.open(projectA);
      const message = await runtime.say(target, "Hello");
      const attempt = randomUUID();
      await runtime.start(target, message, attempt);
      const gate = hold();
      conversationWorkHolds.push(gate.wait);
      let pids: number[] = [];
      try {
        await gate.entered;
        pids = [...fake.starts(), fake.childPid()];
        expect(pids).toHaveLength(2);
        const failedAt = performance.now();
        await eventually(() => !pids.some(isAlive));
        expect(performance.now() - failedAt).toBeLessThan(2000);
      } finally {
        gate.open();
        // A failing run must not leave this test's own processes behind.
        for (const pid of pids.filter(isAlive)) process.kill(pid, "SIGKILL");
      }
      expect(await runtime.ending(target, attempt)).toEqual({
        text: "",
        end: { state: "failed", code: "model-mismatch", ...saved },
      });
    }),
);
