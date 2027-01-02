import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { expect, it } from "vitest";
import {
  interruptedResult,
  messageStart,
  normalSession,
  openingReport,
  piece,
  rateLimit,
  resultLine,
} from "../../tests/integration/claude-session-lines.js";
import { type ClaudeProcessEvent, followClaudeSession } from "./claude-session.js";
import { createReplyText } from "./reply-text.js";

const jsonLine = (line: object) => Buffer.from(`${JSON.stringify(line)}\n`, "utf8");

/** A session over a program that only does what the test tells it, under the test clock. */
function underSession<A>(
  body: (bench: {
    say(...lines: readonly object[]): Effect.Effect<void>;
    /** Output as it comes, which may be only a part of a line. */
    write(output: string): Effect.Effect<void>;
    close: Effect.Effect<void>;
    stop: Effect.Effect<void>;
    sent: string[];
    terminated(): number;
    text(): string;
    end: Effect.Effect<unknown>;
    isOver(): boolean;
  }) => Effect.Effect<A>,
) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const sent: string[] = [];
      let terminated = 0;
      let listener: (event: ClaudeProcessEvent) => void = () => undefined;
      const stop = Deferred.makeUnsafe<void>();
      const text = createReplyText();
      const fiber = yield* Effect.forkChild(
        followClaudeSession({
          listen: (listen) => {
            listener = listen;
          },
          send: (line) => Effect.sync(() => void sent.push(line)),
          terminate: Effect.sync(() => {
            terminated += 1;
          }),
          input: "the whole input",
          text,
          changed: () => undefined,
          stop: Deferred.await(stop),
        }),
        { startImmediately: true },
      );
      const settle = TestClock.adjust(0);
      return yield* body({
        say: (...lines) =>
          Effect.sync(() => {
            for (const line of lines) listener({ kind: "output", chunk: jsonLine(line) });
          }).pipe(Effect.andThen(settle)),
        write: (output) =>
          Effect.sync(() => listener({ kind: "output", chunk: Buffer.from(output, "utf8") })).pipe(
            Effect.andThen(settle),
          ),
        close: Effect.sync(() => listener({ kind: "closed" })).pipe(Effect.andThen(settle)),
        stop: Deferred.succeed(stop, undefined).pipe(Effect.andThen(settle)),
        sent,
        terminated: () => terminated,
        text: () => text.value(),
        end: Effect.map(Fiber.join(fiber), ({ outcome }) => outcome),
        isOver: () => fiber.pollUnsafe() !== undefined,
      });
    }).pipe(Effect.provide(TestClock.layer())),
  );
}

const upToHel = [openingReport(), messageStart(), piece("Hel")];
const interrupt = {
  type: "control_request",
  request_id: "stop",
  request: { subtype: "interrupt" },
};

it("B2: the text is there before the end, and the end is complete", () =>
  underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...upToHel);
      expect([bench.text(), bench.isOver()]).toEqual(["Hel", false]);
      yield* bench.say(piece("lo"), resultLine());
      expect([bench.text(), yield* bench.end]).toEqual(["Hello", { state: "complete" }]);
      expect(bench.sent.map((line) => JSON.parse(line))).toEqual([
        {
          type: "user",
          message: { role: "user", content: [{ type: "text", text: "the whole input" }] },
        },
      ]);
    }),
  ));

it("B14: a stop asks the program once, and its answer ends the reply as stopped", () =>
  underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...upToHel);
      yield* bench.stop;
      expect(JSON.parse(bench.sent[1] ?? "")).toEqual(interrupt);
      yield* bench.say(interruptedResult);
      expect([bench.text(), yield* bench.end]).toEqual(["Hel", { state: "stopped" }]);
      expect(bench.sent).toHaveLength(2);
    }),
  ));

it("B14: a program that never answers the stop is given up after 2 seconds", () =>
  underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...upToHel);
      yield* bench.stop;
      yield* TestClock.adjust(1999);
      expect(bench.isOver()).toBe(false);
      yield* bench.say(rateLimit);
      expect(bench.terminated()).toBe(0);
      yield* TestClock.adjust(1);
      expect(yield* bench.end).toEqual({ state: "stopped" });
      expect(bench.terminated()).toBe(1);
    }),
  ));

it("B13: a normal end that arrives after the stop is complete", () =>
  underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...upToHel);
      yield* bench.stop;
      yield* bench.say(resultLine());
      expect(yield* bench.end).toEqual({ state: "complete" });
    }),
  ));

