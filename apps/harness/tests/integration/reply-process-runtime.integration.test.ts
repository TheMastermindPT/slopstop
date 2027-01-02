import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createProjectReplyReadCommand,
  createProjectReplyStartCommand,
  decodeStrict,
  ProjectReplyReadRequestSchema,
  ProjectReplyStartRequestSchema,
} from "@slopstop/protocol";
import { Effect } from "effect";
import { afterEach, expect, it } from "vitest";
import { openInstalledClaude } from "../../src/execution/claude-cli-process.js";
import {
  activeTarget,
  metadata,
  runThenCleanUp,
  startConversationProcessRuntime,
} from "./project-conversation-runtime-fixture.js";
import {
  createRequest,
  createTemporaryApplicationRoot,
} from "./project-storage-runtime-fixture.js";
import { createCurrentProject } from "./project-storage-upgrade-recovery-fixture.js";
import { attemptRows } from "./reply-attempt-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

it("B13, D22: the real harness of a test finds no Claude, and the reply says so", async () => {
  const root = await createTemporaryApplicationRoot();
  await createCurrentProject({ root });
  const runtime = await startConversationProcessRuntime(root);
  await runThenCleanUp(async () => {
    const { projectId, activationId } = await activeTarget(runtime, createRequest.projectId);
    const target = { projectId, activationId };
    const saved = await runtime.save(target, {
      saveId: randomUUID(),
      expectedRevision: 0,
      text: "Hello",
    });
    const attemptId = randomUUID();
    const started = await runtime.send(
      createProjectReplyStartCommand(
        metadata(),
        decodeStrict(ProjectReplyStartRequestSchema, {
          ...target,
          attemptId,
          conversationMessageId: Reflect.get(Object(saved.payload), "conversationMessageId"),
        }),
      ),
    );
    expect(started).toMatchObject({
      event: "project.reply.start.result",
      payload: { status: "started", olderOmitted: false },
    });
    const ended = await runtime.send(
      createProjectReplyReadCommand(
        metadata(),
        decodeStrict(ProjectReplyReadRequestSchema, {
          ...target,
          kind: "text",
          attemptId,
          position: 0,
        }),
      ),
    );
    expect(ended.payload).toMatchObject({
      text: "",
      end: { state: "failed", code: "cli-not-found", unsaved: null },
    });
    expect(attemptRows(root)).toMatchObject([{ state: "failed", failure_code: "cli-not-found" }]);
    // Nothing of a session is prepared for a program that is not there.
    expect(await readdir(root)).not.toContain("claude");
  }, runtime.stop);
});

/** The search of the program knows only Windows paths. */
const onWindows = it.runIf(process.platform === "win32");

onWindows("B13: a place that cannot be looked at is not a missing program", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "slopstop-claude-installed-"));
  roots.push(root);
  // A NUL character is refused by the file system call itself, never as "not there".
  const environment = { USERPROFILE: root, PATH: "C:\\bad\0entry" };
  const open = openInstalledClaude({ environment, storageRoot: root });
  expect(await Effect.runPromise(Effect.scoped(Effect.flip(open("prompt"))))).toMatchObject({
    _tag: "ClaudeUnavailable",
    code: "cli-not-started",
  });
});

onWindows("B13: a program that is found but is no program could not be started", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "slopstop-claude-installed-"));
  roots.push(root);
  const bin = path.join(root, ".local", "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, "claude.exe"), "not a program");
  const open = openInstalledClaude({ environment: { USERPROFILE: root }, storageRoot: root });
  expect(await Effect.runPromise(Effect.scoped(Effect.flip(open("prompt"))))).toMatchObject({
    _tag: "ClaudeUnavailable",
    code: "cli-not-started",
  });
});
