import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { readOnlyClientOpenHooks } from "./conversation-writer-fixture.js";
import { projectStorageIntegrationTimeout } from "./project-storage-runtime-fixture.js";
import { conversationWorkHolds, writerClientFaults } from "./project-storage-upgrade-fixture.js";
import { projectA, type ReplyRuntime } from "./reply-runtime-fixture.js";

export const timeout = projectStorageIntegrationTimeout * 2;

/** What the state of a stored end holds besides its name. */
export const saved = { unsaved: null };

/** No fault or hold of one test reaches the next. */
export function clearFaults(): void {
  writerClientFaults.length = 0;
  conversationWorkHolds.length = 0;
  readOnlyClientOpenHooks.length = 0;
}

export const endWrites = /UPDATE conversation_reply_attempts/;
export const startWrites = /INSERT INTO conversation_reply_attempts/;

/** Makes the next writes that match answer "database is locked". */
export function failWrites(match: RegExp, times: number): void {
  for (let index = 0; index < times; index += 1)
    writerClientFaults.push({
      match,
      error: Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" }),
    });
}

/**
 * Loses the confirmation of the next write: after its commit, or instead of it. With `unseen`
 * the check that looks for it fails too.
 */
export function loseConfirmation(stage: "commit" | "committed", unseen = false): void {
  writerClientFaults.push({ match: new RegExp(`^${stage}$`), error: new Error("Injected.") });
  if (unseen)
    readOnlyClientOpenHooks.push(() => {
      throw new Error("Injected read-only open failure.");
    });
}

/**
 * Loses the confirmation of the next start, and with `unseen` also the check that looks for it. A
 * start reads twice before it writes, and only the write may fail.
 */
export function loseStartConfirmation(stage: "commit" | "committed", unseen = true): void {
  const pass = async () => undefined;
  conversationWorkHolds.push(pass, pass, async () => loseConfirmation(stage, unseen));
}

/** The next commit does not happen and its transaction cannot be closed: the writer gives up. */
export function loseWriter(): void {
  for (const stage of ["commit", "close"])
    writerClientFaults.push({ match: new RegExp(`^${stage}$`), error: new Error("Injected.") });
}

/** A Project with one message and its running reply that already said "Hel". */
export async function running(runtime: ReplyRuntime, projectId: string = projectA) {
  const target = await runtime.open(projectId);
  const message = await runtime.say(target, "Hello");
  const attempt = randomUUID();
  const index = runtime.claude.sessions.length;
  expect(await runtime.start(target, message, attempt)).toMatchObject({ status: "started" });
  const session = await runtime.claude.session(index);
  session.begin("Hel");
  expect(await runtime.text(target, attempt)).toMatchObject({ text: "Hel", end: null });
  return { target, message, attempt, session };
}
