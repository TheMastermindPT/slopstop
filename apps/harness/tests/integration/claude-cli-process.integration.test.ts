import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Deferred, Effect, Exit } from "effect";
import { afterEach, expect, it } from "vitest";
import { claudeArguments, claudeEnvironment } from "../../src/execution/claude-cli-launch.js";
import { openClaudeProcess } from "../../src/execution/claude-cli-process.js";
import { followClaudeSession } from "../../src/execution/claude-session.js";
import { createReplyText } from "../../src/execution/reply-text.js";
import { holdWindowsProcessTree } from "../../src/execution/windows-process-tree.js";
import { messageStart, openingReport, piece } from "./claude-session-lines.js";
import { fakeClaude, isAlive, normalSteps } from "./fake-claude-fixture.js";

/** The control of a process tree is made of Windows calls. */
const onWindows = it.runIf(process.platform === "win32");

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function bench() {
  const root = await mkdtemp(path.join(tmpdir(), "slopstop-claude-process-"));
  roots.push(root);
  const storage = path.join(root, "storage");
  await mkdir(storage);
  return { root, storage };
}

const appEnvironment = {
  ...process.env,
  ANTHROPIC_API_KEY: "secret",
  ANTHROPIC_AUTH_TOKEN: "secret",
  CLAUDE_CODE_OAUTH_TOKEN: "secret",
  CLAUDE_CODE_USE_BEDROCK: "1",
  MADE_UP: "value",
};

type Opening = Parameters<typeof openClaudeProcess>[0];

/** Runs one reply over the real process adapter; `stop` may be completed from outside. */
function reply(opening: Opening, stop: Effect.Effect<void> = Effect.never) {
  const text = createReplyText();
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const process = yield* openClaudeProcess(opening);
        const { outcome } = yield* followClaudeSession({
          ...process,
          input: "the input",
          text,
          changed: () => undefined,
          stop,
        });
        yield* process.letGo;
        return { outcome, text: text.value() };
      }),
    ),
  );
}

async function eventually(check: () => boolean, milliseconds = 2000) {
  const deadline = performance.now() + milliseconds;
  while (!check()) {
    if (performance.now() > deadline) return false;
    await Effect.runPromise(Effect.sleep(20));
  }
  return true;
}

const allowed = [
  "SystemRoot",
  "WINDIR",
  "SystemDrive",
  "COMSPEC",
  "USERNAME",
  "USERDOMAIN",
  "LOGONSERVER",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
  "PATH",
  "DISABLE_AUTOUPDATER",
  "CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS",
  "CLAUDE_CODE_DISABLE_ADVISOR_TOOL",
  "ENABLE_TOOL_SEARCH",
  "CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK",
  "CLAUDE_CODE_DISABLE_ATTACHMENTS",
  "CLAUDE_CODE_MAX_RETRIES",
].map((name) => name.toUpperCase());

onWindows(
  "B11: the process sees only the agreed arguments, environment, prompt and empty folder",
  async () => {
    const { root, storage } = await bench();
    const claude = fakeClaude(root, { steps: normalSteps("Hel", "lo"), answersStop: true });
    // Something that an earlier run left there is not shown to Claude.
    await mkdir(path.join(storage, "claude", "work"), { recursive: true });
    await writeFile(path.join(storage, "claude", "work", "left.txt"), "left");
    const ended = await reply({
      program: claude.program,
      environment: appEnvironment,
      storageRoot: storage,
      systemPrompt: "the system prompt ✓",
    });
    expect(ended).toEqual({ outcome: { state: "complete" }, text: "Hello" });
    const seen = claude.started();
    const promptFile = seen.arguments[3] ?? "";
    expect(seen.arguments).toEqual(claudeArguments(promptFile));
    expect(seen.systemPrompt).toBe("the system prompt ✓");
    expect([seen.folder, seen.folderEntries]).toEqual([path.join(storage, "claude", "work"), []]);
    expect(path.dirname(promptFile)).toBe(path.join(storage, "claude"));
    const names = Object.keys(seen.environment).map((name) => name.toUpperCase());
    expect(names.filter((name) => !allowed.includes(name))).toEqual([]);
    // Nothing is missing either, whatever the case of its name.
    const values = (environment: Readonly<Record<string, string>>) =>
      Object.fromEntries(
        Object.entries(environment).map(([name, value]) => [name.toUpperCase(), value]),
      );
    expect(values(seen.environment)).toMatchObject(values(claudeEnvironment(appEnvironment)));
    expect(seen.environment["USERPROFILE"]).toBe(process.env["USERPROFILE"]);
    expect(seen.environment["PATH"]?.toLowerCase()).toBe("c:\\windows\\system32;c:\\windows");
    expect(await readdir(storage)).toEqual(["claude"]);
  },
);

