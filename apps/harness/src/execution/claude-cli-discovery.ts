import { stat } from "node:fs/promises";
import path from "node:path";
import { Effect } from "effect";

export type ProcessVariables = Readonly<Record<string, string | undefined>>;

/**
 * Where the person's Claude program is. `unreadable` is a place that could not be looked at, so
 * the program may be there: it is never reported as missing.
 */
export type ClaudeCliSearch =
  | Readonly<{ status: "found"; executable: string }>
  | Readonly<{ status: "not-found" | "unreadable" }>;

/** A variable by name: Windows ignores the case of names, a copied environment does not. */
export function environmentVariable(
  environment: ProcessVariables,
  name: string,
): string | undefined {
  const wanted = name.toUpperCase();
  const key = Object.keys(environment).find((candidate) => candidate.toUpperCase() === wanted);
  return key === undefined ? undefined : environment[key];
}

/** A drive or share with its own root; anything else depends on the current folder. */
function isFullPath(entry: string): boolean {
  const { root } = path.win32.parse(entry);
  return root.length > 2 && /[\\/]$/.test(root);
}

const isMissing = (error: unknown) =>
  error instanceof Error && ["ENOENT", "ENOTDIR"].includes(String(Reflect.get(error, "code")));

/** What is at `candidate`, following links. */
const lookAt = (candidate: string): Effect.Effect<"program" | "nothing" | "unreadable"> =>
  Effect.tryPromise({
    try: () => stat(candidate),
    catch: (error) => (isMissing(error) ? ("nothing" as const) : ("unreadable" as const)),
  }).pipe(
    Effect.map((entry) => (entry.isFile() ? ("program" as const) : ("nothing" as const))),
    Effect.catch((seen) => Effect.succeed(seen)),
  );

/**
 * Looks for Claude's program: the person's own install, then the full entries of PATH. It never
 * looks in the current folder, never takes a script and never asks a shell.
 */
export const discoverClaudeCli = Effect.fn("discoverClaudeCli")(function* (
  environment: ProcessVariables,
): Effect.fn.Return<ClaudeCliSearch> {
  const profile = environmentVariable(environment, "USERPROFILE") ?? "";
  const folders = [
    path.win32.join(profile, ".local", "bin"),
    ...(environmentVariable(environment, "PATH") ?? "").split(";"),
  ].filter(isFullPath);
  let unreadable = false;
  for (const folder of folders) {
    const executable = path.win32.join(folder, "claude.exe");
    const seen = yield* lookAt(executable);
    if (seen === "program") return { status: "found", executable };
    unreadable ||= seen === "unreadable";
  }
  return { status: unreadable ? "unreadable" : "not-found" };
});
