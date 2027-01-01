import { StringDecoder } from "node:string_decoder";
import { Result, Schema } from "effect";
import { requestedModel } from "./claude-cli-launch.js";
import type { ReplyAttemptEnd } from "./reply-attempt-rows.js";

/** Every code a failed reply can be stored with. */
export type ReplyFailureCode =
  | "cli-not-found"
  | "cli-not-started"
  | "cli-too-old"
  | "session-mismatch"
  | "model-mismatch"
  | "reply-too-large"
  | "refused"
  | "cut-short"
  | "empty-reply"
  | "claude-error"
  | "no-answer"
  | "too-long"
  | "session-lost"
  | "interrupted";

/** How a reply ended. */
export type ReplyOutcome =
  | Readonly<{ state: "complete" | "stopped" }>
  | Readonly<{ state: "failed"; code: ReplyFailureCode }>;

/** What the program itself can report; only the app knows that it asked for a stop. */
type ReportedEnd =
  | Readonly<{ state: "complete" }>
  | Readonly<{ state: "failed"; code: ReplyFailureCode }>;

/** What one line of the program means for the reply. */
export type SessionStep =
  | Readonly<{ kind: "alive" }>
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "over"; end: ReportedEnd }>;

type SessionFacts = ReplyAttemptEnd["endRecord"];

/** The oldest version of Claude's program that this app was tested with. */
const testedVersion = [2, 1, 356] as const;

/** The name the program gives to messages it writes itself. */
const ownModel = "<synthetic>";

/**
 * What the tested version is known to add to a request, by kind only: it does not report them,
 * and their text holds the account email.
 */
const addedContent = ["identity-line", "billing-line", "account-email", "environment-block"];

const noneSchema = Schema.Array(Schema.Unknown).check(Schema.isMaxLength(0));

