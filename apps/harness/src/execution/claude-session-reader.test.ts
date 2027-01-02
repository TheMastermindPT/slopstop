import { describe, expect, it } from "vitest";
import {
  errorResult,
  fakeEmail,
  interruptedResult,
  messageDelta,
  messageStart,
  normalSession,
  openingReport,
  ownError,
  ownNote,
  piece,
  rateLimit,
  resultLine,
  wholeMessage,
} from "../../tests/integration/claude-session-lines.js";
import { createClaudeSessionReader, createLineSplitter } from "./claude-session-reader.js";

/** Feeds the lines until the session is over: its text, how it ended and its facts. */
function readSession(lines: readonly (object | string)[]) {
  const reader = createClaudeSessionReader();
  let text = "";
  for (const line of lines) {
    const step = reader.read(typeof line === "string" ? line : JSON.stringify(line));
    if (step.kind === "text") text += step.text;
    else if (step.kind === "over") return { text, end: step.end, facts: reader.facts() };
  }
  return { text, end: undefined, facts: reader.facts() };
}

const failed = (code: string) => ({ state: "failed", code });
const complete = { state: "complete" };
const upToHel = [openingReport(), messageStart(), piece("Hel")];

it("B2: thoughts and the whole text in one line are not part of the reply", () => {
  expect(readSession(normalSession("Hel", "lo"))).toMatchObject({ text: "Hello", end: complete });
});

describe("the session is checked before any of its text counts", () => {
  it.for([
    { name: "version 2.1.355", report: { claude_code_version: "2.1.355" }, code: "cli-too-old" },
    { name: "version 2.1.99", report: { claude_code_version: "2.1.99" }, code: "cli-too-old" },
    { name: "version 1.9.999", report: { claude_code_version: "1.9.999" }, code: "cli-too-old" },
    {
      name: "a version in words",
      report: { claude_code_version: "new" },
      code: "session-mismatch",
    },
    ...["v2.1.358", "2.1.358-beta", "  "].map((version) => ({
      name: `version "${version}"`,
      report: { claude_code_version: version },
      code: "session-mismatch",
    })),
    { name: "another model", report: { model: "claude-haiku-5-5" }, code: "model-mismatch" },
    { name: "one tool", report: { tools: ["Read"] }, code: "session-mismatch" },
    { name: "one MCP server", report: { mcp_servers: [{ name: "x" }] }, code: "session-mismatch" },
    { name: "one skill", report: { skills: ["x"] }, code: "session-mismatch" },
    { name: "one command", report: { slash_commands: ["clear"] }, code: "session-mismatch" },
    { name: "an API key", report: { apiKeySource: "user" }, code: "session-mismatch" },
    ...[
      "claude_code_version",
      "model",
      "tools",
      "mcp_servers",
      "skills",
      "slash_commands",
      "apiKeySource",
    ].map((fact) => ({
      name: `no ${fact}`,
      report: { [fact]: undefined },
      code: "session-mismatch",
    })),
  ])("B12: $name -> $code", ({ report, code }) => {
    const session = [openingReport(report), messageStart(), piece("Hello"), resultLine()];
    expect(readSession(session)).toMatchObject({ text: "", end: failed(code) });
  });

  it("B12: text before the opening report", () => {
    expect(readSession([piece("Hello"), ...normalSession("Hello")])).toMatchObject({
      text: "",
      end: failed("session-mismatch"),
    });
  });

  it("B12: a normal end without an opening report", () => {
    expect(readSession([resultLine()]).end).toEqual(failed("session-mismatch"));
  });

  it("B12: an interruption without an opening report says nothing about the session", () => {
    expect(readSession([interruptedResult]).end).toEqual(failed("claude-error"));
  });

  it.for([
    { name: "its start", line: messageStart("claude-sonnet-5-6") },
    { name: "its whole line", line: wholeMessage("text", "claude-sonnet-5-6") },
  ])("B12: a later message of another model, seen in $name", ({ line }) => {
    expect(readSession([...upToHel, line, piece("more"), resultLine()])).toMatchObject({
      text: "Hel",
      end: failed("model-mismatch"),
    });
  });

  it("B12: a result that only another model worked on", () => {
    const modelUsage = { "claude-sonnet-5-6": {} };
    expect(readSession([...upToHel, resultLine({ modelUsage })]).end).toEqual(
      failed("model-mismatch"),
    );
  });

  const accepted = ["2.1.356", "2.1.1000", "2.2.0", "2.10.0", "3.0.0", "10.0.0"];
  it.for(accepted)("B12: version %s is accepted", (version) => {
    const report = openingReport({ claude_code_version: version, something_new: { a: 1 } });
    const session = [report, messageStart(), { type: "brand_new" }, rateLimit, piece("Hi")];
    expect(readSession([...session, resultLine()])).toMatchObject({ text: "Hi", end: complete });
  });
});

