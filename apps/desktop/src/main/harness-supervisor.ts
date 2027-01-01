import path from "node:path";
import {
  createHandshakeCommand,
  decodeStrict,
  type HarnessBootstrap,
  HarnessBootstrapSchema,
  type HarnessMessage,
  type HarnessStatus,
  HarnessStatusSchema,
  type RetryHarnessResult,
} from "@slopstop/protocol";
import { Data, Deferred, Duration, Effect, type Fiber } from "effect";
import { MessageChannelMain, type UtilityProcess, utilityProcess } from "electron";
import type { Logger } from "pino";
import { reportHarnessCrash } from "./crash-reporting.js";
import { createHarnessLogLineForwarder } from "./harness-log-lines.js";
import type { Clock } from "./harness-request-core.js";
import {
  HarnessSession,
  type HarnessSessionClient,
  type HarnessSessionEvent,
} from "./harness-session.js";

/** The harness did not exit within the shutdown grace and the kill wait. */
export class HarnessShutdownTimeout extends Data.TaggedError("HarnessShutdownTimeout")<{
  readonly message: string;
}> {
  constructor() {
    super({ message: "Harness shutdown timed out." });
  }
}

const handshakeTimeoutMs = 5_000;
const harnessShutdownGraceMs = 5_000;
/** How long a stop waits after `exit` for the stopped child's stdout to end (#96, D12). */
const harnessStdoutDrainMs = 1_000;
const maxAutomaticAttempts = 3;
const restartBaseDelayMs = 250;
const statusNeutralEvents: ReadonlySet<HarnessMessage["event"]> = new Set([
  "request.failure",
  "project.open.result",
  "project.create.result",
  "project.close.result",
  "project.reply.start.result",
  "project.reply.read.result",
  "project.reply.stop.result",
  "project.reply.save.result",
  "workspace.intent.result",
  "workspace.projection.invalidated",
  "workspace.query.result",
]);

type StatusListener = (status: HarnessStatus) => void;

type ChildObservation = Readonly<{
  quiet(): void;
  drain(): void;
  remove(): void;
  /** Completes when the line forwarder finishes: stdout ended or closed, or there is none. */
  drained: Deferred.Deferred<void>;
  /** Ends the line forwarder now. */
  endForwarding(): void;
}>;

/**
 * Waits for a stopped child's line forwarder to finish, at most the drain bound; at the bound the
 * forwarder ends. A missed drain only loses log lines, so it never fails the stop (#96).
 */
function drainOutput(observation: ChildObservation | undefined): Effect.Effect<void> {
  if (observation === undefined) return Effect.void;
  return Deferred.await(observation.drained).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(harnessStdoutDrainMs),
      orElse: () => Effect.sync(observation.endForwarding),
    }),
  );
}

export class HarnessSupervisor {
  readonly #bootstrap: HarnessBootstrap;
  readonly #clock: Clock;
  readonly #entryPath: string;
  readonly #errorGuards = new Map<UtilityProcess, () => void>();
  readonly #logger: Logger;
  readonly #listeners = new Set<StatusListener>();
  /**
   * How each child's output is watched: `quiet` stops output logging but keeps forwarding upgrade
   * and fatal lines, `drain` keeps forwarding until stdout ends (immediately when there is none),
   * and `remove` stops everything.
   */
  readonly #observations = new Map<UtilityProcess, ChildObservation>();
  #attempt = 0;
  #child: UtilityProcess | undefined;
  #handshakeTimer: Fiber.Fiber<void> | undefined;
  #manualRetryPending = false;
  #restartBlocked = false;
  #restartTimer: Fiber.Fiber<void> | undefined;
  readonly #session = new HarnessSession();
  #status: HarnessStatus = { state: "stopped" };
  #stopPromise: Promise<void> | undefined;
  #stopping = false;