onWindows("B16: after a complete reply neither the process nor its child is alive", async () => {
  const { root, storage } = await bench();
  const [invalidate, report, ...rest] = normalSteps("Hello");
  const claude = fakeClaude(root, {
    steps: [invalidate ?? {}, report ?? {}, { child: true }, ...rest],
    answersStop: false,
  });
  const ended = await reply({
    program: claude.program,
    environment: process.env,
    storageRoot: storage,
    systemPrompt: "p",
  });
  expect(ended.outcome).toEqual({ state: "complete" });
  const pids = [...claude.starts(), claude.childPid()];
  expect(pids).toHaveLength(2);
  expect(await eventually(() => !pids.some(isAlive))).toBe(true);
});

onWindows("B14: a program that never answers the stop is ended, with its child", async () => {
  const { root, storage } = await bench();
  const claude = fakeClaude(root, {
    steps: [
      { line: openingReport() },
      { line: messageStart() },
      { child: true },
      { line: piece("Hel") },
    ],
    answersStop: false,
  });
  const stop = Deferred.makeUnsafe<void>();
  const running = reply(
    { program: claude.program, environment: process.env, storageRoot: storage, systemPrompt: "p" },
    Deferred.await(stop),
  );
  expect(await eventually(() => claude.hasChild(), 5000)).toBe(true);
  await Effect.runPromise(Effect.sleep(200));
  const asked = performance.now();
  Deferred.doneUnsafe(stop, Effect.void);
  expect(await running).toEqual({ outcome: { state: "stopped" }, text: "Hel" });
  expect(performance.now() - asked).toBeLessThan(3500);
  const pids = [...claude.starts(), claude.childPid()];
  expect(await eventually(() => !pids.some(isAlive))).toBe(true);
});

it("B13: a file that is not a program could not be started", async () => {
  const { root, storage } = await bench();
  const executable = path.join(root, "claude.exe");
  await writeFile(executable, "not a program");
  const exit = await Effect.runPromiseExit(
    Effect.scoped(
      openClaudeProcess({
        program: { executable, before: [] },
        environment: process.env,
        storageRoot: storage,
        systemPrompt: "p",
      }),
    ),
  );
  expect(Exit.isFailure(exit) && String(exit.cause)).toContain("ClaudeNotStarted");
});

it("B13: a folder that cannot be prepared starts nothing", async () => {
  const { root, storage } = await bench();
  const claude = fakeClaude(root, { steps: normalSteps("Hello"), answersStop: true });
  await writeFile(path.join(storage, "claude"), "a file where the folder should be");
  const exit = await Effect.runPromiseExit(
    Effect.scoped(
      openClaudeProcess({
        program: claude.program,
        environment: process.env,
        storageRoot: storage,
        systemPrompt: "p",
      }),
    ),
  );
  expect(Exit.isFailure(exit) && String(exit.cause)).toContain("ClaudeNotStarted");
  expect(claude.starts()).toEqual([]);
});

it("B16: a process that cannot be put under control is ended and gets no message", async () => {
  const { root, storage } = await bench();
  const claude = fakeClaude(root, { steps: normalSteps("Hello"), answersStop: false });
  const exit = await Effect.runPromiseExit(
    Effect.scoped(
      openClaudeProcess({
        program: claude.program,
        environment: process.env,
        storageRoot: storage,
        systemPrompt: "p",
        holdProcessTree: () => {
          throw new Error("no control");
        },
      }),
    ),
  );
  expect(Exit.isFailure(exit) && String(exit.cause)).toContain("ClaudeNotStarted");
  expect(await eventually(() => !claude.starts().some(isAlive))).toBe(true);
  expect(claude.received()).toEqual([]);
});

