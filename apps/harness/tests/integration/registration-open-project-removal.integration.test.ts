import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { globSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  type CanonicalProjectActivationResult,
  createHandshakeCommand,
  createProjectActivateCommand,
  createProjectConversationReadCommand,
  createProjectConversationSaveCommand,
  createProjectListCommand,
  createProjectRegistrationCommand,
  createProjectSwitchCommand,
  decodeStrict,
  ProjectConversationReadRequestSchema,
  ProjectConversationSaveRequestSchema,
  type ProjectId,
  ProjectListResultSchema,
} from "@slopstop/protocol";
import { Deferred, Effect } from "effect";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type {
  ActiveProjectCoordinatorDependencies,
  ActiveProjectCoordinatorWithHeld,
} from "../../src/active-project-coordinator.js";
import { startHarnessRuntime } from "../../src/index.js";
import { createNodeActiveProjectCoordinator } from "../../src/node-active-project-coordinator.js";
import { startHarnessProcessRuntime } from "../../src/process-bootstrap.js";
import { createListRemoval, withListRemoval } from "../../src/registration/list-visibility.js";
import { listRegisteredProjects } from "../../src/registration/project-listing.js";
import type { ProjectRegistrationFlow } from "../../src/registration/project-registration-flow.js";
import {
  type ApplicationDatabaseAuthority,
  createApplicationDatabaseAuthority,
} from "../../src/storage/application-database-authority.js";
import {
  CanonicalWriterLeaseError,
  createNodeCanonicalWriterLeaseFactory,
} from "../../src/storage/canonical-writer-lease.js";
import type { LocalLibsqlTransaction } from "../../src/storage/local-libsql-worker-client.js";
import { createNodeProjectStorageDependencies } from "../../src/storage/project-storage-node-adapters.js";
import { createProjectStorageOwner } from "../../src/storage/project-storage-store.js";
import { fixture } from "./active-project-coordinator-fixture.js";
import { TestTransport } from "./harness-test-transport.js";
import { switchRuntimeOptions } from "./project-storage-create-fixture.js";
import { checkedInMigrationRoot, silentHarnessLogger } from "./project-storage-runtime-fixture.js";
import { registerFolder, registrationSession } from "./registration-flow-fixture.js";
import { installedGit } from "./registration-git-fixture.js";
import { renameWhenReleased } from "./rename-when-released.js";
import { missing94 } from "./trace-94.js";

const windows = process.platform === "win32";
const removeFolder = (root: string) =>
  rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });

/** One installation with "chess" and "beta" registered; each test starts from it again. */
const template = { root: "", chess: "", beta: "" };
const stops: Array<() => Promise<unknown>> = [];

beforeAll(async () => {
  if (!windows) return;
  template.root = await mkdtemp(path.join(tmpdir(), "slopstop-open-removal-"));
  const folder = (name: string) => path.join(template.root, name);
  for (const name of ["chess", "beta"])
    execFileSync(installedGit, ["init", "--quiet", folder(name)]);
  const session = await registrationSession({ root: template.root });
  for (const name of ["chess", "beta"] as const) {
    const { registered } = await registerFolder(session, folder(name));
    if (registered.status !== "registered") throw missing94("Registration missing", registered);
    template[name] = registered.projectId;
  }
  await session.dispose();
  const at = (name: string) => path.join(template.root, name);
  await cp(at("installation"), at("pristine"), { recursive: true });
}, 60_000);

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});
afterAll(async () => {
  if (template.root !== "") await removeFolder(template.root);
});

/** The registered Project ids, read from the template once it exists. */
const ids = () => ({ chess: template.chess as ProjectId, beta: template.beta as ProjectId });

/** The installation as it was after both were registered, in the same place: it stores its path. */
async function installation() {
  const { root } = template;
  await removeFolder(path.join(root, "installation"));
  await cp(path.join(root, "pristine"), path.join(root, "installation"), { recursive: true });
  return root;
}

const applicationDatabase = (root: string) => path.join(root, "installation", "application.db");

/** The one file of `projectId`'s Storage that matches `name`. */
function storageFile(root: string, projectId: ProjectId, name: string): string {
  const folder = path.join(root, "installation", "projects", projectId);
  const [found, ...others] = globSync(`**/${name}`, { cwd: folder });
  if (found === undefined || others.length > 0) throw new Error(`Not one ${name} in the Storage.`);
  return path.join(folder, found);
}

