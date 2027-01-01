import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

type Environment = Readonly<Record<string, string | undefined>>;

const holdsClaude = (folder: string) => existsSync(path.join(folder, "claude.exe"));

/**
 * The part of the environment an automated run replaces, so the app finds no Claude of the
 * person: a profile folder that nobody has, and a PATH without the folders that hold
 * `claude.exe`. The product has no switch for this. A journey may pass a profile it filled itself.
 */
export function sealedClaudeSearch(
  environment: Environment,
  profile: string = path.join(os.tmpdir(), "slopstop-sealed-profile-that-does-not-exist"),
): Readonly<{ USERPROFILE: string; PATH: string }> {
  return {
    USERPROFILE: profile,
    PATH: (environment["PATH"] ?? "")
      .split(";")
      .filter((folder) => !holdsClaude(folder))
      .join(";"),
  };
}

/** The folders where the app would look for Claude in `environment` and that hold a program. */
export function claudeProgramsIn(environment: Environment): readonly string[] {
  return [
    path.join(environment["USERPROFILE"] ?? "", ".local", "bin"),
    ...(environment["PATH"] ?? "").split(";"),
  ].filter(holdsClaude);
}
