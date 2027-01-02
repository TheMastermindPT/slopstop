import { type ChildProcessByStdio, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { Data, Deferred, Effect, type Scope } from "effect";
import { discoverClaudeCli, type ProcessVariables } from "./claude-cli-discovery.js";
import { claudeArguments, claudeEnvironment } from "./claude-cli-launch.js";
import type { ClaudeProcessEvent } from "./claude-session.js";
import { type HeldProcessTree, holdWindowsProcessTree } from "./windows-process-tree.js";

/** Claude's program did not get as far as being asked anything. */
export class ClaudeNotStarted extends Data.TaggedError("ClaudeNotStarted")<{
  readonly reason: "folder" | "start" | "control";
  readonly cause: unknown;
}> {}

/** The program to start, and arguments of its own that go before the agreed ones. */
export type ClaudeProgram = Readonly<{ executable: string; before: readonly string[] }>;

export type ClaudeProcessOpening = Readonly<{
  program: ClaudeProgram;
  /** The app's own environment; only the allowed part of it goes on. */
  environment: ProcessVariables;
  /** The app's storage folder, which already holds the application database. */
  storageRoot: string;
  systemPrompt: string;
  holdProcessTree?: (pid: number) => HeldProcessTree;
}>;

/** A running program under the app's control; the scope that opened it ends it. */
export type ClaudeProcess = Readonly<{
  listen(listener: (event: ClaudeProcessEvent) => void): void;
  send(line: string): Effect.Effect<void>;
  /** Ends the program and everything it started, at once. */
  terminate: Effect.Effect<void>;
  /** Lets a program that has answered end by itself for a moment, then ends it. */
  letGo: Effect.Effect<void>;
}>;

type Child = ChildProcessByStdio<Writable, Readable, null>;

/** How long a program that has answered may take to end by itself. */
const goodbyeMs = 1_000;

/**
 * Prepares the app's own folder for a session: an empty place to work in, and the prompt. The
 * prompt's file belongs to this session alone: a preparation that is given up may still write, and
 * must not change what the next session reads.
 */
const prepareFolder = Effect.fn("prepareClaudeFolder")(function* (opening: ClaudeProcessOpening) {
  const home = path.join(opening.storageRoot, "claude");
  const folder = path.join(home, "work");
  const own = `system-prompt-${process.pid}-`;
  const promptFile = path.join(home, `${own}${randomUUID()}.txt`);
  yield* Effect.addFinalizer(() =>
    // A file that stays behind goes with the first session of the next harness.
    Effect.tryPromise(() => rm(promptFile, { force: true })).pipe(
      Effect.timeoutOption("1 second"),
      Effect.ignore,
    ),
  );
  yield* Effect.tryPromise({
    try: async (signal) => {
      await mkdir(folder, { recursive: true });
      // One app has this folder to itself, so a file of another harness belongs to one that is gone.
      // One that cannot be removed now is harmless, and the next session tries again.
      for (const entry of await readdir(home))
        if (entry.startsWith("system-prompt-") && !entry.startsWith(own))
          await rm(path.join(home, entry), { force: true }).catch(() => undefined);
      for (const entry of await readdir(folder))
        await rm(path.join(folder, entry), { recursive: true, force: true });
      await writeFile(promptFile, opening.systemPrompt, { encoding: "utf8", signal });
    },
    catch: (cause) => new ClaudeNotStarted({ reason: "folder", cause }),
  });
  return { folder, promptFile };
});

const startChild = (
  opening: ClaudeProcessOpening,
  place: Readonly<{ folder: string; promptFile: string }>,
) =>
  Effect.callback<Child, ClaudeNotStarted>((resume) => {
    const notStarted = (cause: unknown) =>
      resume(Effect.fail(new ClaudeNotStarted({ reason: "start", cause })));
    try {
      const { executable, before } = opening.program;
      const child = spawn(executable, [...before, ...claudeArguments(place.promptFile)], {
        cwd: place.folder,
        env: { ...claudeEnvironment(opening.environment) },
        // What it writes to its error output can hold private data and is never read.
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      });
      child.on("error", notStarted);
      // A program that is gone shows as a closed output, not as a failed write.
      child.stdin.on("error", () => undefined);
      child.once("spawn", () => resume(Effect.succeed(child)));
    } catch (cause) {
      notStarted(cause);
    }
  });

/** Takes control of the child, or ends it: without control it is never asked anything. */
const holdChild = (child: Child, hold: (pid: number) => HeldProcessTree) =>
  Effect.try({
    try: () => {
      if (child.pid === undefined) throw new Error("The program has no process id.");
      return hold(child.pid);
    },
    catch: (cause) => {
      child.kill();
      return new ClaudeNotStarted({ reason: "control", cause });
    },
  });

function endTree(child: Child, tree: HeldProcessTree): void {
  try {
    tree.terminate();
  } catch {
    // The job could not end it; the process itself still can be, and closing the job follows.
    child.kill();
  }
}

/** Claude's program could not be found or used; its code is the reply's failure. */
export class ClaudeUnavailable extends Data.TaggedError("ClaudeUnavailable")<{
  readonly code: "cli-not-found" | "cli-not-started";
}> {}

/** Opens sessions of the Claude program that the person installed. */
export const openInstalledClaude = (
  app: Pick<ClaudeProcessOpening, "environment" | "storageRoot">,
) =>
  Effect.fn("openInstalledClaude")(function* (
    systemPrompt: string,
  ): Effect.fn.Return<ClaudeProcess, ClaudeUnavailable, Scope.Scope> {
    const search = yield* discoverClaudeCli(app.environment);
    if (search.status !== "found")
      return yield* new ClaudeUnavailable({
        code: search.status === "not-found" ? "cli-not-found" : "cli-not-started",
      });
    return yield* openClaudeProcess({
      ...app,
      systemPrompt,
      program: { executable: search.executable, before: [] },
    }).pipe(Effect.mapError(() => new ClaudeUnavailable({ code: "cli-not-started" })));
  });

/** Starts Claude's program in the app's folder and under the app's control. */
export const openClaudeProcess = Effect.fn("openClaudeProcess")(function* (
  opening: ClaudeProcessOpening,
): Effect.fn.Return<ClaudeProcess, ClaudeNotStarted, Scope.Scope> {
  const place = yield* prepareFolder(opening);
  const acquire = Effect.gen(function* () {
    const child = yield* startChild(opening, place);
    return {
      child,
      tree: yield* holdChild(child, opening.holdProcessTree ?? holdWindowsProcessTree),
    };
  });
  const { child, tree } = yield* Effect.acquireRelease(acquire, (held) =>
    Effect.sync(() => {
      endTree(held.child, held.tree);
      held.tree.close();
    }),
  );
  const exited = Deferred.makeUnsafe<void>();
  const noteExit = () => {
    // A child of the program could hold its output open for ever.
    endTree(child, tree);
    Deferred.doneUnsafe(exited, Effect.void);
  };
  if (child.exitCode === null && child.signalCode === null) child.once("exit", noteExit);
  else noteExit();
  const terminate = Effect.sync(() => endTree(child, tree));
  return {
    listen: (listener) => {
      child.once("close", () => listener({ kind: "closed" }));
      child.stdout.on("data", (chunk: Buffer) => listener({ kind: "output", chunk }));
    },
    send: (line) => Effect.sync(() => void child.stdin.write(`${line}\n`)),
    terminate,
    letGo: Effect.sync(() => child.stdin.end()).pipe(
      Effect.andThen(Deferred.await(exited)),
      Effect.timeoutOrElse({ duration: goodbyeMs, orElse: () => terminate }),
    ),
  };
});