describe("B13: how the program reports the end", () => {
  it.for([
    { name: "a normal end", lines: [resultLine()], end: complete },
    {
      name: "a refusal without an error flag",
      lines: [resultLine({ stop_reason: "refusal" })],
      end: failed("refused"),
    },
    {
      name: "a refusal seen only in the message",
      lines: [messageDelta("refusal"), errorResult()],
      end: failed("refused"),
    },
    {
      name: "out of room for good",
      lines: [
        messageDelta("max_tokens"),
        ownError("max_output_tokens", "API Error: too long"),
        errorResult("max_tokens"),
      ],
      end: failed("cut-short"),
    },
    {
      name: "out of room without an error flag",
      lines: [resultLine({ stop_reason: "max_tokens" })],
      end: failed("cut-short"),
    },
    {
      name: "an error of its own",
      lines: [ownError("server_error", "API Error: Overloaded"), errorResult()],
      end: failed("claude-error"),
    },
    { name: "an interrupted turn", lines: [interruptedResult], end: failed("claude-error") },
    {
      name: "no error but no reason either",
      lines: [resultLine({ stop_reason: null })],
      end: failed("claude-error"),
    },
    {
      name: "no error but not completed",
      lines: [resultLine({ terminal_reason: "max_turns" })],
      end: failed("claude-error"),
    },
    {
      name: "a repeated request",
      lines: [{ type: "system", subtype: "api_retry", attempt: 1 }],
      end: failed("claude-error"),
    },
    { name: "a line that is not JSON", lines: ['{"type":'], end: failed("session-lost") },
    { name: "a line that is not an object", lines: ["3"], end: failed("session-lost") },
    {
      name: "a piece of text without its text",
      lines: [
        {
          type: "stream_event",
          event: { type: "content_block_delta", delta: { type: "text_delta" } },
        },
      ],
      end: failed("session-lost"),
    },
    {
      name: "a refusal seen only in a line of the program",
      lines: [{ type: "system", subtype: "model_refusal_no_fallback" }, errorResult()],
      end: failed("refused"),
    },
    {
      name: "out of room seen only in an error of its own",
      lines: [ownError("max_output_tokens", "API Error: too long"), errorResult()],
      end: failed("cut-short"),
    },
    {
      name: "a conversation that is too long for Claude",
      lines: [errorResult("model_context_window_exceeded")],
      end: failed("cut-short"),
    },
    {
      name: "an event without its content",
      lines: [{ type: "stream_event" }],
      end: failed("session-lost"),
    },
    {
      name: "a message that starts without saying whose it is",
      lines: [{ type: "stream_event", event: { type: "message_start" } }],
      end: failed("session-lost"),
    },
    {
      name: "a whole message without its content",
      lines: [{ type: "assistant" }],
      end: failed("session-lost"),
    },
    {
      name: "a result without its facts",
      lines: [{ type: "result" }],
      end: failed("session-lost"),
    },
  ])("$name", ({ lines, end }) => {
    expect(readSession([...upToHel, ...lines])).toMatchObject({ text: "Hel", end });
  });

  it("a normal end without text of its own", () => {
    const session = [openingReport(), messageStart(), resultLine()];
    expect(readSession(session).end).toEqual(failed("empty-reply"));
  });

  it("not signed in: the program's words are not a reply", () => {
    const session = [
      openingReport(),
      ownError("authentication_failed", "Not logged in"),
      errorResult(),
    ];
    expect(readSession(session)).toMatchObject({ text: "", end: failed("claude-error") });
  });

  it("the program goes on by itself after running out of room: one complete reply", () => {
    const session = [
      ...upToHel,
      wholeMessage("Hel"),
      messageDelta("max_tokens"),
      ownNote("Output token limit hit. Resume."),
      messageStart(),
      piece("lo"),
      messageDelta("end_turn"),
      resultLine(),
    ];
    expect(readSession(session)).toMatchObject({ text: "Hello", end: complete });
  });
});

it("B26: the facts hold the version, the model, the usage and the kinds of added content", () => {
  const session = normalSession("Hello").map((line) => ({ ...line, account: fakeEmail }));
  const { facts } = readSession(session);
  expect(facts).toEqual({
    version: 1,
    cliVersion: "2.1.358",
    modelAnswered: "claude-opus-5-6",
    usage: {
      inputTokens: 700,
      outputTokens: 12,
      cacheReadInputTokens: 3,
      cacheCreationInputTokens: 4,
    },
    injected: ["identity-line", "billing-line", "account-email", "environment-block"].map(
      (kind) => ({ kind, tokens: null }),
    ),
  });
});

it("B26: a blank version is not kept as one", () => {
  expect(readSession([openingReport({ claude_code_version: "  " })]).facts.cliVersion).toBeNull();
});

it("B26: a session that never reported itself has no facts", () => {
  expect(readSession(["{"]).facts).toEqual({
    version: 1,
    cliVersion: null,
    modelAnswered: null,
    usage: null,
    injected: [],
  });
});

it("B3: lines are whole whatever the cut, inside an emoji or in the middle of a line", () => {
  const bytes = Buffer.from('{"a":"é😀"}\r\n{"b":1}\n\n{"c"', "utf8");
  for (let cut = 0; cut <= bytes.length; cut += 1) {
    const splitter = createLineSplitter();
    const lines = [...splitter.add(bytes.subarray(0, cut)), ...splitter.add(bytes.subarray(cut))];
    expect(lines).toEqual(['{"a":"é😀"}', '{"b":1}']);
    expect(splitter.rest()).toBe('{"c"');
  }
});