/** Another process that holds a database: its writes wait, or answer busy, until `release`. */
function hold(databasePath: string) {
  const database = new DatabaseSync(databasePath);
  database.exec("BEGIN EXCLUSIVE");
  const release = () => {
    if (!database.isOpen) return;
    database.exec("COMMIT");
    database.close();
  };
  // A test that fails first must not leave it held.
  stops.push(async () => release());
  return release;
}

let sequence = 100;
const metadata = () => ({
  messageId: `00000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}`,
  sentAt: "2026-12-31T12:00:00.000Z",
});

/** A transport that answers each command with the payload of the event it caused. */
class Wire extends TestTransport {
  /** The events in the order they were sent. */
  readonly events: string[] = [];
  readonly #waiting = new Map<string, (event: string, payload: unknown) => void>();

  override send(message: unknown): void {
    super.send(message);
    const value = Object(message);
    this.events.push(String(value.event));
    this.#waiting.get(value.causationId)?.(value.event, value.payload);
  }

  ask(command: Readonly<{ messageId: string }>): Promise<unknown> {
    const answered = Deferred.makeUnsafe<unknown>();
    this.#waiting.set(command.messageId, (_event, payload) =>
      Deferred.doneUnsafe(answered, Effect.succeed(payload)),
    );
    this.emit(command);
    return Effect.runPromise(Deferred.await(answered));
  }
}

type Opened = Extract<CanonicalProjectActivationResult, { status: "active" }>;
type Target = Readonly<{ projectId: ProjectId; activationId: string }>;

function commands(wire: Wire) {
  const activate = (projectId: ProjectId) =>
    wire.ask(createProjectActivateCommand(metadata(), { projectId }));
  return {
    wire,
    activate,
    /** Opens a Project and answers what a save or a switch needs of it. */
    open: async (projectId: ProjectId) => {
      const opened = (await activate(projectId)) as Opened;
      expect(opened).toMatchObject({ status: "active" });
      return { projectId, activationId: opened.activationId, access: opened.access };
    },
    remove: (projectId: ProjectId, closeFirst?: true) =>
      wire.ask(
        createProjectRegistrationCommand(metadata(), {
          step: "remove-from-list",
          projectId,
          ...(closeFirst === undefined ? {} : { closeFirst }),
        }),
      ),
    save: ({ projectId, activationId }: Target, text: string) =>
      wire.ask(
        createProjectConversationSaveCommand(
          metadata(),
          decodeStrict(ProjectConversationSaveRequestSchema, {
            projectId,
            activationId,
            saveId: randomUUID(),
            expectedRevision: 0,
            text,
          }),
        ),
      ),
    read: ({ projectId, activationId }: Target) =>
      wire.ask(
        createProjectConversationReadCommand(
          metadata(),
          decodeStrict(ProjectConversationReadRequestSchema, {
            projectId,
            activationId,
            after: null,
          }),
        ),
      ),
    switchTo: (from: Opened["activationId"], source: ProjectId, to: ProjectId) =>
      wire.ask(
        createProjectSwitchCommand(metadata(), {
          from: { projectId: source, activationId: from },
          to: { projectId: to },
        }),
      ),
  };
}

/** The whole harness process over `root`, as the desktop starts it. */
async function processApp(root: string) {
  const wire = new Wire();
  const stop = await startHarnessProcessRuntime({
    logger: silentHarnessLogger,
    bootstrap: {
      kind: "harness.connect",
      applicationStorageRootUrl: pathToFileURL(path.join(root, "installation")).href,
      migrationResourcesRootUrl: pathToFileURL(checkedInMigrationRoot).href,
    },
    transport: wire,
  });
  stops.push(stop);
  await wire.ask(createHandshakeCommand(metadata(), "0.0.0"));
  const listed = async () => listedIds(await wire.ask(createProjectListCommand(metadata())));
  return { ...commands(wire), listed, stop };
}

function listedIds(answer: unknown): readonly ProjectId[] {
  const result = decodeStrict(ProjectListResultSchema, answer);
  if (result.status !== "listed") throw new Error(`List unavailable: ${result.status}`);
  return result.projects.map((project) => project.projectId);
}