onWindows(
  "B16: when the harness is killed during a reply, nothing of the session outlives it",
  async () => {
    const { root, storage } = await bench();
    const claude = fakeClaude(root, {
      steps: [{ line: openingReport() }, { child: true }, { line: messageStart() }],
      answersStop: false,
    });
    const peer = spawn(
      process.execPath,
      [
        "--experimental-transform-types",
        fileURLToPath(new URL("./reply-kill-peer.mjs", import.meta.url)),
        ...claude.program.before,
        storage,
      ],
      { stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true },
    );
    let errors = "";
    peer.stderr?.on("data", (data: Buffer) => {
      errors += data.toString("utf8");
    });
    let pids: number[] = [];
    try {
      if (!(await eventually(() => claude.hasChild(), 10_000)))
        throw new Error(`The session never began: ${errors}`);
      pids = [...claude.starts(), claude.childPid()];
      expect(pids.map(isAlive)).toEqual([true, true]);
      peer.kill("SIGKILL");
      expect(await eventually(() => !pids.some(isAlive))).toBe(true);
    } finally {
      peer.kill("SIGKILL");
      // A failing run must not leave this test's own processes behind.
      for (const pid of pids.filter(isAlive)) process.kill(pid, "SIGKILL");
    }
  },
);

onWindows("B11: each session has a prompt file of its own, which goes with it", async () => {
  const { root, storage } = await bench();
  // One that a harness left behind when it was killed: no process has the id 1 on Windows.
  await mkdir(path.join(storage, "claude"));
  await writeFile(path.join(storage, "claude", "system-prompt-1-left.txt"), "left");
  const files: string[] = [];
  for (const systemPrompt of ["for A", "for B"]) {
    const claude = fakeClaude(root, { steps: normalSteps("Hello"), answersStop: true });
    await reply({
      program: claude.program,
      environment: process.env,
      storageRoot: storage,
      systemPrompt,
    });
    expect(claude.started().systemPrompt).toBe(systemPrompt);
    files.push(claude.started().arguments[3] ?? "");
  }
  // A late write for the first one could otherwise change what the second one reads.
  expect(files[0]).not.toBe(files[1]);
  expect(await readdir(path.join(storage, "claude"))).toEqual(["work"]);
});

onWindows("B11: an old prompt file that cannot be removed holds back no reply", async () => {
  const { root, storage } = await bench();
  // A folder stands for it: removing a file refuses it, as it refuses one that is in use.
  const held = path.join(storage, "claude", "system-prompt-1-held.txt");
  await mkdir(held, { recursive: true });
  const claude = fakeClaude(root, { steps: normalSteps("Hello"), answersStop: true });
  await reply({
    program: claude.program,
    environment: process.env,
    storageRoot: storage,
    systemPrompt: "prompt",
  });
  expect(claude.started().systemPrompt).toBe("prompt");
});

/** A process of this test alone, in no group of ours: nothing but a job of its own can end it. */
async function loneProcess(): Promise<number> {
  const child = spawn(process.execPath, ["-e", "setInterval(() => undefined, 1000)"], {
    stdio: "ignore",
    detached: true,
    windowsHide: true,
  });
  child.unref();
  if (child.pid === undefined) throw new Error("The process did not start.");
  return child.pid;
}

onWindows("B16: giving up the control of a process ends it", async () => {
  const pid = await loneProcess();
  try {
    const tree = holdWindowsProcessTree(pid);
    expect(isAlive(pid)).toBe(true);
    // As when this harness is killed: Windows closes its handles, and nobody asks for the end.
    tree.close();
    expect(await eventually(() => !isAlive(pid))).toBe(true);
  } finally {
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
  }
});

onWindows("B16: a control that was given up touches no process any more", async () => {
  const pid = await loneProcess();
  try {
    const tree = holdWindowsProcessTree(pid);
    tree.close();
    // Windows may have given the handle's number to another job by now.
    expect(() => tree.terminate()).not.toThrow();
    expect(() => tree.close()).not.toThrow();
  } finally {
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
  }
});

onWindows("B16: control of a process that does not exist is refused", () => {
  // 2^31 is never a process id on Windows, where ids are small multiples of four.
  expect(() => holdWindowsProcessTree(2 ** 31)).toThrow();
});
