import { randomUUID } from "node:crypto";
import {
  CanonicalDatabaseLineageIdSchema,
  type CanonicalProjectActivationResult,
  createProjectListCommand,
  createProjectReplyReadCommand,
  createProjectReplySaveCommand,
  createProjectReplyStartCommand,
  createProjectReplyStopCommand,
  decodeStrict,
  type ListedReply,
  ProjectReplyReadRequestSchema,
  ProjectReplySaveRequestSchema,
  ProjectReplyStartRequestSchema,
  ProjectStorageCreateRequestSchema,
  RuntimeDatabaseLineageIdSchema,
  StorageGenerationIdSchema,
  StorageIdSchema,
} from "@slopstop/protocol";
import { Effect, Exit, Scope } from "effect";
import { expect } from "vitest";
import type { ConversationStorageFailure } from "../../src/conversation/conversation-errors.js";
import { type ClaudeProcess, ClaudeUnavailable } from "../../src/execution/claude-cli-process.js";
import type { ClaudeProcessEvent } from "../../src/execution/claude-session.js";
import type { ReplyOwner, ReplyOwnerDependencies } from "../../src/execution/reply-contract.js";
import { createReplyOwner } from "../../src/execution/reply-owner.js";
import { interruptedResult, messageStart, openingReport, piece } from "./claude-session-lines.js";
import { openReadOnlyClient } from "./conversation-writer-fixture.js";
import {
  activeTarget,
  type ConversationTarget,
  metadata,
  runThenCleanUp,
  startComposedConversationRuntime,
} from "./project-conversation-runtime-fixture.js";
import {
  createRequest,
  createTemporaryApplicationRoot,
  createUpgradeStorageOwner,
} from "./project-storage-runtime-fixture.js";

export const projectA = createRequest.projectId;
export const projectB = "00000000-0000-4000-8000-0000000000f2";

/** One session of a program that only does what the test tells it. */
function scriptedSession(systemPrompt: string, stubborn: () => boolean) {
  const sent: string[] = [];
  let listener: (event: ClaudeProcessEvent) => void = () => undefined;
  const say = (...lines: readonly object[]) => {
    for (const line of lines)
      listener({ kind: "output", chunk: Buffer.from(`${JSON.stringify(line)}\n`, "utf8") });
  };
  const session = {
    systemPrompt,
    sent,
    say,
    /** Its opening report and the beginning of an answer. */
    begin: (text: string) => say(openingReport(), messageStart(), piece(text)),
    close: () => listener({ kind: "closed" }),
    /** The text of the whole conversation it was asked about. */
    asked: () =>
      JSON.parse(String(JSON.parse(sent[0] ?? "").message.content[0].text.split("\n")[1])),
    ended: false,
  };
  const process: ClaudeProcess = {
    listen: (listen) => {
      listener = listen;
    },
    send: (line) =>
      Effect.sync(() => {
        sent.push(line);
        if (line.includes("interrupt") && !stubborn()) setImmediate(() => say(interruptedResult));
      }),
    terminate: Effect.void,
    letGo: Effect.void,
  };
  return { session, process };
}
type ScriptedSession = ReturnType<typeof scriptedSession>["session"];