type Held = Parameters<Parameters<ActiveProjectCoordinatorWithHeld["withHeldProject"]>[0]>[0];
type Hooks = Readonly<{
  /** Runs inside the removal's turn, just before and just after the Project is closed. */
  beforeClose?: () => unknown;
  afterClose?: () => unknown;
  /** Receives what the removal was given to work with. */
  given?: (held: Held) => void;
  /** Runs as an opening starts, before it takes anything. */
  validateTarget?: ActiveProjectCoordinatorDependencies["validateTarget"];
  /** Wraps the database the removal uses. */
  database?: (real: ApplicationDatabaseAuthority) => ApplicationDatabaseAuthority;
  /** Replaces the real coordinator by one with controllable parts. */
  coordinator?: ActiveProjectCoordinatorWithHeld;
}>;

const unusedFlow: ProjectRegistrationFlow = {
  handle: () => Effect.die(new Error("Only Remove from list is exercised here.")),
};

/** The same parts as the process, composed here so that a test can act inside the removal. */
function composedApp(root: string, hooks: Hooks = {}) {
  const roots = {
    applicationStorageRoot: path.join(root, "installation"),
    migrationResourcesRoot: checkedInMigrationRoot,
  };
  const authority = createApplicationDatabaseAuthority(roots);
  const options = { ...roots, applicationDatabase: authority };
  const storage = createProjectStorageOwner(
    createNodeProjectStorageDependencies({ ...options, applicationVersion: "0.0.0" }),
  );
  const owner =
    hooks.coordinator ??
    createNodeActiveProjectCoordinator({
      storage,
      ...(hooks.validateTarget === undefined ? {} : { validateTarget: hooks.validateTarget }),
    });
  const wire = new Wire();
  const stop = startHarnessRuntime({
    ...switchRuntimeOptions(owner, wire),
    projectRegistration: withListRemoval(
      unusedFlow,
      createListRemoval({
        options: {
          ...roots,
          applicationDatabase: hooks.database === undefined ? authority : hooks.database(authority),
        },
        withHeldProject: (operation) =>
          owner.withHeldProject((held) => {
            hooks.given?.(held);
            if (held === undefined) return operation(undefined);
            return operation({
              ...held,
              release: async () => {
                await hooks.beforeClose?.();
                const released = await held.release();
                await hooks.afterClose?.();
                return released;
              },
            });
          }),
      }),
    ),
  });
  const listed = async () =>
    listedIds(
      await listRegisteredProjects(
        { ...options, applicationVersion: "0.0.0" },
        new AbortController().signal,
      ),
    );
  stops.push(async () => {
    await stop();
    await owner.stop();
    await storage.stop();
    await authority.stop();
  });
  return { ...commands(wire), listed };
}

/** Adds the folder of `name` again, through the whole registration flow. */
async function addAgain(root: string, name: "chess" | "beta") {
  const session = await registrationSession({ root });
  try {
    const git = await session.approveGit();
    return (await session.prepareFolder(path.join(template.root, name), git)).result;
  } finally {
    await session.dispose();
  }
}

