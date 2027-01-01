import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** A profile folder that nobody has: no Claude program in it and no sign-in of a person. */
const madeUpProfile = path.join(tmpdir(), "slopstop-sealed-profile-that-does-not-exist");

/**
 * Takes the person's Claude out of this process and of every process it starts: a made-up
 * profile folder, and a PATH without the folders that hold `claude.exe`. A Vitest configuration
 * calls it while it loads, before any worker or test exists.
 */
export function sealClaudeSearch(environment: NodeJS.ProcessEnv = process.env): void {
  environment["USERPROFILE"] = madeUpProfile;
  environment["PATH"] = (environment["PATH"] ?? "")
    .split(";")
    .filter((folder) => !existsSync(path.join(folder, "claude.exe")))
    .join(";");
}