/** Claude's place for a whole runtime: every session it was asked for, and how it behaves. */
function scriptedClaude() {
  const sessions: ScriptedSession[] = [];
  const claude = {
    sessions,
    stubborn: false,
    unavailable: undefined as ClaudeUnavailable["code"] | undefined,
    /** While it waits, no session is opened: as a search of the program on a slow drive. */
    opening: undefined as (() => Promise<void>) | undefined,
    /** While it waits, a program is being started, which nothing can interrupt. */
    starting: undefined as (() => Promise<void>) | undefined,
    /** What follows the end of a program: a clean-up that can take long, or fail. */
    cleanUp: undefined as (() => Promise<void>) | undefined,
    /** A real program in the place of the scripted sessions. */
    program: undefined as ReplyOwnerDependencies["openSession"] | undefined,
    /** The answer to a switch whose target cannot be opened. */
    refusedTarget: undefined as CanonicalProjectActivationResult | undefined,
    /** Fails the next readings of the Project's name. */
    nameFailures: [] as ConversationStorageFailure[],
    logged: [] as unknown[],
    /** The session number `index`, once it exists. */
    session: async (index = sessions.length): Promise<ScriptedSession> => {
      await eventually(() => (sessions[index]?.sent.length ?? 0) > 0);
      const session = sessions[index];
      if (session === undefined) throw new Error(`No session ${index}.`);
      return session;
    },
  };
  const owner = (scope: Scope.Scope): ReplyOwner =>
    createReplyOwner({
      scope,
      openReadOnlyClient,
      now: () => new Date().toISOString(),
      log: { info: (...line) => void claude.logged.push(line) },
      projectName: () =>
        Effect.suspend(() => {
          const failure = claude.nameFailures.shift();
          return failure === undefined ? Effect.succeed("shop") : Effect.fail(failure);
        }),
      openSession: (systemPrompt) =>
        claude.program?.(systemPrompt) ??
        Effect.promise(async () => claude.opening?.()).pipe(
          Effect.andThen(scriptedOpening(systemPrompt)),
        ),
    });
  const scriptedOpening = (systemPrompt: string) =>
    Effect.acquireRelease(
      Effect.suspend(() => {
        if (claude.unavailable !== undefined)
          return Effect.fail(new ClaudeUnavailable({ code: claude.unavailable }));
        const opened = scriptedSession(systemPrompt, () => claude.stubborn);
        sessions.push(opened.session);
        return Effect.as(
          Effect.promise(async () => claude.starting?.()),
          opened,
        );
      }),
      ({ session }) =>
        Effect.promise(async () => {
          session.ended = true;
          await claude.cleanUp?.();
        }),
    ).pipe(Effect.map(({ process }) => process));
  return { claude, owner };
}

/** Waits for a condition, for at most five seconds. */
export async function eventually(check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = performance.now() + 5000;
  while (!(await check())) {
    if (performance.now() > deadline) throw new Error("The condition never came true.");
    await Effect.runPromise(Effect.sleep(5));
  }
}

/** The value of `answer`, or "no answer" when it does not come in five seconds. */
export const soon = <Value>(answer: Promise<Value>): Promise<Value | "no answer"> =>
  Effect.runPromise(
    Effect.promise(() => answer).pipe(
      Effect.timeoutOrElse({
        duration: 5000,
        orElse: () => Effect.succeed("no answer" as const),
      }),
    ),
  );

async function createProjects(root: string) {
  for (const [index, projectId] of [projectA, projectB].entries()) {
    const creator = createUpgradeStorageOwner(
      root,
      index === 0
        ? {}
        : {
            identity: {
              storageId: decodeStrict(StorageIdSchema, randomUUID()),
              locationId: randomUUID(),
              generationId: decodeStrict(StorageGenerationIdSchema, randomUUID()),
              canonicalDatabaseLineageId: decodeStrict(
                CanonicalDatabaseLineageIdSchema,
                randomUUID(),
              ),
              runtimeDatabaseLineageId: decodeStrict(RuntimeDatabaseLineageIdSchema, randomUUID()),
            },
          },
    );
    try {
      expect(
        await creator.owner.create(
          decodeStrict(ProjectStorageCreateRequestSchema, {
            projectId,
            createRequestId: `00000000-0000-4000-8000-0000000000e${index}`,
          }),
        ),
      ).toMatchObject({ status: "ready", result: { status: "created" } });
    } finally {
      await creator.owner.stop();
    }
  }
}

type Payload = Readonly<Record<string, unknown>>;