describe.runIf(windows)("removing the open Project", () => {
  it("B13: closes it and takes it out; added again, it opens read-write", async () => {
    const { chess, beta } = ids();
    const root = await installation();
    const app = await processApp(root);
    expect(await app.open(chess)).toMatchObject({ access: "read-write" });
    expect(await app.remove(chess, true)).toEqual({
      status: "removed",
      projectId: chess,
      closed: true,
    });
    expect(await app.listed()).toEqual([beta]);
    await app.stop();
    expect(await addAgain(root, "chess")).toMatchObject({
      status: "restored-to-list",
      projectId: chess,
    });
    const again = await processApp(root);
    expect(await again.open(chess)).toMatchObject({ access: "read-write" });
  });

  it("B13: still lists it at the moment its Writer is released", async () => {
    const { chess, beta } = ids();
    const root = await installation();
    const seen: Array<Readonly<{ listed: readonly ProjectId[]; lease: string }>> = [];
    const app = composedApp(root, {
      afterClose: async () => {
        const lease = await createNodeCanonicalWriterLeaseFactory().acquire(leasePath(root, chess));
        seen.push({ listed: await app.listed(), lease: lease.status });
        if (lease.status === "acquired") await lease.lease.release();
      },
    });
    await app.open(chess);
    expect(await app.remove(chess, true)).toMatchObject({ status: "removed", closed: true });
    expect(seen).toEqual([{ listed: expect.arrayContaining([chess, beta]), lease: "acquired" }]);
    expect(await app.listed()).toEqual([beta]);
  });

  it("B13: closes a Project open read-only and leaves the other process its Writer", async () => {
    const { chess, beta } = ids();
    const root = await installation();
    const other = await createNodeCanonicalWriterLeaseFactory().acquire(leasePath(root, chess));
    if (other.status !== "acquired") throw new Error(`No Writer: ${other.status}`);
    try {
      const app = await processApp(root);
      expect(await app.open(chess)).toMatchObject({ access: "read-only" });
      expect(await app.remove(chess, true)).toEqual({
        status: "removed",
        projectId: chess,
        closed: true,
      });
      expect(await app.listed()).toEqual([beta]);
      const third = await createNodeCanonicalWriterLeaseFactory().acquire(leasePath(root, chess));
      expect(third.status).toBe("contended");
    } finally {
      await other.lease.release();
    }
  });

  it("B13: refuses without the consent and closes nothing", async () => {
    const { chess } = ids();
    const app = await processApp(await installation());
    const opened = await app.open(chess);
    expect(await app.remove(chess)).toEqual({ status: "rejected", code: "PROJECT_ACTIVE" });
    expect(await app.listed()).toContain(chess);
    expect(await app.save(opened, "still open")).toMatchObject({ status: "saved" });
    expect(await app.remove(chess, true)).toMatchObject({ status: "removed", closed: true });
  });

  it("B13: says nothing about closing when the Project is not held", async () => {
    const { chess, beta } = ids();
    const app = await processApp(await installation());
    expect(await app.remove(chess, true)).toEqual({ status: "removed", projectId: chess });
    expect(await app.listed()).toEqual([beta]);
    await app.open(beta);
    expect(await app.remove(beta, true)).toEqual({
      status: "removed",
      projectId: beta,
      closed: true,
    });
  });

  it.each([["with"], ["without"]])(
    "B13: removes another Project %s the consent and the open one stays open",
    async (consent) => {
      const { chess, beta } = ids();
      const app = await processApp(await installation());
      const opened = await app.open(chess);
      expect(await app.remove(beta, consent === "with" ? true : undefined)).toEqual({
        status: "removed",
        projectId: beta,
      });
      expect(await app.listed()).toEqual([chess]);
      expect(await app.save(opened, "still open")).toMatchObject({ status: "saved" });
      expect(await app.remove(chess, true)).toMatchObject({ status: "removed", closed: true });
    },
  );
});

describe.runIf(windows)("what else arrives while the open Project is removed", () => {
  it("B14: waits for the save that runs, refuses a new one and keeps the message", async () => {
    const { chess, beta } = ids();
    const root = await installation();
    const app = await processApp(root);
    const opened = await app.open(chess);
    const letSave = hold(storageFile(root, chess, "slopstop.db"));
    const before = app.wire.events.length;
    const saved = app.save(opened, "kept");
    const removed = app.remove(chess, true);
    // The command crosses the runtime before its removal takes its turn.
    await nextTurn();
    expect(await app.save(opened, "too late")).toMatchObject({ status: "coordinator-unavailable" });
    expect(app.wire.events.slice(before)).toEqual(["project.conversation.save.result"]);
    letSave();
    expect(await saved).toMatchObject({ status: "saved", request: { text: "kept" } });
    expect(await removed).toEqual({ status: "removed", projectId: chess, closed: true });
    expect(app.wire.events.slice(before + 1)).toEqual([
      "project.conversation.save.result",
      "project.registration.result",
    ]);
    expect(await app.listed()).toEqual([beta]);
    await app.stop();

    expect(await addAgain(root, "chess")).toMatchObject({ status: "restored-to-list" });
    const again = await processApp(root);
    expect(await again.read(await again.open(chess))).toMatchObject({
      status: "read",
      conversation: { revision: 1, messages: [{ text: "kept" }] },
    });
  });

  it("B14: starts another opening only after the Project has left the list", async () => {
    const { chess, beta } = ids();
    const root = await installation();
    const sent: Promise<unknown>[] = [];
    const listedAtStart: Array<readonly ProjectId[]> = [];
    const app = composedApp(root, {
      beforeClose: () => sent.push(app.activate(beta)),
      validateTarget: async ({ projectId }) => {
        if (projectId === beta) listedAtStart.push(await app.listed());
        return undefined;
      },
    });
    await app.open(chess);
    expect(await app.remove(chess, true)).toMatchObject({ status: "removed", closed: true });
    expect(await Promise.all(sent)).toMatchObject([
      { status: "active", request: { projectId: beta }, access: "read-write" },
    ]);
    expect(listedAtStart).toEqual([[beta]]);
  });

  it("B14: answers inactive to a switch from it that arrives meanwhile", async () => {
    const { chess, beta } = ids();
    const root = await installation();
    const sent: Promise<unknown>[] = [];
    let activation: Opened["activationId"] | undefined;
    const app = composedApp(root, {
      beforeClose: () => {
        if (activation !== undefined) sent.push(app.switchTo(activation, chess, beta));
      },
    });
    activation = (await app.open(chess)).activationId;
    expect(await app.remove(chess, true)).toMatchObject({ status: "removed", closed: true });
    expect(await Promise.all(sent)).toMatchObject([{ status: "inactive" }]);
  });
});

