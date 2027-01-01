import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ClaudeProgram } from "../../src/execution/claude-cli-process.js";
import { interruptedResult, normalSession } from "./claude-session-lines.js";

type FakeStep = Readonly<{
  line?: object;
  base64?: string;
  pause?: number;
  child?: boolean;
  exit?: number;
}>;

type Scenario = Readonly<{
  steps: readonly FakeStep[];
  /** Whether it answers a stop and ends with its input; a stubborn one does neither. */
  answersStop: boolean;
}>;

const script = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));

const jsonIn = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
const linesIn = (file: string) =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];

/** Whether a process is alive; signal 0 only asks. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A fake Claude that plays `scenario`, and what it saw. Change the scenario between replies. */
export function fakeClaude(folder: string, scenario: Scenario) {
  const file = path.join(folder, "scenario.json");
  const play = (next: Scenario) =>
    writeFileSync(file, JSON.stringify({ ...next, interruptedLine: interruptedResult }));
  play(scenario);
  const program: ClaudeProgram = { executable: process.execPath, before: [script, file] };
  return {
    program,
    play,
    started: () =>
      jsonIn(`${file}.started`) as {
        arguments: string[];
        environment: Record<string, string>;
        folder: string;
        folderEntries: string[];
        systemPrompt: string;
      },
    /** The process ids of every start so far. */
    starts: () => linesIn(`${file}.starts`).map(Number),
    received: () => linesIn(`${file}.received`).map((line) => JSON.parse(line) as object),
    hasChild: () => existsSync(`${file}.child`),
    childPid: () => Number(readFileSync(`${file}.child`, "utf8")),
  };
}

/** The steps of a normal session that answers with `pieces`. */
export const normalSteps = (...pieces: readonly string[]): readonly FakeStep[] => {
  const [invalidate, report, ...rest] = normalSession(...pieces);
  return [{ line: invalidate ?? {} }, { line: report ?? {} }, ...rest.map((line) => ({ line }))];
};
