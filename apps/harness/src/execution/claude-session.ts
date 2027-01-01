import { Clock, Effect, Queue } from "effect";
import {
  type ClaudeSessionReader,
  createClaudeSessionReader,
  createLineSplitter,
  type ReplyFailureCode,
  type ReplyOutcome,
  type SessionStep,
} from "./claude-session-reader.js";
import type { ReplyText } from "./reply-text.js";

/** What the running program does: it writes output, and at last its output closes. */
export type ClaudeProcessEvent =
  | Readonly<{ kind: "output"; chunk: Uint8Array }>
  | Readonly<{ kind: "closed" }>;

type SessionEvent =
  | ClaudeProcessEvent
  | Readonly<{ kind: "stop" }>
  | Readonly<{ kind: "timeout"; outcome: ReplyOutcome }>;

/** The longest time without one line from the program. */
const silenceMs = 5 * 60_000;
/** The longest time a reply may take in total. */
const totalMs = 60 * 60_000;
/** How long the program may take to answer a stop. */
const stopAnswerMs = 2_000;

/** One unfinished line may hold a whole reply in escaped form, and no more than that. */
const maximumLineLength = 32 * 1024 * 1024;

const failed = (code: ReplyFailureCode): ReplyOutcome => ({ state: "failed", code });
const stopped: ReplyOutcome = { state: "stopped" };

const messageLine = (input: string) =>
  JSON.stringify({
    type: "user",
    message: { role: "user", content: [{ type: "text", text: input }] },
  });

const interruptLine = JSON.stringify({
  type: "control_request",
  request_id: "stop",
  request: { subtype: "interrupt" },
});

/** The failures that stand even when a stop was asked: they say who answered, or how much. */
const beforeStop: ReadonlySet<ReplyFailureCode> = new Set([
  "cli-too-old",
  "session-mismatch",
  "model-mismatch",
  "reply-too-large",
]);

function outcomeAfterStop(outcome: ReplyOutcome): ReplyOutcome {
  return outcome.state === "failed" && !beforeStop.has(outcome.code) ? stopped : outcome;
}

export type ClaudeSessionInput = Readonly<{
  /** Receives every event of the program from now on. */
  listen(listener: (event: ClaudeProcessEvent) => void): void;
  /** Writes one line to the program; a program that is gone shows as a closed output. */
  send(line: string): Effect.Effect<void>;
  /** Ends the program at once. */
  terminate: Effect.Effect<void>;
  /** The one text the program is asked to answer. */
  input: string;
  text: ReplyText;
  /** Runs after text was added. */
  changed(): void;
  /** Completes when the reply must stop. */
  stop: Effect.Effect<void>;
}>;

export type ClaudeSessionEnd = Readonly<{
  outcome: ReplyOutcome;
  facts: ReturnType<ClaudeSessionReader["facts"]>;
}>;

/** One step of the reply: its text is kept, and too much text is an end of its own. */
function keepText(input: ClaudeSessionInput, step: SessionStep): ReplyOutcome | undefined {
  if (step.kind === "over") return step.end;
  if (step.kind !== "text") return undefined;
  const added = input.text.append(step.text);
  input.changed();
  return added === "too-large" ? failed("reply-too-large") : undefined;
}

/** Reads the lines of one piece of output until one of them ends the reply. */
function createOutputReader(input: ClaudeSessionInput, reader: ClaudeSessionReader) {
  const splitter = createLineSplitter();
  return (chunk: Uint8Array) => {
    const lines = splitter.add(chunk);
    for (const line of lines) {
      const outcome = keepText(input, reader.read(line));
      if (outcome !== undefined) return { alive: true, outcome };
    }
    const endless = splitter.rest().length > maximumLineLength;
    return { alive: lines.length > 0, outcome: endless ? failed("session-lost") : undefined };
  };
}

/**
 * Asks the program for one reply and follows it to its end: the first of a report of the program,
 * too much text, an unanswered stop, too long a silence, too long a reply, or a closed output.
 */
export const followClaudeSession = Effect.fn("followClaudeSession")(function* (
  input: ClaudeSessionInput,
): Effect.fn.Return<ClaudeSessionEnd> {
  const reader = createClaudeSessionReader();
  const readOutput = createOutputReader(input, reader);
  const events = yield* Queue.unbounded<SessionEvent>();
  const ended = (outcome: ReplyOutcome): ClaudeSessionEnd => ({ outcome, facts: reader.facts() });
  input.listen((event) => void Queue.offerUnsafe(events, event));

  let stopAsked = false;
  const watchStop = input.stop.pipe(
    Effect.andThen(
      Effect.sync(() => {
        stopAsked = true;
        Queue.offerUnsafe(events, { kind: "stop" });
      }),
    ),
  );

  const follow = Effect.gen(function* () {
    yield* Effect.forkScoped(watchStop, { startImmediately: true });
    if (stopAsked) return ended(stopped);
    yield* input.send(messageLine(input.input));
    const startedAt = yield* Clock.currentTimeMillis;
    let aliveAt = startedAt;
    let stopAt = Number.POSITIVE_INFINITY;

    const nextEvent = Effect.gen(function* () {
      const limits = [
        { at: stopAt, outcome: stopped },
        { at: aliveAt + silenceMs, outcome: failed("no-answer") },
        { at: startedAt + totalMs, outcome: failed("too-long") },
      ];
      const first = limits.reduce((soonest, limit) => (limit.at < soonest.at ? limit : soonest));
      const now = yield* Clock.currentTimeMillis;
      return yield* Queue.take(events).pipe(
        Effect.timeoutOrElse({
          duration: Math.max(0, first.at - now),
          orElse: () => Effect.succeed<SessionEvent>({ kind: "timeout", outcome: first.outcome }),
        }),
      );
    });

    while (true) {
      const event = yield* nextEvent;
      let outcome: ReplyOutcome | undefined;
      if (event.kind === "stop") {
        stopAt = (yield* Clock.currentTimeMillis) + stopAnswerMs;
        yield* input.send(interruptLine);
      } else if (event.kind === "output") {
        const read = readOutput(event.chunk);
        if (read.alive) aliveAt = yield* Clock.currentTimeMillis;
        outcome = read.outcome;
      } else if (event.kind === "timeout") {
        // It had its time: it does not get more of it to end by itself.
        yield* input.terminate;
        outcome = event.outcome;
      } else {
        outcome = failed("session-lost");
      }
      if (outcome !== undefined) return ended(stopAsked ? outcomeAfterStop(outcome) : outcome);
    }
  });
  return yield* Effect.scoped(follow);
});
