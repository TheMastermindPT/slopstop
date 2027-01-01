import { expect, it } from "vitest";
import { claudeArguments, claudeEnvironment } from "./claude-cli-launch.js";

it("B11: Claude's program gets exactly the agreed arguments", () => {
  expect(claudeArguments("C:\\data\\system-prompt.txt")).toEqual([
    "-p",
    "--safe-mode",
    "--system-prompt-file",
    "C:\\data\\system-prompt.txt",
    "--tools",
    "",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--settings",
    '{"switchModelsOnFlag":false}',
    "--model",
    "claude-opus-5-6",
    "--effort",
    "medium",
  ]);
});

const fixedValues = {
  PATH: "D:\\Windows\\System32;D:\\Windows",
  DISABLE_AUTOUPDATER: "1",
  CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: "1",
  CLAUDE_CODE_DISABLE_ADVISOR_TOOL: "1",
  ENABLE_TOOL_SEARCH: "false",
  CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
  CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
  CLAUDE_CODE_MAX_RETRIES: "0",
};

const passedOn = Object.fromEntries(
  [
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
  ].map((name) => [name, `value of ${name}`]),
);

it("B11: the environment is the fixed values and the allowed variables, nothing else", () => {
  const app = {
    ...passedOn,
    SystemRoot: "D:\\Windows",
    Path: "C:\\somewhere\\else",
    ANTHROPIC_API_KEY: "secret",
    ANTHROPIC_AUTH_TOKEN: "secret",
    CLAUDE_CODE_OAUTH_TOKEN: "secret",
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_MAX_RETRIES: "9",
    MADE_UP: "value",
  };
  expect(claudeEnvironment(app)).toEqual({
    ...fixedValues,
    ...passedOn,
    SystemRoot: "D:\\Windows",
  });
});

it("B11: a variable the app does not have is not made up, and its case does not matter", () => {
  expect(claudeEnvironment({ SYSTEMROOT: "D:\\Windows", appdata: "C:\\data" })).toEqual({
    ...fixedValues,
    SystemRoot: "D:\\Windows",
    APPDATA: "C:\\data",
  });
});
