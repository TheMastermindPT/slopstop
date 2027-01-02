import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const model = "claude-opus-5-6";
const streamed = (event: object) => ({ type: "stream_event", event, session_id: "s" });
const delta = (fields: object) =>
  streamed({ type: "content_block_delta", index: 1, delta: fields });
const piece = (text: string) => delta({ type: "text_delta", text });

/** The opening report of the tested version, in the recorded shape, with the line before it. */
const opening = [
  { type: "system", subtype: "ui_invalidate", session_id: "s" },
  {
    type: "system",
    subtype: "init",
    session_id: "s",
    tools: [],
    mcp_servers: [],
    model,
    slash_commands: [],
    apiKeySource: "none",
    claude_code_version: "2.1.358",
    agents: ["general-purpose"],
    skills: [],
    plugins: [{ name: "built-in", source: "built-in@builtin" }],
  },
];

const result = (fields: object) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  stop_reason: "end_turn",
  terminal_reason: "completed",
  usage: {},
  modelUsage: {
    [model]: {
      inputTokens: 7,
      outputTokens: 2,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
    },
  },
  ...fields,
});
const interrupted = result({
  subtype: "error_during_execution",
  is_error: true,
  stop_reason: null,
  terminal_reason: "aborted_streaming",
  modelUsage: {},
});

/** The C# compiler that every Windows has. */
const compiler = path.join(
  process.env["SystemRoot"] ?? "C:\\Windows",
  "Microsoft.NET",
  "Framework64",
  "v4.0.30319",
  "csc.exe",
);

/** Whether a process is alive; signal 0 only asks. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * A made-up profile under `root` with a real `claude.exe` in it, where the app looks first. Each
 * reply shows `first` at once, and `rest` with its normal end after `finish`.
 */
export async function installFakeClaude(
  root: string,
  reply: Readonly<{ first: string; rest: string }>,
) {
  const profile = path.join(root, "profile");
  const program = path.join(profile, ".local", "bin", "claude.exe");
  const folder = path.join(profile, "fake");
  await mkdir(path.dirname(program), { recursive: true });
  await mkdir(folder);
  const write = (name: string, lines: readonly object[]) =>
    writeFile(path.join(folder, name), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  const whole = { role: "assistant", content: [{ type: "text", text: reply.first + reply.rest }] };
  await write("opening.jsonl", opening);
  await write("beginning.jsonl", [
    streamed({ type: "message_start", message: { model, content: [] } }),
    delta({ type: "thinking_delta", thinking: "A thought." }),
    piece(reply.first),
  ]);
  await write("ending.jsonl", [
    piece(reply.rest),
    { type: "assistant", message: { model, ...whole }, session_id: "s" },
    streamed({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {} }),
    { type: "rate_limit_event", rate_limit_info: { status: "allowed" } },
    result({}),
  ]);
  await write("interrupted.jsonl", [interrupted]);
  execFileSync(
    compiler,
    ["/nologo", "/target:exe", `/out:${program}`, path.join(import.meta.dirname, "fake-claude.cs")],
    { windowsHide: true },
  );
  const linesOf = async (name: string) => {
    const file = path.join(folder, name);
    return existsSync(file) ? (await readFile(file, "utf8")).split("\n").filter(Boolean) : [];
  };
  return {
    profile,
    program,
    /** Lets the running reply go to its end. */
    finish: () => writeFile(path.join(folder, "finish"), ""),
    /** From now on it ignores a stop and the end of its input: only the app can end it. */
    answerNoStop: () => writeFile(path.join(folder, "stubborn"), ""),
    /** How often it was started. */
    starts: async () => (await linesOf("starts")).length,
    /** The lines the app sent it. */
    received: () => linesOf("received"),
    /** Its processes that are still alive, their children included. */
    alive: async () =>
      [...(await linesOf("starts")), ...(await linesOf("children"))].map(Number).filter(isAlive),
  };
}