const closeFailed = (projectId: ProjectId, code: string, retryable: boolean) => ({
  status: "not-closed",
  projectId,
  diagnostic: { code, message: "Project activation resources could not be released.", retryable },
});

describe.runIf(windows)("a close that fails", () => {
  /** The removal over the real list and a coordinator whose every step a test controls. */
  async function controlled() {
    const { chess } = ids();
    const parts = fixture(false, chess);
    const app = composedApp(await installation(), { coordinator: parts.owner });
    return { ...app, chess, parts };
  }

  it("B15: keeps the Project listed, and the next try goes on from the step that failed", async () => {
    const { chess, parts, ...app } = await controlled();
    await app.open(chess);
    parts.faults.set("lease", new CanonicalWriterLeaseError("WRITER_LEASE_UNLOCK_FAILED"));
    expect(await app.remove(chess, true)).toEqual(
      closeFailed(chess, "WRITER_LEASE_UNLOCK_FAILED", true),
    );
    expect(await app.listed()).toContain(chess);
    expect(parts.calls).toEqual(["fence", "repository", "lease"]);
    parts.calls.length = 0;
    expect(await app.remove(chess, true)).toEqual({
      status: "removed",
      projectId: chess,
      closed: true,
    });
    expect(parts.calls).toEqual(["lease", "storage"]);
    expect(await app.listed()).not.toContain(chess);
  });

  it("B15: says that a new try cannot work when the Writer fence is stale", async () => {
    const { chess, parts, ...app } = await controlled();
    await app.open(chess);
    parts.repository.releaseFence.mockResolvedValueOnce({ status: "stale" });
    expect(await app.remove(chess, true)).toEqual(closeFailed(chess, "WRITER_FENCE_STALE", false));
    expect(await app.listed()).toContain(chess);
  });

  it("B15: closes what an opening left held when its own cleanup failed", async () => {
    const { chess, parts, ...app } = await controlled();
    parts.dependencies.leases.acquire.mockResolvedValueOnce({
      status: "broken",
      error: new CanonicalWriterLeaseError("WRITER_LEASE_CLOSE_FAILED"),
      cleanup: { close: async () => parts.touch("lease-file-cleanup") },
    });
    expect(await app.activate(chess)).toMatchObject({ status: "broken" });
    expect(await app.remove(chess)).toEqual({ status: "rejected", code: "PROJECT_ACTIVE" });
    expect(await app.remove(chess, true)).toEqual({
      status: "removed",
      projectId: chess,
      closed: true,
    });
    expect(parts.calls).toEqual(["lease-file-cleanup", "storage"]);
    expect(await app.listed()).not.toContain(chess);
  });

  it("B15: fails the request itself, with no removal answer, on an error nobody foresaw", async () => {
    const { chess, parts, ...app } = await controlled();
    await app.open(chess);
    const { now } = parts.dependencies;
    parts.dependencies.now = () => {
      throw new Error("private clock failure");
    };
    expect(await app.remove(chess, true)).toMatchObject({ code: "HARNESS_INTERNAL_FAILURE" });
    parts.dependencies.now = now;
    expect(app.wire.events).toContain("request.failure");
    expect(app.wire.events).not.toContain("project.registration.result");
    expect(await app.listed()).toContain(chess);
  });
});

/** Changes the saved list from outside the harness. */
function changeList(root: string, sql: string) {
  const database = new DatabaseSync(applicationDatabase(root));
  try {
    database.exec(sql);
  } finally {
    database.close();
  }
}
const damageList = (root: string) =>
  changeList(root, "UPDATE registration_reservations SET record_fingerprint = 'damaged'");

