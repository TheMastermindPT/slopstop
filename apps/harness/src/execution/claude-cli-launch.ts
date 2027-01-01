import path from "node:path";
import { environmentVariable, type ProcessVariables } from "./claude-cli-discovery.js";

/** The one model a reply may come from. */
export const requestedModel = "claude-opus-5-6";

/** The arguments of Claude's program: no tools, no settings of the person, no saved transcript. */
export function claudeArguments(systemPromptFile: string): readonly string[] {
  return [
    "-p",
    "--safe-mode",
    "--system-prompt-file",
    systemPromptFile,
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
    JSON.stringify({ switchModelsOnFlag: false }),
    "--model",
    requestedModel,
    "--effort",
    "medium",
  ];
}

/** What Windows and the person's normal sign-in need; no key, token or provider switch. */
const passedOn = [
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
] as const;

/** The whole environment of Claude's program, made from the app's own; the rest never reaches it. */
export function claudeEnvironment(app: ProcessVariables): Readonly<Record<string, string>> {
  const windows = environmentVariable(app, "SystemRoot") ?? "C:\\Windows";
  const inherited = passedOn.flatMap((name) => {
    const value = environmentVariable(app, name);
    return value === undefined ? [] : [[name, value] as const];
  });
  return {
    ...Object.fromEntries(inherited),
    PATH: `${path.win32.join(windows, "System32")};${windows}`,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: "1",
    CLAUDE_CODE_DISABLE_ADVISOR_TOOL: "1",
    ENABLE_TOOL_SEARCH: "false",
    CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
    CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
    CLAUDE_CODE_MAX_RETRIES: "0",
  };
}