it("B13: another model after the stop is still a failure, and a lost program is a stop", async () => {
  await underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...upToHel);
      yield* bench.stop;
      yield* bench.say(messageStart("claude-sonnet-5-6"));
      expect(yield* bench.end).toEqual({ state: "failed", code: "model-mismatch" });
    }),
  );
  await underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...upToHel);
      yield* bench.stop;
      yield* bench.close;
      expect(yield* bench.end).toEqual({ state: "stopped" });
    }),
  );
});

it.for([
  {
    code: "cli-too-old",
    before: [],
    after: [openingReport({ claude_code_version: "2.1.355" })],
  },
  { code: "session-mismatch", before: [], after: [openingReport({ tools: ["Read"] })] },
  {
    code: "reply-too-large",
    before: upToHel,
    after: [piece("a".repeat(4 * 1024 * 1024))],
  },
])("B13: $code after the stop is still that failure", ({ code, before, after }) =>
  underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...before);
      yield* bench.stop;
      yield* bench.say(...after);
      expect(yield* bench.end).toEqual({ state: "failed", code });
    }),
  ),
);

it("B13: every line is a sign of life; 5 minutes without one end the reply", () =>
  underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...upToHel);
      yield* TestClock.adjust("299 seconds");
      yield* bench.say(rateLimit);
      yield* TestClock.adjust("61 seconds");
      yield* bench.say(piece("lo"));
      yield* TestClock.adjust("299 seconds");
      expect(bench.isOver()).toBe(false);
      yield* TestClock.adjust("1 second");
      expect([bench.text(), yield* bench.end]).toEqual([
        "Hello",
        { state: "failed", code: "no-answer" },
      ]);
    }),
  ));

it("B13: a part of a line is no sign of life", () =>
  underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...upToHel);
      yield* TestClock.adjust("299 seconds");
      yield* bench.write('{"type":');
      expect(bench.isOver()).toBe(false);
      yield* TestClock.adjust("1 second");
      expect(bench.isOver()).toBe(true);
      expect(yield* bench.end).toEqual({ state: "failed", code: "no-answer" });
    }),
  ));

it("B13: a line that never ends is given up after 32 MiB", () =>
  underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...upToHel);
      yield* bench.write("x".repeat(33_554_432));
      expect(bench.isOver()).toBe(false);
      yield* bench.write("x");
      expect(bench.isOver()).toBe(true);
      expect(yield* bench.end).toEqual({ state: "failed", code: "session-lost" });
    }),
  ));

it("B13: 60 minutes in total end the reply, however alive it is", () =>
  underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...upToHel);
      for (let minute = 1; minute < 60; minute += 1) {
        yield* TestClock.adjust("1 minute");
        yield* bench.say(piece("."));
      }
      expect(bench.isOver()).toBe(false);
      yield* TestClock.adjust("1 minute");
      expect(yield* bench.end).toEqual({ state: "failed", code: "too-long" });
    }),
  ));

it("B13: more text than the limit ends the reply, with the first part kept", () =>
  underSession((bench) =>
    Effect.gen(function* () {
      const half = "é".repeat(1024 * 1024);
      yield* bench.say(...upToHel, piece(half), piece(half), resultLine());
      expect(yield* bench.end).toEqual({ state: "failed", code: "reply-too-large" });
      expect(Buffer.byteLength(bench.text(), "utf8")).toBe(4_194_303);
    }),
  ));

it("B13: a program that closes before it reports an end lost the session", () =>
  underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...upToHel);
      yield* bench.close;
      expect([bench.text(), yield* bench.end]).toEqual([
        "Hel",
        { state: "failed", code: "session-lost" },
      ]);
    }),
  ));

it("B13: what follows the end changes nothing", () =>
  underSession((bench) =>
    Effect.gen(function* () {
      yield* bench.say(...normalSession("Hello"), piece(" more"));
      expect([bench.text(), yield* bench.end]).toEqual(["Hello", { state: "complete" }]);
    }),
  ));

it("B14: a stop that comes before the program is asked sends nothing", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sent: string[] = [];
      const { outcome } = yield* followClaudeSession({
        listen: () => undefined,
        send: (line) => Effect.sync(() => void sent.push(line)),
        terminate: Effect.void,
        input: "never sent",
        text: createReplyText(),
        changed: () => undefined,
        stop: Effect.void,
      });
      expect([outcome, sent]).toEqual([{ state: "stopped" }, []]);
    }).pipe(Effect.provide(TestClock.layer())),
  ));