/** Each way in which the list cannot take the Project out, and the answer it gives. */
const unchangeable = [
  {
    name: "another process holds the list",
    spoil: async (root: string) => void hold(applicationDatabase(root)),
    answer: { status: "unavailable", code: "REGISTRY_BUSY" },
  },
  {
    name: "the list is damaged",
    spoil: async (root: string) => damageList(root),
    answer: { status: "broken", code: "REGISTRY_CORRUPT" },
  },
  {
    name: "its registration is not finished",
    spoil: async (root: string) => changeList(root, "DELETE FROM registration_publications"),
    answer: { status: "rejected", code: "REGISTRATION_INCOMPLETE" },
  },
] as const;

describe.runIf(windows)("a list that cannot be changed", () => {
  it.each(unchangeable)("B16: closes nothing: $name", async ({ spoil, answer }) => {
    const { chess } = ids();
    const root = await installation();
    const app = await processApp(root);
    const opened = await app.open(chess);
    await spoil(root);
    expect(await app.remove(chess, true)).toEqual(answer);
    expect(await app.save(opened, "still open")).toMatchObject({ status: "saved" });
  });

  // Real Storage keeps the list's file open, and Windows then lets nobody take it away.
  it("B16: closes nothing when the file of the list is gone", async () => {
    const { chess } = ids();
    const root = await installation();
    const parts = fixture(false, chess);
    const app = composedApp(root, { coordinator: parts.owner });
    await app.open(chess);
    await renameWhenReleased(applicationDatabase(root), `${applicationDatabase(root)}.gone`);
    expect(await app.remove(chess, true)).toEqual({
      status: "pending-recovery",
      code: "REGISTRY_MISSING_WITH_WITNESS",
    });
    expect(parts.calls).toEqual([]);
    expect(await app.activate(chess)).toMatchObject({
      status: "rejected",
      diagnostic: { code: "PROJECT_ALREADY_ACTIVE" },
    });
    await renameWhenReleased(`${applicationDatabase(root)}.gone`, applicationDatabase(root));
    expect(await app.remove(chess, true)).toMatchObject({ status: "removed", closed: true });
    expect(parts.calls).toEqual(["fence", "repository", "lease", "storage"]);
  });

  it("B17: says both when another process takes the list while the Project is closed", async () => {
    const { chess, beta } = ids();
    const root = await installation();
    let giveBack = (): void => undefined;
    const app = composedApp(root, {
      afterClose: () => {
        giveBack = hold(applicationDatabase(root));
      },
    });
    await app.open(chess);
    expect(await app.remove(chess, true)).toEqual({
      status: "closed-not-removed",
      projectId: chess,
      failure: { status: "unavailable", code: "REGISTRY_BUSY" },
    });
    giveBack();
    expect(await app.listed()).toContain(chess);
    expect(await app.remove(chess)).toEqual({ status: "removed", projectId: chess });
    expect(await app.listed()).toEqual([beta]);
  });

  it("B17: says both when the list is found damaged after the close", async () => {
    const { chess } = ids();
    const root = await installation();
    const app = composedApp(root, { afterClose: () => damageList(root) });
    await app.open(chess);
    expect(await app.remove(chess, true)).toEqual({
      status: "closed-not-removed",
      projectId: chess,
      failure: { status: "broken", code: "REGISTRY_CORRUPT" },
    });
  });

  it("B17: says both when the commit of the list's change is not confirmed", async () => {
    const { chess } = ids();
    let closed = false;
    const app = composedApp(await installation(), {
      afterClose: () => {
        closed = true;
      },
      database: (real) => ({
        ...real,
        openCurrent: async (input) => {
          const client = await real.openCurrent(input);
          if (client === undefined || !closed) return client;
          return {
            ...client,
            transaction: async (mode) => lostCommit(await client.transaction(mode)),
          };
        },
      }),
    });
    await app.open(chess);
    expect(await app.remove(chess, true)).toEqual({
      status: "closed-not-removed",
      projectId: chess,
      failure: { status: "broken", code: "INTERNAL_FAILURE" },
    });
  });
});

/** A transaction whose commit happens, but whose confirmation never arrives. */
const lostCommit = (real: LocalLibsqlTransaction): LocalLibsqlTransaction => ({
  get closed() {
    return real.closed;
  },
  execute: (statement, args) => real.execute(statement, args),
  commit: async () => {
    await real.commit();
    throw new Error("private commit failure");
  },
  rollback: () => real.rollback(),
  close: () => real.close(),
});

function leasePath(root: string, projectId: ProjectId) {
  return path.join(root, "installation", "projects", projectId, ".slopstop-writer.lock");
}
