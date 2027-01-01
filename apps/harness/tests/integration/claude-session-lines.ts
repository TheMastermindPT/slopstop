/**
 * Lines of Claude's program in the shapes recorded in the live and local checks of p2, with
 * made-up texts. No identity in them is real.
 */
const model = "claude-opus-5-6";
export const fakeEmail = "person@example.invalid";

/** The `system` line that comes before the opening report. */
const invalidateLine = { type: "system", subtype: "ui_invalidate", session_id: "s" };

/** The opening report; `changes` replaces facts, and `undefined` takes a fact away. */
export function openingReport(changes: Readonly<Record<string, unknown>> = {}) {
  return {
    type: "system",
    subtype: "init",
    cwd: "C:\\data\\claude\\work",
    session_id: "s",
    tools: [],
    mcp_servers: [],
    model,
    permissionMode: "default",
    slash_commands: [],
    apiKeySource: "none",
    claude_code_version: "2.1.358",
    output_style: "default",
    agents: ["general-purpose", "statusline-setup"],
    skills: [],
    plugins: [{ name: "built-in", source: "built-in@builtin" }],
    capabilities: { interrupt: true },
    view_mode: "default",
    ...changes,
  };
}

const streamed = (event: object) => ({
  type: "stream_event",
  event,
  session_id: "s",
  parent_tool_use_id: null,
});

export const messageStart = (answering = model) =>
  streamed({ type: "message_start", message: { model: answering, content: [] } });

export const piece = (text: string) =>
  streamed({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text } });

/** A whole thought of Claude, which is never part of the reply. */
const thoughts = [
  streamed({ type: "content_block_start", index: 0, content_block: { type: "thinking" } }),
  streamed({
    type: "content_block_delta",
    index: 0,
    delta: { type: "thinking_delta", thinking: "A thought." },
  }),
  streamed({ type: "content_block_stop", index: 0 }),
];

export const messageDelta = (stopReason: string) =>
  streamed({ type: "message_delta", delta: { stop_reason: stopReason }, usage: {} });

/** The whole message in one line, after its pieces. */
export const wholeMessage = (text: string, answering = model) => ({
  type: "assistant",
  message: { model: answering, role: "assistant", content: [{ type: "text", text }] },
  session_id: "s",
  parent_tool_use_id: null,
});

/** An error that the program writes itself, as a message of no real model. */
export const ownError = (error: string, text: string) => ({
  ...wholeMessage(text, "<synthetic>"),
  error,
});

/** A note the program writes to Claude by itself. */
export const ownNote = (text: string) => ({
  type: "user",
  message: { role: "user", content: [{ type: "text", text }] },
  session_id: "s",
});

export const rateLimit = {
  type: "rate_limit_event",
  rate_limit_info: { status: "allowed", resetsAt: 1_800_000_000, rateLimitType: "five_hour" },
};

const usage = {
  [model]: {
    inputTokens: 700,
    outputTokens: 12,
    cacheReadInputTokens: 3,
    cacheCreationInputTokens: 4,
    costUSD: 0,
  },
};

export function resultLine(changes: Readonly<Record<string, unknown>> = {}) {
  return {
    type: "result",
    subtype: "success",
    is_error: false,
    stop_reason: "end_turn",
    terminal_reason: "completed",
    result: "the whole text once more",
    usage: {},
    modelUsage: usage,
    ...changes,
  };
}

/** The result of a turn that was interrupted: it looks like an error. */
export const interruptedResult = resultLine({
  subtype: "error_during_execution",
  is_error: true,
  stop_reason: null,
  terminal_reason: "aborted_streaming",
  modelUsage: {},
});

export const errorResult = (stopReason: string | null = null) =>
  resultLine({ is_error: true, stop_reason: stopReason, terminal_reason: "api_error" });

/** A whole normal session that answers with `pieces`. */
export function normalSession(...pieces: readonly string[]) {
  return [
    invalidateLine,
    openingReport(),
    messageStart(),
    ...thoughts,
    ...pieces.map(piece),
    wholeMessage(pieces.join("")),
    messageDelta("end_turn"),
    rateLimit,
    resultLine(),
  ];
}