/** One harness over `root`: its Project, conversation and reply requests. */
function startReplyRuntime(root: string) {
  const { claude, owner } = scriptedClaude();
  const scope = Effect.runSync(Scope.make());
  const runtime = startComposedConversationRuntime(
    root,
    owner(scope),
    async () => claude.refusedTarget,
  );
  const payload = async (command: Parameters<typeof runtime.send>[0]): Promise<Payload> => {
    const answer = await runtime.send(command);
    return { ...Object(answer.payload) };
  };
  const open = async (projectId: string): Promise<ConversationTarget> => {
    const { activationId } = await activeTarget(runtime, projectId);
    return { projectId, activationId };
  };
  const requests = {
    start: (target: ConversationTarget, conversationMessageId: string, attemptId: string) =>
      payload(
        createProjectReplyStartCommand(
          metadata(),
          decodeStrict(ProjectReplyStartRequestSchema, {
            projectId: target.projectId,
            activationId: target.activationId,
            attemptId,
            conversationMessageId,
          }),
        ),
      ),
    text: (target: ConversationTarget, attemptId: string, position = 0) =>
      payload(
        createProjectReplyReadCommand(
          metadata(),
          decodeStrict(ProjectReplyReadRequestSchema, {
            ...target,
            kind: "text",
            attemptId,
            position,
          }),
        ),
      ),
    projects: () => payload(createProjectListCommand(metadata())),
    list: (target: ConversationTarget) =>
      payload(
        createProjectReplyReadCommand(
          metadata(),
          decodeStrict(ProjectReplyReadRequestSchema, { ...target, kind: "list", after: null }),
        ),
      ),
    stopReply: (target: ConversationTarget, attemptId: string) =>
      payload(
        createProjectReplyStopCommand(
          metadata(),
          decodeStrict(ProjectReplySaveRequestSchema, { ...target, attemptId }),
        ),
      ),
    saveReply: (target: ConversationTarget, attemptId: string) =>
      payload(
        createProjectReplySaveCommand(
          metadata(),
          decodeStrict(ProjectReplySaveRequestSchema, { ...target, attemptId }),
        ),
      ),
  };
  return {
    ...runtime,
    ...requests,
    claude,
    open,
    /** Saves one message and answers its id. */
    say: async (target: ConversationTarget, text: string, expectedRevision = 0) => {
      const saved = await runtime.save(target, { saveId: randomUUID(), expectedRevision, text });
      expect(saved.payload).toMatchObject({ status: "saved" });
      return String(Reflect.get(Object(saved.payload), "conversationMessageId"));
    },
    /** The stored and held replies, each as its text and state. */
    replies: async (target: ConversationTarget) => {
      const answer = await requests.list(target);
      expect(answer).toMatchObject({ status: "replies", more: false });
      return (answer["replies"] as readonly ListedReply[]).map(({ text, state }) => ({
        text,
        ...state,
      }));
    },
    /** The end of a reply, read from `position` until it comes. */
    ending: async (target: ConversationTarget, attemptId: string) => {
      let text = "";
      while (true) {
        const answer = await requests.text(target, attemptId, text.length);
        if (answer["status"] !== "text") return answer;
        text = text.slice(0, Number(answer["position"])) + String(answer["text"]);
        if (answer["end"] !== null) return { text, end: answer["end"] };
      }
    },
    switchProject: async (from: ConversationTarget, projectId: string) => {
      const answer = await runtime.switchTo(from, projectId);
      const target: unknown = Reflect.get(Object(answer.payload), "target");
      return {
        answer: answer.payload,
        target: {
          projectId,
          activationId: String(Reflect.get(Object(target), "activationId")),
        },
      };
    },
    stop: async () => {
      await runtime.stop();
      await Effect.runPromise(Scope.close(scope, Exit.void));
    },
    /** The harness is gone without a word: replies end with it, and nothing is stored. */
    scope,
  };
}
export type ReplyRuntime = ReturnType<typeof startReplyRuntime>;

/** Runs `body` on a root with two Projects and a harness over it. */
export async function inReplyRuntime(
  body: (runtime: ReplyRuntime, root: string) => Promise<void>,
): Promise<void> {
  const root = await createTemporaryApplicationRoot();
  await createProjects(root);
  const runtime = startReplyRuntime(root);
  await runThenCleanUp(() => body(runtime, root), runtime.stop);
}

/** Runs `body` with a new harness over the same root, after the first one stopped. */
export async function inNextRuntime(
  root: string,
  body: (runtime: ReplyRuntime) => Promise<void>,
): Promise<void> {
  const runtime = startReplyRuntime(root);
  await runThenCleanUp(() => body(runtime), runtime.stop);
}
