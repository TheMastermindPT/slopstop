import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { afterEach, expect, it } from "vitest";
import { discoverClaudeCli } from "../../src/execution/claude-cli-discovery.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function emptyRoot() {
  const root = await mkdtemp(path.join(tmpdir(), "slopstop-claude-search-"));
  roots.push(root);
  return root;
}

async function program(...segments: readonly string[]) {
  const file = path.join(...segments);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "not a real program");
  return file;
}

const search = (environment: Readonly<Record<string, string | undefined>>) =>
  Effect.runPromise(discoverClaudeCli(environment));

it("D22: the search of Claude's program finds nothing in this test environment", async () => {
  expect(await search(process.env)).toEqual({ status: "not-found" });
});

/** The search knows only Windows paths. */
const onWindows = it.runIf(process.platform === "win32");

onWindows("D22: Git is still found under Program Files in this test environment", () => {
  const programFiles = process.env["ProgramFiles"] ?? "C:/Program Files";
  expect(existsSync(path.join(programFiles, "Git/cmd/git.exe"))).toBe(true);
});

onWindows(
  "B13: the person's own install comes first, then the absolute entries of PATH",
  async () => {
    const root = await emptyRoot();
    const profile = path.join(root, "profile");
    const onPath = await program(root, "tools", "claude.exe");
    const environment = {
      USERPROFILE: profile,
      Path: `.;relative;\\rooted;${path.dirname(onPath)}`,
    };
    expect(await search(environment)).toEqual({ status: "found", executable: onPath });
    const own = await program(profile, ".local", "bin", "claude.exe");
    expect(await search(environment)).toEqual({ status: "found", executable: own });
  },
);

it("B13: a .cmd file, a folder and a program in the current folder are never taken", async () => {
  const root = await emptyRoot();
  await program(root, "scripts", "claude.cmd");
  await mkdir(path.join(root, "folder", "claude.exe"), { recursive: true });
  const PATH = ["scripts", "folder"].map((name) => path.join(root, name)).join(";");
  expect(await search({ USERPROFILE: path.join(root, "profile"), PATH })).toEqual({
    status: "not-found",
  });
});

onWindows("B13: a link to a folder that holds the real program is followed", async () => {
  const root = await emptyRoot();
  await program(root, "versions", "claude.exe");
  await symlink(path.join(root, "versions"), path.join(root, "current"), "junction");
  expect(await search({ PATH: path.join(root, "current") })).toEqual({
    status: "found",
    executable: path.join(root, "current", "claude.exe"),
  });
});

onWindows("B13: a program that cannot be looked at is not called missing", async () => {
  // A NUL character is refused by the file system call itself, never as "not there".
  expect(await search({ PATH: "C:\\bad\0entry" })).toEqual({ status: "unreadable" });
});

onWindows(
  "B13: a place that depends on the current folder or drive is never looked at",
  async () => {
    // Looking at any of these would answer "unreadable", as above.
    const PATH = ["bad\0entry", ".\\bad\0entry", "\\bad\0entry", "C:bad\0entry"].join(";");
    expect(await search({ PATH })).toEqual({ status: "not-found" });
  },
);