// These read a program's output: fields this app does not know are normal and are ignored.
const LineSchema = Schema.Struct({ type: Schema.String, subtype: Schema.optional(Schema.String) });
const ReportSchema = Schema.Struct({
  claude_code_version: Schema.String,
  model: Schema.String,
  tools: noneSchema,
  mcp_servers: noneSchema,
  skills: noneSchema,
  slash_commands: noneSchema,
  apiKeySource: Schema.Literal("none"),
});
const StreamedSchema = Schema.Struct({
  event: Schema.Struct({
    type: Schema.String,
    message: Schema.optional(Schema.Struct({ model: Schema.String })),
    delta: Schema.optional(
      Schema.Struct({
        type: Schema.optional(Schema.String),
        text: Schema.optional(Schema.String),
        stop_reason: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
});
const MessageSchema = Schema.Struct({
  message: Schema.Struct({ model: Schema.String }),
  error: Schema.optional(Schema.NullOr(Schema.String)),
});
const CountSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const UsageSchema = Schema.Struct({
  inputTokens: CountSchema,
  outputTokens: CountSchema,
  cacheReadInputTokens: CountSchema,
  cacheCreationInputTokens: CountSchema,
});
const ResultSchema = Schema.Struct({
  is_error: Schema.Boolean,
  stop_reason: Schema.optional(Schema.NullOr(Schema.String)),
  terminal_reason: Schema.optional(Schema.NullOr(Schema.String)),
  modelUsage: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});

const alive: SessionStep = { kind: "alive" };
const over = (code: ReplyFailureCode): SessionStep => ({
  kind: "over",
  end: { state: "failed", code },
});

/** The parts of a version number, or `undefined` when it is not one. */
function versionParts(version: string): readonly number[] | undefined {
  return /^\d+\.\d+\.\d+$/.test(version) ? version.split(".").map(Number) : undefined;
}

function isTooOld(parts: readonly number[]): boolean {
  const different = testedVersion.findIndex((tested, index) => parts[index] !== tested);
  return different >= 0 && (parts[different] ?? 0) < (testedVersion[different] ?? 0);
}

/** Why an opening report is not the session that was asked for, if it is not. */
function reportProblem(line: unknown): ReplyFailureCode | undefined {
  const report = Schema.decodeUnknownResult(ReportSchema)(line);
  const version = Schema.decodeUnknownResult(ReportSchema.fields.claude_code_version)(
    fieldOf(line, "claude_code_version"),
  );
  const parts = Result.isSuccess(version) ? versionParts(version.success) : undefined;
  if (parts !== undefined && isTooOld(parts)) return "cli-too-old";
  if (parts === undefined || Result.isFailure(report)) return "session-mismatch";
  return report.success.model === requestedModel ? undefined : "model-mismatch";
}

function fieldOf(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}

function jsonOf(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

const outOfRoom: ReadonlySet<string | null | undefined> = new Set([
  "max_tokens",
  "max_output_tokens",
  "model_context_window_exceeded",
]);

/** A turn that Claude itself reports as finished; "no error" alone is not that. */
const isNormal = (result: typeof ResultSchema.Type) =>
  !result.is_error && result.stop_reason === "end_turn" && result.terminal_reason === "completed";

/** What the reasons the program gave, in any of its lines, make of a turn that did not finish. */
function abnormalCode(reasons: readonly (string | null | undefined)[]): ReplyFailureCode {
  if (reasons.includes("refusal")) return "refused";
  return reasons.some((reason) => outOfRoom.has(reason)) ? "cut-short" : "claude-error";
}

const onlyOthersAnswered = (used: Readonly<Record<string, unknown>>) =>
  Object.keys(used).length > 0 && used[requestedModel] === undefined;

/** Reads one session of Claude's program, line by line, until a line says that it is over. */
export type ClaudeSessionReader = Readonly<{
  read(line: string): SessionStep;
  facts(): SessionFacts;
}>;

export function createClaudeSessionReader(): ClaudeSessionReader {
  let cliVersion: string | null = null;
  let modelAnswered: string | null = null;
  let usage: SessionFacts["usage"] = null;
  let checked = false;
  let hasText = false;
  let lastStop: string | null | undefined;
  let lastError: string | null | undefined;

  const answeredBy = (model: string): SessionStep | undefined => {
    if (model === ownModel) return undefined;
    if (model !== requestedModel) return over("model-mismatch");
    modelAnswered = model;
    return undefined;
  };

  const readReport = (line: unknown): SessionStep => {
    const version = fieldOf(line, "claude_code_version");
    if (typeof version === "string" && version.trim() !== "") cliVersion = version;
    const problem = reportProblem(line);
    if (problem !== undefined) return over(problem);
    checked = true;
    return alive;
  };

  const readText = (text: string | undefined): SessionStep => {
    if (text === undefined) return over("session-lost");
    if (!checked) return over("session-mismatch");
    hasText ||= text !== "";
    return { kind: "text", text };
  };

  const readStreamed = (line: unknown): SessionStep => {
    const streamed = Schema.decodeUnknownResult(StreamedSchema)(line);
    if (Result.isFailure(streamed)) return over("session-lost");
    const { type, message, delta } = streamed.success.event;
    switch (type) {
      case "message_start":
        // What an earlier message ended with says nothing about this one.
        lastStop = undefined;
        lastError = undefined;
        return message === undefined ? over("session-lost") : (answeredBy(message.model) ?? alive);
      case "message_delta":
        lastStop = delta?.stop_reason ?? lastStop;
        return alive;
      case "content_block_delta":
        return delta?.type === "text_delta" ? readText(delta.text) : alive;
      default:
        return alive;
    }
  };

  const readMessage = (line: unknown): SessionStep => {
    const message = Schema.decodeUnknownResult(MessageSchema)(line);
    if (Result.isFailure(message)) return over("session-lost");
    if (message.success.message.model === ownModel) lastError = message.success.error;
    return answeredBy(message.success.message.model) ?? alive;
  };

  const normalEnd = (): SessionStep => {
    // An error or an interruption may come before the report; an answer never does.
    if (!checked) return over("session-mismatch");
    return hasText ? { kind: "over", end: { state: "complete" } } : over("empty-reply");
  };

  const readResult = (line: unknown): SessionStep => {
    const decoded = Schema.decodeUnknownResult(ResultSchema)(line);
    if (Result.isFailure(decoded)) return over("session-lost");
    const result = decoded.success;
    const used = result.modelUsage ?? {};
    const counted = Schema.decodeUnknownResult(UsageSchema)(used[requestedModel]);
    if (Result.isSuccess(counted)) usage = counted.success;
    if (onlyOthersAnswered(used)) return over("model-mismatch");
    return isNormal(result)
      ? normalEnd()
      : over(abnormalCode([result.stop_reason, lastStop, lastError]));
  };

  const readSystem = (line: unknown, subtype: string | undefined): SessionStep => {
    if (subtype === "init") return readReport(line);
    if (subtype === "model_refusal_no_fallback") lastStop = "refusal";
    // No request is ever repeated for the person, so the first repetition ends the reply.
    return subtype === "api_retry" ? over("claude-error") : alive;
  };

  return {
    read: (text) => {
      const line = jsonOf(text);
      const head = Schema.decodeUnknownResult(LineSchema)(line);
      if (Result.isFailure(head)) return over("session-lost");
      switch (head.success.type) {
        case "system":
          return readSystem(line, head.success.subtype);
        case "stream_event":
          return readStreamed(line);
        case "assistant":
          return readMessage(line);
        case "result":
          return readResult(line);
        default:
          return alive;
      }
    },
    facts: () => ({
      version: 1,
      cliVersion,
      modelAnswered,
      usage,
      injected: cliVersion === null ? [] : addedContent.map((kind) => ({ kind, tokens: null })),
    }),
  };
}

/** Cuts the program's output into lines; a character or a line may arrive in two parts. */
export function createLineSplitter() {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  return {
    add: (chunk: Uint8Array): readonly string[] => {
      const arrived = decoder.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      if (!arrived.includes("\n")) {
        rest += arrived;
        return [];
      }
      const lines = (rest + arrived).split("\n");
      rest = lines.pop() ?? "";
      return lines.map((line) => line.replace(/\r$/, "")).filter((line) => line !== "");
    },
    /** What arrived after the last whole line. */
    rest: () => rest,
  };
}