  constructor(entryPath: string, logger: Logger, bootstrap: HarnessBootstrap, clock: Clock) {
    this.#entryPath = entryPath;
    this.#logger = logger;
    this.#bootstrap = decodeStrict(HarnessBootstrapSchema, bootstrap);
    this.#clock = clock;
    this.#session.subscribe((event) => {
      this.#handleSessionEvent(event);
    });
  }

  getStatus(): HarnessStatus {
    return this.#status;
  }

  getSession(): HarnessSessionClient {
    return this.#session;
  }

  retry(): RetryHarnessResult {
    const unavailable = {
      ok: false,
      error: {
        code: "HARNESS_RETRY_UNAVAILABLE",
        message: "Harness retry is available only after automatic recovery stops.",
      },
    } as const;
    if (this.#stopping) return unavailable;
    if (this.#status.state !== "crashed") return unavailable;

    if (this.#child === undefined) {
      this.#restartAfterFailure();
    } else {
      this.#manualRetryPending = true;
    }
    return { ok: true };
  }

  start(): void {
    if (this.#child !== undefined) return;
    if (this.#restartTimer !== undefined) return;
    if (this.#stopping) return;

    this.#stopPromise = undefined;
    this.#spawn();
  }

  stop(): Promise<void> {
    if (this.#stopPromise !== undefined) return this.#stopPromise;
    this.#stopping = true;
    this.#manualRetryPending = false;
    this.#session.detach();
    this.#clearTimers();
    const child = this.#child;
    if (child === undefined) {
      this.#setStatus({ state: "stopped" });
      this.#stopping = false;
      this.#stopPromise = Promise.resolve();
      return this.#stopPromise;
    }
    this.#observations.get(child)?.quiet();
    this.#guardChildErrors(child);
    this.#stopPromise = this.#stopChild(child);
    return this.#stopPromise;
  }

  subscribe(listener: StatusListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #clearTimers(): void {
    this.#handshakeTimer?.interruptUnsafe();
    this.#handshakeTimer = undefined;
    this.#restartTimer?.interruptUnsafe();
    this.#restartTimer = undefined;
  }

  // Waits for the child's exit for one grace period, kills it, then waits one more grace
  // period; still running then is a shutdown timeout. A late exit only clears the child. After
  // the exit, it waits up to the drain bound for stdout to end, so late output reaches the log.
  #stopChild(child: UtilityProcess): Promise<void> {
    const exited = Deferred.makeUnsafe<void>();
    // Taken now: the exit handler forgets the observation.
    const observation = this.#observations.get(child);
    let terminalTimedOut = false;
    // The child observer's exit handler (registered at spawn, so it runs first) clears `#child`.
    child.once("exit", () => {
      if (terminalTimedOut) this.#stopping = false;
      Deferred.doneUnsafe(exited, Effect.void);
    });
    const kill = Effect.sync(() => {
      try {
        child.kill();
      } catch {
        // The terminal deadline remains authoritative when kill itself fails.
      }
    });
    const timedOut = Effect.suspend(() => {
      terminalTimedOut = true;
      this.#removeChildObservation(child);
      this.#setStatus({
        state: "degraded",
        attempt: this.#attempt,
        diagnostic: {
          code: "HARNESS_SHUTDOWN_TIMEOUT",
          message: "Harness shutdown timed out.",
        },
      });
      return new HarnessShutdownTimeout();
    });
    const graceful = Deferred.await(exited).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(harnessShutdownGraceMs),
        orElse: () =>
          kill.pipe(
            Effect.andThen(
              Deferred.await(exited).pipe(
                Effect.timeoutOrElse({
                  duration: Duration.millis(harnessShutdownGraceMs),
                  orElse: () => timedOut,
                }),
              ),
            ),
          ),
      }),
      Effect.andThen(drainOutput(observation)),
      Effect.andThen(
        Effect.sync(() => {
          this.#setStatus({ state: "stopped" });
          this.#stopping = false;
        }),
      ),
    );
    return Effect.runPromise(graceful);
  }

  #after(delayMs: number, action: () => void): Fiber.Fiber<void> {
    return Effect.runFork(
      Effect.sleep(Duration.millis(delayMs)).pipe(Effect.andThen(Effect.sync(action))),
    );
  }

  #handleHarnessMessage(message: HarnessMessage): void {
    if (statusNeutralEvents.has(message.event)) return;
    switch (message.event) {
      case "system.failure":
        this.#restartBlocked = true;
        this.#setStatus({
          state: "crashed",
          attempt: this.#attempt,
          canRetry: true,
          diagnostic: {
            code: "HARNESS_PROTOCOL_ERROR",
            message: message.payload.message,
          },
        });
        if (this.#child !== undefined) {
          this.#quarantineChild(this.#child);
          this.#child.kill();
        }
        return;
      case "system.ready":
        this.#handshakeTimer?.interruptUnsafe();
        this.#handshakeTimer = undefined;
        this.#setStatus({
          state: "ready",
          attempt: this.#attempt,
          harnessVersion: message.payload.harnessVersion,
        });
        return;
    }
  }

  #handleSessionEvent(event: HarnessSessionEvent): void {
    switch (event.type) {
      case "disconnected":
        return;
      case "protocol-error":
        this.#restartBlocked = true;
        this.#setStatus({
          state: "crashed",
          attempt: this.#attempt,
          canRetry: true,
          diagnostic: {
            code: "HARNESS_PROTOCOL_ERROR",
            message: "Harness returned an invalid or incompatible protocol message.",
          },
        });
        if (this.#child !== undefined) {
          this.#quarantineChild(this.#child);
          this.#child.kill();
        }
        return;
      case "message":
        this.#handleHarnessMessage(event.message);
    }
  }

  #handleProcessExit(child: UtilityProcess, exitCode: number): void {
    if (this.#child !== child) {
      return;
    }

    this.#child = undefined;
    this.#session.detach();
    this.#handshakeTimer?.interruptUnsafe();
    this.#handshakeTimer = undefined;

    if (this.#stopping) {
      return;
    }
    if (this.#restartBlocked) {
      if (this.#manualRetryPending) this.#restartAfterFailure();
      return;
    }

    this.#logger.error({ exitCode, attempt: this.#attempt }, "Harness process exited.");
    reportHarnessCrash(exitCode);

    if (this.#attempt >= maxAutomaticAttempts) {
      this.#setStatus({
        state: "crashed",
        attempt: this.#attempt,
        canRetry: true,
        diagnostic: {
          code: "HARNESS_PROCESS_EXITED",
          message: `Harness exited with code ${exitCode}.`,
        },
      });
      return;
    }

    this.#setStatus({
      state: "degraded",
      attempt: this.#attempt,
      diagnostic: {
        code: "HARNESS_PROCESS_EXITED",
        message: `Harness exited with code ${exitCode}; automatic recovery is pending.`,
      },
    });
    const delay = restartBaseDelayMs * 2 ** Math.max(0, this.#attempt - 1);
    this.#restartTimer = this.#after(delay, () => {
      this.#restartTimer = undefined;
      this.#spawn();
    });
  }

  #setStatus(status: HarnessStatus): void {
    this.#status = decodeStrict(HarnessStatusSchema, status);
    for (const listener of this.#listeners) {
      listener(this.#status);
    }
  }

  #restartAfterFailure(): void {
    this.#manualRetryPending = false;
    this.#clearTimers();
    this.#session.detach();
    this.#attempt = 0;
    this.#restartBlocked = false;
    this.#spawn();
  }

  #createChild(): UtilityProcess | undefined {
    try {
      return utilityProcess.fork(this.#entryPath, [], {
        serviceName: "SlopStop Harness",
        stdio: "pipe",
      });
    } catch {
      this.#logger.error(
        { attempt: this.#attempt, code: "HARNESS_START_FAILED" },
        "Harness process failed to start.",
      );
      this.#setStatus({
        state: "crashed",
        attempt: this.#attempt,
        canRetry: true,
        diagnostic: {
          code: "HARNESS_START_FAILED",
          message: "Harness process could not be started.",
        },
      });
      return undefined;
    }
  }

  #observeChild(child: UtilityProcess): void {
    this.#watchOutput(child, this.#attempt);
    child.once("exit", (exitCode) => {
      this.#observations.get(child)?.drain();
      this.#removeChildErrorGuard(child);
      this.#handleProcessExit(child, exitCode);
    });
    child.once("spawn", () => {
      if (this.#stopping || this.#child !== child) return;
      this.#connectChild(child);
    });
  }

  /** Logs the child's output and errors, and registers how to quiet and remove that logging. */
  #watchOutput(child: UtilityProcess, attempt: number): void {
    const logging = this.#watchLogging(child, attempt);
    const lines = createHarnessLogLineForwarder(this.#logger, attempt);
    const stdout = child.stdout ?? undefined;
    const onStdout = (chunk: Buffer) => {
      logging.stdout(chunk);
      lines.push(chunk);
    };
    const drained = Deferred.makeUnsafe<void>();
    // Stdout ending only ends the line forwarder; stderr and error logging stay until exit.
    const finish = () => {
      stdout?.off("data", onStdout).off("end", finish).off("close", finish);
      lines.end();
      Deferred.doneUnsafe(drained, Effect.void);
    };
    // Each child is observed once, so its entry is this observation or already gone.
    const forget = () => {
      logging.silence();
      this.#observations.delete(child);
    };
    const observation: ChildObservation = {
      quiet: logging.silence,
      drain: () => {
        forget();
        if (stdout === undefined) finish();
      },
      remove: () => {
        forget();
        finish();
      },
      drained,
      endForwarding: finish,
    };
    stdout?.on("data", onStdout).once("end", finish).once("close", finish);
    this.#observations.set(child, observation);
  }

  /** Logs a child's output sizes and fatal errors until silenced; stdout is fed by the caller. */
  #watchLogging(child: UtilityProcess, attempt: number) {
    let quiet = false;
    const observe = (stream: "stdout" | "stderr", chunk: Buffer): void => {
      const metadata = { attempt, stream, bytes: chunk.byteLength };
      if (stream === "stdout") this.#logger.info(metadata, "Harness process output observed.");
      else this.#logger.error(metadata, "Harness process output observed.");
    };
    const onStderr = (chunk: Buffer) => observe("stderr", chunk);
    const onError = () => {
      this.#logger.error(
        { attempt, code: "HARNESS_PROCESS_ERROR" },
        "Harness process reported a fatal error.",
      );
    };
    child.stderr?.on("data", onStderr);
    child.once("error", onError);
    return {
      stdout: (chunk: Buffer) => {
        if (!quiet) observe("stdout", chunk);
      },
      silence: () => {
        quiet = true;
        child.stderr?.off("data", onStderr);
        child.off("error", onError);
      },
    };
  }

  #removeChildObservation(child: UtilityProcess): void {
    this.#observations.get(child)?.remove();
  }

  #guardChildErrors(child: UtilityProcess): void {
    if (this.#errorGuards.has(child)) return;
    const ignoreError = () => {};
    this.#errorGuards.set(child, ignoreError);
    child.on("error", ignoreError);
  }

  #removeChildErrorGuard(child: UtilityProcess): void {
    const guard = this.#errorGuards.get(child);
    if (guard === undefined) return;
    this.#errorGuards.delete(child);
    child.off("error", guard);
  }

  #quarantineChild(child: UtilityProcess): void {
    this.#session.detach();
    this.#removeChildObservation(child);
    this.#guardChildErrors(child);
  }

  #connectChild(child: UtilityProcess): void {
    const { port1, port2 } = new MessageChannelMain();
    this.#session.attach(port2);
    child.postMessage(this.#bootstrap, [port1]);
    const handshake = this.#session.send(
      createHandshakeCommand(
        {
          messageId: this.#clock.createId(),
          sentAt: this.#clock.now(),
        },
        "0.0.0",
      ),
    );
    if (!handshake.ok) {
      this.#restartBlocked = true;
      this.#logger.error(
        { attempt: this.#attempt, code: handshake.error.code },
        "Harness handshake could not be sent.",
      );
      this.#setStatus({
        state: "crashed",
        attempt: this.#attempt,
        canRetry: true,
        diagnostic: {
          code: "HARNESS_START_FAILED",
          message: "Harness handshake could not be sent.",
        },
      });
      this.#quarantineChild(child);
      child.kill();
      return;
    }
    this.#handshakeTimer = this.#after(handshakeTimeoutMs, () => {
      this.#logger.error({ attempt: this.#attempt }, "Harness handshake timed out.");
      this.#setStatus({
        state: "degraded",
        attempt: this.#attempt,
        diagnostic: {
          code: "HARNESS_HANDSHAKE_TIMEOUT",
          message: "Harness did not complete its startup handshake in time.",
        },
      });
      child.kill();
    });
  }

  #spawn(): void {
    this.#attempt += 1;
    this.#setStatus({ state: "starting", attempt: this.#attempt });
    const child = this.#createChild();
    if (child === undefined) {
      return;
    }
    this.#child = child;
    this.#observeChild(child);
  }
}

export function harnessEntryPath(directory: string): string {
  return path.join(directory, "harness.cjs");
}
