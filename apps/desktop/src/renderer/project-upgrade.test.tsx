import {
  type CanonicalProjectActivationResult,
  CanonicalProjectActivationResultSchema,
  type CanonicalProjectSwitchResult,
  CanonicalProjectSwitchResultSchema,
  decodeStrict,
  type HarnessStatus,
  harnessFailureRows,
  type ProjectDatabaseHealth,
  ProjectDatabaseHealthSchema,
  type ProjectListResult,
  ProjectListResultSchema,
  ProjectUpgradeRequestSchema,
  type ProjectUpgradeResult,
  ProjectUpgradeResultSchema,
  projectUpgradeDiagnostics,
} from "@slopstop/protocol";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { upgradeResultForRow } from "../shared/upgrade-result-fixtures.js";
import { App } from "./app.js";
import { RunaIcon, type RunaIconName } from "./icons/runa-icon.js";
import { exposeApi, readyApi, readyStatus } from "./test-api.js";

const olderId = "00000000-0000-4000-8000-000000000010";
const otherId = "11111111-1111-4111-8111-111111111111";
const olderRequest = decodeStrict(ProjectUpgradeRequestSchema, { projectId: olderId });
const openOlder = "Open Project without a repository 00000000";
const olderHeading = "Project without a repository 00000000";

const healthy = { status: "healthy" } as const;
const migrationRequired = {
  status: "migration-required",
  diagnostic: { code: "DATABASE_MIGRATION_REQUIRED", message: "Migration required." },
} as const;
const recoveryRequired = {
  status: "recovery-required",
  diagnostic: { code: "DATABASE_RECOVERY_REQUIRED", message: "Recovery required." },
} as const;

const registeredOther = {
  registration: "registered",
  projectId: otherId,
  name: "repo-a",
  repositoryBindingId: otherId,
  workspaceId: otherId,
  access: "not-assessed",
  repositoryLocation: { status: "present" },
  storage: { status: "healthy", storageId: otherId, generationId: otherId },
} as const;

function listed(canonical: string, runtime: string, withOther = false): ProjectListResult {
  return decodeStrict(ProjectListResultSchema, {
    status: "listed",
    projects: [
      ...(withOther ? [registeredOther] : []),
      {
        registration: "unbound",
        projectId: olderId,
        access: "not-assessed",
        repositoryLocation: { status: "not-bound" },
        storage: {
          status: "safe-mode",
          storageId: olderId,
          generationId: olderId,
          canonical,
          runtime,
        },
      },
    ],
    hiddenCount: 0,
  });
}

function safeMode(
  projectId: string,
  canonical: ProjectDatabaseHealth,
  runtime: ProjectDatabaseHealth = healthy,
): CanonicalProjectActivationResult {
  return decodeStrict(CanonicalProjectActivationResultSchema, {
    status: "safe-mode",
    request: { projectId },
    identity: {
      storageId: null,
      generationId: null,
      canonicalDatabaseLineageId: null,
      runtimeDatabaseLineageId: null,
    },
    canonicalHealth: canonical,
    runtimeHealth: runtime,
  });
}

/** A Project's activation in these tests: never the Project's own id, so a mix-up shows. */
const activationOf = (projectId: string) => `a${projectId.slice(1)}`;

function active(projectId: string): CanonicalProjectActivationResult {
  return decodeStrict(CanonicalProjectActivationResultSchema, {
    status: "active",
    request: { projectId },
    access: "read-write",
    activationId: activationOf(projectId),
    writerGeneration: 1,
  });
}

const upgraded = decodeStrict(ProjectUpgradeResultSchema, {
  status: "upgraded",
  request: olderRequest,
  sourceGenerationId: "22222222-2222-4222-8222-222222222222",
  generationId: "33333333-3333-4333-8333-333333333333",
  upgradeId: "44444444-4444-4444-8444-444444444444",
});
const notRequired = decodeStrict(ProjectUpgradeResultSchema, {
  status: "not-required",
  request: olderRequest,
});

type Gate<Value> = Readonly<{ promise: Promise<Value>; release(value: Value): Promise<void> }>;

/** A pending answer the test releases inside `act`. */
function gate<Value>(): Gate<Value> {
  let resolve: (value: Value) => void = () => {};
  const promise = new Promise<Value>((settle) => {
    resolve = settle;
  });
  return {
    promise,
    release: async (value) => {
      await act(async () => resolve(value));
    },
  };
}

/** An IPC call that rejects when it is made. */
function rejected(): Promise<never> {
  const call = Promise.reject(new Error("IPC call failed"));
  call.catch(() => undefined);
  return call;
}
type Answer<Value> = Value | Promise<Value>;

/** A preload API whose Project calls answer from queues and are logged in order. */
function scripted(
  script: Readonly<{
    list: ProjectListResult;
    activate: Answer<CanonicalProjectActivationResult>[];
    upgrade?: Answer<ProjectUpgradeResult>[];
    switch?: Answer<CanonicalProjectSwitchResult>[];
    onChoose?: () => void;
  }>,
) {
  const calls: string[] = [];
  const switchSources: CanonicalProjectSwitchResult["request"]["from"][] = [];
  let notify: ((status: HarnessStatus) => void) | undefined;
  const next = <Value,>(queue: Answer<Value>[] | undefined, name: string): Promise<Value> => {
    const answer = queue?.shift();
    if (answer === undefined) throw new Error(`Unexpected ${name} call`);
    return Promise.resolve(answer);
  };
  exposeApi(
    readyApi({
      subscribeHarnessStatus: (listener) => {
        notify = listener;
        return () => undefined;
      },
      chooseRepository: async () => {
        script.onChoose?.();
        return { status: "cancelled" };
      },
      listProjects: async () => {
        calls.push("list");
        return script.list;
      },
      activateProject: (request) => {
        calls.push(`activate ${request.projectId}`);
        return next(script.activate, "activateProject");
      },
      upgradeProject: (request) => {
        calls.push(`upgrade ${request.projectId}`);
        return next(script.upgrade, "upgradeProject");
      },
      switchProject: (request) => {
        switchSources.push(request.from);
        calls.push(`switch ${request.from.projectId} -> ${request.to.projectId}`);
        return next(script.switch, "switchProject");
      },
    }),
  );
  return {
    calls,
    /** The activation each switch was made from. */
    switchSources,
    projectCalls: () => calls.filter((call) => call !== "list"),
    /** The harness restarts: `ready` with a new attempt. */
    restart: async () => {
      await act(async () => notify?.({ ...readyStatus, attempt: 2 }));
    },
  };
}

function progress(): HTMLElement {
  const element = document.getElementById("ws-progress");
  if (element === null) throw new Error("#ws-progress is not mounted");
  return element;
}

const workspace = () => screen.getByRole("region", { name: "Project workspace" });
const openButton = () => screen.getByRole("button", { name: openOlder });

const updating = "Updating saved data…";

async function renderAndOpenOlder() {
  render(<App />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: openOlder }));
  return user;
}

describe("updates a migration-required Project and opens it", () => {
  it("upgraded: shows each step, then opens it read-write", async () => {
    const first = gate<CanonicalProjectActivationResult>();
    const upgrade = gate<ProjectUpgradeResult>();
    const second = gate<CanonicalProjectActivationResult>();
    const api = scripted({
      list: listed("migration-required", "healthy"),
      activate: [first.promise, second.promise],
      upgrade: [upgrade.promise],
    });
    render(<App />);
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: openOlder });

    const region = progress();
    expect(region.textContent).toBe("");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.hasAttribute("role")).toBe(false);
    expect(workspace().contains(region)).toBe(false);

    await user.click(button);
    expect(progress()).toBe(region);
    expect(region.textContent).toBe("Opening Project…");

    await first.release(safeMode(olderId, migrationRequired));
    expect(progress()).toBe(region);
    expect(region.textContent).toBe(updating);
    expect(screen.queryByText("Opening Project…")).toBeNull();
    expect(openButton().hasAttribute("disabled")).toBe(true);

    await upgrade.release(upgraded);
    expect(region.textContent).toBe(updating);
    expect(screen.queryByText("Opening Project…")).toBeNull();
    expect(openButton().hasAttribute("disabled")).toBe(true);

    await second.release(active(olderId));
    const view = within(workspace());
    expect(view.getByRole("heading", { name: olderHeading })).toBeTruthy();
    expect(view.getByText("Read-write")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(region.textContent).toBe("");
    expect(api.projectCalls()).toEqual([
      `activate ${olderId}`,
      `upgrade ${olderId}`,
      `activate ${olderId}`,
    ]);
    expect(api.calls.lastIndexOf("list")).toBeGreaterThan(api.calls.indexOf(`upgrade ${olderId}`));
  });

  it("not-required: activates again and opens it read-write", async () => {
    const api = scripted({
      list: listed("migration-required", "healthy"),
      activate: [safeMode(olderId, migrationRequired), active(olderId)],
      upgrade: [notRequired],
    });
    await renderAndOpenOlder();
    expect(await within(workspace()).findByText("Read-write")).toBeTruthy();
    expect(api.projectCalls()).toEqual([
      `activate ${olderId}`,
      `upgrade ${olderId}`,
      `activate ${olderId}`,
    ]);
  });

  it.each([
    ["safe mode recovery-required", recoveryRequired, healthy, "Saved data needs repair"],
    [
      // The harness always refuses this upgrade (runtime not healthy), so the window never asks.
      "a migration-required canonical database with a runtime needing recovery",
      migrationRequired,
      recoveryRequired,
      "Saved data needs repair",
    ],
    [
      "a healthy canonical database with a runtime migration",
      healthy,
      migrationRequired,
      "Saved data needs an update this version can't make",
    ],
  ] as const)("does not update %s", async (_name, canonical, runtime, title) => {
    const api = scripted({
      list: listed(canonical.status, runtime.status),
      activate: [safeMode(olderId, canonical, runtime)],
    });
    await renderAndOpenOlder();
    expect(await within(workspace()).findByText(title)).toBeTruthy();
    expect(progress().textContent).toBe("");
    expect(api.projectCalls()).toEqual([`activate ${olderId}`]);
  });

  it("switch: updates a migration-required switch target, then opens it", async () => {
    const switching = gate<CanonicalProjectSwitchResult>();
    const api = scripted({
      list: listed("migration-required", "healthy", true),
      activate: [active(otherId), active(olderId)],
      upgrade: [upgraded],
      switch: [switching.promise],
    });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Open Project repo-a" }));
    expect(
      await within(workspace()).findByRole("heading", { name: "Project repo-a" }),
    ).toBeTruthy();

    await user.click(openButton());
    expect(progress().textContent).toBe("Opening Project…");
    await switching.release(
      decodeStrict(CanonicalProjectSwitchResultSchema, {
        status: "target-result",
        sourceReleased: true,
        request: {
          from: { projectId: otherId, activationId: activationOf(otherId) },
          to: olderRequest,
        },
        target: safeMode(olderId, migrationRequired),
      }),
    );
    expect(await within(workspace()).findByText("Read-write")).toBeTruthy();
    expect(within(workspace()).getByRole("heading", { name: olderHeading })).toBeTruthy();
    expect(api.projectCalls()).toEqual([
      `activate ${otherId}`,
      `switch ${otherId} -> ${olderId}`,
      `upgrade ${olderId}`,
      `activate ${olderId}`,
    ]);
  });
});

const rows = projectUpgradeDiagnostics;
const failed = upgradeResultForRow(olderRequest, rows.verificationFailed);
/** The title after an update that can be tried again, and after one that cannot. */
const didNotFinish = "The update didn't finish";
const didNotWork = "The update didn't work";
const mayNotHaveFinished = "The update may not have finished";
const busyReason = "A Project is being opened or updated. Try again when it finishes.";
const notConfirmed =
  "Project selection could not be confirmed. Refresh the connection before trying again.";

type Row = (typeof rows)[keyof typeof rows];
/** Each row's title, by its name here: a new row has none until somebody decides it. */
const titles: Record<keyof typeof rows, string> = {
  unsupported: didNotWork,
  notEligible: didNotWork,
  backupInvalid: didNotFinish,
  verificationFailed: didNotFinish,
  alreadyActive: didNotWork,
  storageUnavailable: didNotFinish,
  coordinatorStopped: didNotWork,
  connectionLost: mayNotHaveFinished,
  storageBroken: didNotWork,
  harnessInternalFailure: mayNotHaveFinished,
  protocolMessageInvalid: mayNotHaveFinished,
  protocolVersionUnsupported: didNotWork,
  storageBusy: didNotFinish,
};

/** The workspace's one alert: the title in it. */
function alertTitle() {
  const alerts = within(workspace()).getAllByRole("alert");
  expect(alerts).toHaveLength(1);
  return within(alerts[0] as HTMLElement).getByRole("heading", { level: 3 });
}

const tryAgain = () => within(workspace()).queryByRole("button", { name: "Try again" });

async function retry(user: ReturnType<typeof userEvent.setup>) {
  const button = tryAgain();
  if (button === null) throw new Error("No Try again button");
  await user.click(button);
}

/** The centre for this result: its title, its reason and its code, once each, and an idle window. */
function expectPanel(result: ProjectUpgradeResult, title: string = didNotFinish) {
  if (!("diagnostic" in result)) throw new Error("A failure result carries a diagnostic");
  expect(alertTitle().textContent).toBe(title);
  const view = within(workspace());
  expect(view.getAllByText(result.diagnostic.message)).toHaveLength(1);
  expect(view.getAllByText(`Reference: ${result.diagnostic.code}`)).toHaveLength(1);
  expect(progress().textContent).toBe("");
  expect(openButton().hasAttribute("disabled")).toBe(false);
}

function expectNoPanel(heading: string) {
  expect(within(workspace()).queryByRole("heading", { level: 3 })).toBeNull();
  expect(within(workspace()).getByRole("heading", { name: heading })).toBeTruthy();
  expect(progress().textContent).toBe("");
}

const upgradeCalls = (calls: string[]) => calls.filter((call) => call.startsWith("upgrade"));

describe("explains a failed update and retries it", () => {
  it.for(Object.entries(rows))("shows the panel for %s", async ([name, row]) => {
    const title = titles[name as keyof typeof rows];
    const result = upgradeResultForRow(olderRequest, row);
    scripted({
      list: listed("migration-required", "healthy"),
      activate: [safeMode(olderId, migrationRequired)],
      upgrade: [result],
    });
    await renderAndOpenOlder();
    await within(workspace()).findByText(title);
    expectPanel(result, title);
    const button = tryAgain();
    // "Try again" only when the same request can succeed unchanged.
    if (!row.retryable) {
      expect(button).toBeNull();
      expect(document.activeElement).toBe(alertTitle());
    } else {
      expect(document.activeElement).toBe(button);
      expect(within(workspace()).getByRole("alert").contains(button)).toBe(false);
    }
  });

  it("retries a failed update that then succeeds", async () => {
    const retried = gate<ProjectUpgradeResult>();
    const second = gate<CanonicalProjectActivationResult>();
    const api = scripted({
      list: listed("migration-required", "healthy"),
      activate: [safeMode(olderId, migrationRequired), second.promise],
      upgrade: [failed, retried.promise],
    });
    const user = await renderAndOpenOlder();
    await within(workspace()).findByText(didNotFinish);
    await user.keyboard("{Enter}");
    expect(within(workspace()).queryByText(didNotFinish)).toBeNull();
    expect(document.activeElement?.id).toBe("ws-heading");
    expect(progress().textContent).toBe(updating);
    expect(openButton().hasAttribute("disabled")).toBe(true);
    await retried.release(upgraded);
    expect(progress().textContent).toBe(updating);
    expect(openButton().hasAttribute("disabled")).toBe(true);
    await second.release(active(olderId));
    expect(within(workspace()).getByText("Read-write")).toBeTruthy();
    expect(api.projectCalls()).toEqual([
      `activate ${olderId}`,
      `upgrade ${olderId}`,
      `upgrade ${olderId}`,
      `activate ${olderId}`,
    ]);
  });

  it("retries a failed update that fails again", async () => {
    const unavailable = upgradeResultForRow(olderRequest, rows.storageUnavailable);
    const api = scripted({
      list: listed("migration-required", "healthy"),
      activate: [safeMode(olderId, migrationRequired)],
      upgrade: [failed, unavailable],
    });
    const user = await renderAndOpenOlder();
    await within(workspace()).findByText(didNotFinish);
    await retry(user);
    await within(workspace()).findByText(rows.storageUnavailable.message);
    expectPanel(unavailable);
    expect(document.activeElement).toBe(tryAgain());
    expect(api.projectCalls()).toEqual([
      `activate ${olderId}`,
      `upgrade ${olderId}`,
      `upgrade ${olderId}`,
    ]);
  });

  it.for([
    ["upgraded", upgraded],
    ["not-required", notRequired],
  ] as const)("shows a false %s success as a broken update", async ([, result]) => {
    const api = scripted({
      list: listed("migration-required", "healthy"),
      activate: [safeMode(olderId, migrationRequired), safeMode(olderId, migrationRequired)],
      upgrade: [result],
    });
    await renderAndOpenOlder();
    await within(workspace()).findByText(didNotWork);
    expectPanel(upgradeResultForRow(olderRequest, rows.storageBroken), didNotWork);
    // A broken row is not retryable, so the panel offers no "Try again".
    expect(tryAgain()).toBeNull();
    expect(upgradeCalls(api.projectCalls())).toHaveLength(1);
  });

  it("shows a false success as a broken update whatever the runtime health", async () => {
    // The post-upgrade check is canonical-only (U7). The runtime's fault gives the title, and the
    // failed update stays in the details (plain-notices D10).
    const api = scripted({
      list: listed("migration-required", "healthy"),
      activate: [
        safeMode(olderId, migrationRequired),
        safeMode(olderId, migrationRequired, recoveryRequired),
      ],
      upgrade: [upgraded],
    });
    await renderAndOpenOlder();
    await within(workspace()).findByText("Saved data needs repair");
    expectPanel(upgradeResultForRow(olderRequest, rows.storageBroken), "Saved data needs repair");
    expect(upgradeCalls(api.projectCalls())).toHaveLength(1);
  });

  it("presents another follow-up result as opening does", async () => {
    const api = scripted({
      list: listed("migration-required", "healthy"),
      activate: [
        safeMode(olderId, migrationRequired),
        decodeStrict(CanonicalProjectActivationResultSchema, {
          status: "unavailable",
          request: olderRequest,
          diagnostic: {
            code: "PROJECT_STORAGE_UNAVAILABLE",
            message: "Project Storage is unavailable.",
            retryable: true,
          },
        }),
      ],
      upgrade: [upgraded],
    });
    await renderAndOpenOlder();
    const alert = await within(workspace()).findByRole("alert");
    expect(alert.textContent).toBe("PROJECT_STORAGE_UNAVAILABLE: Project Storage is unavailable.");
    expectNoPanel("Choose a Project");
    expect(openButton().hasAttribute("disabled")).toBe(false);
    expect(upgradeCalls(api.projectCalls())).toHaveLength(1);
    expect(api.calls.slice(api.calls.indexOf(`upgrade ${olderId}`))).not.toContain("list");
  });

  it("says when the Project is not registered", async () => {
    scripted({
      list: listed("migration-required", "healthy"),
      activate: [safeMode(olderId, migrationRequired)],
      upgrade: [
        decodeStrict(ProjectUpgradeResultSchema, {
          status: "not-registered",
          request: olderRequest,
        }),
      ],
    });
    await renderAndOpenOlder();
    const alert = await within(workspace()).findByRole("alert");
    expect(alert.textContent).toBe("This Project is not registered.");
    expectNoPanel("Choose a Project");
  });

  it.for([
    ["the first upgrade request", "upgrade-first"],
    ["the retried upgrade request", "upgrade-retry"],
    ["the follow-up activation", "activation"],
  ] as const)("clears the view when %s rejects", async ([, which]) => {
    scripted({
      list: listed("migration-required", "healthy"),
      activate: [
        safeMode(olderId, migrationRequired),
        ...(which === "activation" ? [rejected()] : []),
      ],
      upgrade: {
        "upgrade-first": [rejected()],
        "upgrade-retry": [failed, rejected()],
        activation: [upgraded],
      }[which],
    });
    const user = await renderAndOpenOlder();
    if (which === "upgrade-retry") {
      await within(workspace()).findByText(didNotFinish);
      await retry(user);
    }
    const alert = await within(workspace()).findByRole("alert");
    expect(alert.textContent).toBe(notConfirmed);
    expectNoPanel("Choose a Project");
    // SL-B8: the error shows above the heading, so it comes first in the page's order.
    const chooseHeading = within(workspace()).getByRole("heading", { name: "Choose a Project" });
    expect(
      alert.compareDocumentPosition(chooseHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(openButton().hasAttribute("disabled")).toBe(false);
  });

  it("drops a pending upgrade when the harness restarts", async () => {
    const upgrade = gate<ProjectUpgradeResult>();
    const api = scripted({
      list: listed("migration-required", "healthy"),
      activate: [safeMode(olderId, migrationRequired)],
      upgrade: [upgrade.promise],
    });
    await renderAndOpenOlder();
    await within(workspace()).findByText(updating);
    await api.restart();
    await upgrade.release(upgraded);
    expectNoPanel("Choose a Project");
    expect(api.projectCalls()).toEqual([`activate ${olderId}`, `upgrade ${olderId}`]);
    const button = await screen.findByRole("button", { name: openOlder });
    expect(button.hasAttribute("disabled")).toBe(false);
  });

  it("drops a pending follow-up activation when the harness restarts", async () => {
    const second = gate<CanonicalProjectActivationResult>();
    const api = scripted({
      list: listed("migration-required", "healthy"),
      activate: [safeMode(olderId, migrationRequired), second.promise],
      upgrade: [upgraded],
    });
    await renderAndOpenOlder();
    await within(workspace()).findByText(updating);
    await act(async () => undefined);
    expect(api.projectCalls()).toHaveLength(3);
    await api.restart();
    await second.release(active(olderId));
    expect(within(workspace()).queryByText("Read-write")).toBeNull();
    expectNoPanel("Choose a Project");
  });

  it("keeps a newer open guarded when a stale upgrade settles", async () => {
    const upgrade = gate<ProjectUpgradeResult>();
    const otherActivation = gate<CanonicalProjectActivationResult>();
    const api = scripted({
      list: listed("migration-required", "healthy", true),
      activate: [safeMode(olderId, migrationRequired), otherActivation.promise],
      upgrade: [upgrade.promise],
    });
    const user = await renderAndOpenOlder();
    await within(workspace()).findByText(updating);
    await api.restart();
    await user.click(await screen.findByRole("button", { name: "Open Project repo-a" }));
    expect(progress().textContent).toBe("Opening Project…");
    await upgrade.release(failed);
    expect(progress().textContent).toBe("Opening Project…");
    const other = screen.getByRole("button", { name: "Open Project repo-a" });
    expect(other.hasAttribute("disabled")).toBe(true);
    await otherActivation.release(active(otherId));
    expect(within(workspace()).getByText("Read-write")).toBeTruthy();
    expectNoPanel("Project repo-a");
  });

  it("does not start the add flow during an update", async () => {
    const upgrade = gate<ProjectUpgradeResult>();
    let chosen = 0;
    scripted({
      list: listed("migration-required", "healthy"),
      activate: [safeMode(olderId, migrationRequired)],
      upgrade: [upgrade.promise],
      onChoose: () => {
        chosen += 1;
      },
    });
    const user = await renderAndOpenOlder();
    await within(workspace()).findByText(updating);
    const add = screen.getByRole("button", { name: "Add existing repository" });
    expect(add.getAttribute("aria-disabled")).toBe("true");
    await user.click(add);
    expect(chosen).toBe(0);
    expect(screen.getByText(busyReason)).toBeTruthy();
    await upgrade.release(failed);
    expectPanel(failed);
    expect(add.hasAttribute("aria-disabled")).toBe(false);
  });

  it("does not start the add flow while a Project is opening", async () => {
    const first = gate<CanonicalProjectActivationResult>();
    let chosen = 0;
    scripted({
      list: listed("migration-required", "healthy"),
      activate: [first.promise],
      onChoose: () => {
        chosen += 1;
      },
    });
    const user = await renderAndOpenOlder();
    expect(progress().textContent).toBe("Opening Project…");
    const add = screen.getByRole("button", { name: "Add existing repository" });
    expect(add.getAttribute("aria-disabled")).toBe("true");
    await user.click(add);
    expect(chosen).toBe(0);
    expect(screen.getByText(busyReason)).toBeTruthy();
    await first.release(safeMode(olderId, recoveryRequired));
    expect(add.hasAttribute("aria-disabled")).toBe(false);
  });

  it("does not start the remove flow during an update", async () => {
    const upgrade = gate<ProjectUpgradeResult>();
    scripted({
      list: listed("migration-required", "healthy", true),
      activate: [safeMode(olderId, migrationRequired)],
      upgrade: [upgrade.promise],
    });
    const user = await renderAndOpenOlder();
    await within(workspace()).findByText(updating);
    const remove = screen.getByRole("button", { name: "Remove repo-a from list" });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    await user.click(remove);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(busyReason)).toBeTruthy();
    await upgrade.release(failed);
    expectPanel(failed);
    expect(remove.hasAttribute("aria-disabled")).toBe(false);
  });
});

describe("what ends the failed update in the centre, and what does not", () => {
  async function withPanel(followUps: CanonicalProjectActivationResult[] = []) {
    const api = scripted({
      list: listed("migration-required", "healthy", true),
      activate: [safeMode(olderId, migrationRequired), ...followUps],
      upgrade: [failed],
    });
    const user = await renderAndOpenOlder();
    await within(workspace()).findByText(didNotFinish);
    return { api, user };
  }

  it("when another Project is opened", async () => {
    const { user } = await withPanel([active(otherId)]);
    await user.click(screen.getByRole("button", { name: "Open Project repo-a" }));
    await within(workspace()).findByText("Read-write");
    expect(within(workspace()).queryByText(didNotFinish)).toBeNull();
  });

  it("B6: stays when the list is refreshed", async () => {
    const { user } = await withPanel();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expectPanel(failed);
  });

  it("B6: stays when the add flow starts and is cancelled", async () => {
    const { user } = await withPanel();
    await user.click(screen.getByRole("button", { name: "Add existing repository" }));
    await act(async () => undefined);
    expectPanel(failed);
  });

  it("B6: stays when the remove flow starts and is cancelled", async () => {
    const { user } = await withPanel();
    await user.click(screen.getByRole("button", { name: "Remove repo-a from list" }));
    const cancels = within(screen.getByRole("dialog")).getAllByRole("button", { name: "Cancel" });
    await user.click(cancels[1] as HTMLElement);
    expect(screen.queryByRole("dialog")).toBeNull();
    expectPanel(failed);
  });

  it("when the harness restarts", async () => {
    const { api } = await withPanel();
    await api.restart();
    expect(within(workspace()).queryByText(didNotFinish)).toBeNull();
  });
});

const alphaId = "55555555-5555-4555-8555-555555555555";
const betaId = "66666666-6666-4666-8666-666666666666";
const oldDbId = "77777777-7777-4777-8777-777777777777";

/** A listed, registered Project with a name. */
const named = (projectId: string, name: string) => ({ ...registeredOther, projectId, name });

/** "alpha", "beta" and "old-db"; what a row says of its storage plays no part in these tests. */
const namedList = decodeStrict(ProjectListResultSchema, {
  status: "listed",
  projects: [named(alphaId, "alpha"), named(betaId, "beta"), named(oldDbId, "old-db")],
  hiddenCount: 0,
});

const missing = {
  status: "missing",
  diagnostic: { code: "DATABASE_MISSING", message: "Database missing" },
} as const;
const corrupt = {
  status: "corrupt",
  diagnostic: { code: "DATABASE_CORRUPT", message: "Database corrupt" },
} as const;

/** Renders the app over `namedList` and opens "old-db". */
async function openOldDb(script: Omit<Parameters<typeof scripted>[0], "list">) {
  const api = scripted({ list: namedList, ...script });
  render(<App />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Open Project old-db" }));
  return { api, user };
}

/** The eclipse in the centre: the one region inside the workspace while it shows. */
const findCard = () => within(workspace()).findByRole("region");
const queryCard = () => within(workspace()).queryByRole("region");

/** The texts of one database in the details, in order, after its name. */
function databaseLine(card: HTMLElement, database: "Canonical" | "Runtime") {
  const value = within(card).getByText(database).closest("dt")?.nextElementSibling;
  if (!value) throw new Error(`No line for ${database}`);
  return Array.from(value.children, (part) => part.textContent);
}

describe("SM-B1: a Project in safe mode says why in a card", () => {
  it("SM-B1: shows the head, the sentence and a line for each database", async () => {
    const { api } = await openOldDb({
      activate: [
        safeMode(
          oldDbId,
          {
            status: "migration-required",
            diagnostic: {
              code: "DATABASE_MIGRATION_REQUIRED",
              message: "Database migration is required.",
            },
          },
          missing,
        ),
      ],
    });
    const card = await findCard();
    const view = within(workspace());
    expect(view.getByRole("heading", { level: 2, name: "Project old-db" }).id).toBe("ws-heading");
    expect(view.getByText(oldDbId)).toBeTruthy();
    const title = { level: 3, name: "Some saved data is missing" };
    expect(within(card).getByRole("heading", title)).toBeTruthy();
    expect(within(card).getByText("Reference: DATABASE_MISSING")).toBeTruthy();
    expect(databaseLine(card, "Canonical")).toEqual([
      "Needs its update",
      "Database migration is required.",
    ]);
    expect(databaseLine(card, "Runtime")).toEqual(["Missing", "Database missing"]);
    expect(within(card).queryByRole("button")).toBeNull();
    expect(card.textContent).not.toContain(updating);
    expect(api.projectCalls()).toEqual([`activate ${oldDbId}`]);
  });

  it.each([
    ["healthy", undefined, "Healthy"],
    ["migration-required", "DATABASE_MIGRATION_REQUIRED", "Needs its update"],
    ["recovery-required", "DATABASE_RECOVERY_REQUIRED", "Needs repair"],
    ["missing", "DATABASE_MISSING", "Missing"],
    ["corrupt", "DATABASE_CORRUPT", "Damaged"],
    ["identity-conflict", "DATABASE_IDENTITY_CONFLICT", "Doesn't match"],
    ["unsupported-newer", "DATABASE_UNSUPPORTED_NEWER", "Saved by a newer version"],
    ["unavailable", "DATABASE_UNAVAILABLE", "Can't be read now"],
    ["broken", "DATABASE_BROKEN", "Unknown problem"],
  ] as const)("SM-B1: reads a %s database", async (status, code, words) => {
    const message = `The harness's reason for ${status}.`;
    const runtime = decodeStrict(
      ProjectDatabaseHealthSchema,
      code === undefined ? { status } : { status, diagnostic: { code, message } },
    );
    // Beside a healthy runtime the canonical database is corrupt, so no update starts.
    const canonical = code === undefined ? corrupt : migrationRequired;
    await openOldDb({ activate: [safeMode(oldDbId, canonical, runtime)] });
    const card = await findCard();
    expect(databaseLine(card, "Runtime")).toEqual(code === undefined ? [words] : [words, message]);
    // The fault that gives the title has its code once.
    if (code !== undefined) expect(within(card).getAllByText(`Reference: ${code}`)).toHaveLength(1);
  });
});

/** A switch answer from "alpha"; the schema checks it. */
const switchAnswer = (to: string, answer: object) =>
  decodeStrict(CanonicalProjectSwitchResultSchema, {
    request: {
      from: { projectId: alphaId, activationId: activationOf(alphaId) },
      to: { projectId: to },
    },
    ...answer,
  });

const releaseReason = "Project activation resources could not be released.";
const releaseReference = "Reference: PROJECT_STORAGE_RELEASE_FAILED";
const releaseTitle = "This Project couldn't be closed";
const releaseFailed = switchAnswer(betaId, {
  status: "release-failed",
  diagnostic: { code: "PROJECT_STORAGE_RELEASE_FAILED", message: releaseReason, retryable: true },
});
const staleActivation = switchAnswer(betaId, {
  status: "stale-activation",
  diagnostic: {
    code: "PROJECT_ACTIVATION_STALE",
    message: "The activation is stale.",
    retryable: false,
  },
});

/** Opens "alpha" read-write, then asks for another Project: the first switch. */
async function openAlphaThen(
  name: "beta" | "old-db",
  script: Omit<Parameters<typeof scripted>[0], "list" | "activate">,
) {
  const api = scripted({ list: namedList, activate: [active(alphaId)], ...script });
  render(<App />);
  const user = userEvent.setup();
  const ask = async (project: string) =>
    user.click(await screen.findByRole("button", { name: `Open Project ${project}` }));
  await ask("alpha");
  await within(workspace()).findByRole("heading", { name: "Project alpha" });
  await ask(name);
  return { api, ask };
}

const alertTexts = () => screen.queryAllByRole("alert").map((alert) => alert.textContent);

describe("SM-B2: a Project that could not be closed says so in its card", () => {
  it("SM-B2: shows its own sentence, the reason and the reference", async () => {
    await openAlphaThen("beta", { switch: [releaseFailed] });
    const card = await findCard();
    const view = within(workspace());
    expect(view.getByRole("heading", { level: 2, name: "Project alpha" })).toBeTruthy();
    expect(within(within(card).getByRole("alert")).getByText(releaseTitle)).toBeTruthy();
    expect(within(card).getByText(releaseReference)).toBeTruthy();
    for (const database of ["Canonical", "Runtime"] as const)
      expect(databaseLine(card, database)).toEqual(["Not checked"]);
    expect(within(card).getAllByRole("button")).toHaveLength(1);
    expect(screen.getAllByText(releaseReason, { exact: false })).toHaveLength(1);
  });

  it("SM-B2: drops the reason when a new selection starts, and shows only the new failure", async () => {
    const second = gate<CanonicalProjectSwitchResult>();
    const { ask } = await openAlphaThen("beta", { switch: [releaseFailed, second.promise] });
    await within(workspace()).findByText(releaseReason);
    const [alert] = screen.getAllByRole("alert");
    await ask("beta");
    expect(within(await findCard()).getByText(releaseTitle)).toBeTruthy();
    expect(screen.queryByText(releaseReason)).toBeNull();
    expect(screen.queryByText(releaseReference)).toBeNull();
    // The same element: what it says is not read out again.
    expect(screen.getAllByRole("alert")).toEqual([alert]);
    await second.release(staleActivation);
    expect(alertTexts()).toEqual(["The activation is stale."]);
    expect(queryCard()).toBeNull();
  });
});

const needsUpdate = safeMode(oldDbId, migrationRequired);
const failedWith = (row: (typeof rows)[keyof typeof rows]) =>
  upgradeResultForRow(decodeStrict(ProjectUpgradeRequestSchema, { projectId: oldDbId }), row);
const openOldDbCalls = [`activate ${oldDbId}`, `upgrade ${oldDbId}`];

/** The elements a screen reader is told about that hold this text. */
const announcers = (text: string) =>
  Array.from(document.querySelectorAll("[aria-live], [role=status], [role=alert]")).filter(
    (element) => element.textContent?.includes(text),
  );

describe("SM-B3: the card shows a running update and the progress paragraph announces it", () => {
  it("B9: shows the running update, and only the progress paragraph is live", async () => {
    await openOldDb({ activate: [needsUpdate], upgrade: [gate<ProjectUpgradeResult>().promise] });
    const card = await findCard();
    expect(within(card).getByText(updating)).toBeTruthy();
    expect(progress().textContent).toBe(updating);
    expect(announcers(updating)).toEqual([progress()]);
    expect(within(card).queryByRole("button")).toBeNull();
  });

  it("SM-B3: shows no running line while another Project opens", async () => {
    const { user } = await openOldDb({
      activate: [safeMode(oldDbId, corrupt), gate<CanonicalProjectActivationResult>().promise],
    });
    await findCard();
    await user.click(screen.getByRole("button", { name: "Open Project alpha" }));
    expect(progress().textContent).toBe("Opening Project…");
    expect((await findCard()).textContent).not.toContain(updating);
  });

  it("SM-B3: leaves with the card once the Project opens read-write", async () => {
    const upgrade = gate<ProjectUpgradeResult>();
    const { api } = await openOldDb({
      activate: [needsUpdate, active(oldDbId)],
      upgrade: [upgrade.promise],
    });
    await findCard();
    await upgrade.release(
      decodeStrict(ProjectUpgradeResultSchema, {
        ...upgraded,
        request: { projectId: oldDbId },
      }),
    );
    await within(workspace()).findByText("Read-write");
    expect(queryCard()).toBeNull();
    expect(api.projectCalls()).toEqual([...openOldDbCalls, `activate ${oldDbId}`]);
  });

  it("SM-B3: shows the running line again, and no problem, after Try again", async () => {
    const { user } = await openOldDb({
      activate: [needsUpdate],
      upgrade: [failedWith(rows.verificationFailed), gate<ProjectUpgradeResult>().promise],
    });
    await within(workspace()).findByText(didNotFinish);
    await retry(user);
    expect(within(await findCard()).getByText(updating)).toBeTruthy();
    expect(screen.queryByText(didNotFinish)).toBeNull();
    expect(alertTexts()).toEqual([]);
  });
});

describe("SM-B4: a failed update shows inside the card", () => {
  /** The problem inside the card: its title in the page's only alert, its reason and its code. */
  async function expectProblemInCard({ code, message }: Row, title: string) {
    await within(workspace()).findByText(message);
    const card = await findCard();
    expect(within(card).getByRole("alert").contains(alertTitle())).toBe(true);
    expect(alertTitle().textContent).toBe(title);
    expect(within(card).getAllByText(message)).toHaveLength(1);
    expect(within(card).getAllByText(`Reference: ${code}`)).toHaveLength(1);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    return card;
  }

  it("SM-B4: shows the problem, then Try again with focus, beside the database lines", async () => {
    await openOldDb({
      activate: [needsUpdate],
      upgrade: [failedWith(rows.verificationFailed)],
    });
    const card = await expectProblemInCard(rows.verificationFailed, didNotFinish);
    const buttons = within(card).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Try again"]);
    expect(document.activeElement).toBe(buttons[0]);
    expect(databaseLine(card, "Canonical")).toEqual(["Needs its update", "Migration required."]);
    expect(databaseLine(card, "Runtime")).toEqual(["Healthy"]);
    expect(card.textContent).not.toContain(updating);
  });

  it("SM-B4: offers no Try again when the same request cannot succeed", async () => {
    await openOldDb({ activate: [needsUpdate], upgrade: [failedWith(rows.unsupported)] });
    const card = await expectProblemInCard(rows.unsupported, didNotWork);
    expect(within(card).queryByRole("button")).toBeNull();
    expect(document.activeElement).toBe(alertTitle());
  });

  it("SM-B4: shows a false success as a broken update, inside the card", async () => {
    await openOldDb({
      activate: [needsUpdate, needsUpdate],
      upgrade: [
        decodeStrict(ProjectUpgradeResultSchema, {
          status: "not-required",
          request: { projectId: oldDbId },
        }),
      ],
    });
    await expectProblemInCard(rows.storageBroken, didNotWork);
  });

  it("SM-B4: moves focus into a second failure with another code", async () => {
    const { user } = await openOldDb({
      activate: [needsUpdate],
      upgrade: [failedWith(rows.verificationFailed), failedWith(rows.unsupported)],
    });
    await within(workspace()).findByText(didNotFinish);
    await retry(user);
    await expectProblemInCard(rows.unsupported, didNotWork);
    expect(document.activeElement).toBe(alertTitle());
  });
});

describe("SM-B5: a switch that did not release the open Project keeps it open", () => {
  const fromAlpha = { projectId: alphaId, activationId: activationOf(alphaId) };
  const notReleased = (target: CanonicalProjectActivationResult) =>
    switchAnswer(oldDbId, { status: "target-result", sourceReleased: false, target });
  const readOnly = decodeStrict(CanonicalProjectActivationResultSchema, {
    status: "active",
    request: { projectId: oldDbId },
    access: "read-only",
    activationId: activationOf(oldDbId),
    writerGeneration: null,
    diagnostic: {
      code: "WRITER_UNAVAILABLE",
      message: "Another SlopStop process holds Project write authority.",
      retryable: true,
    },
  });

  it.each([
    ["safe mode that needs an update", needsUpdate],
    ["safe mode with no update to run", safeMode(oldDbId, corrupt)],
    ["active read-write", active(oldDbId)],
    ["active read-only", readOnly],
  ])("SM-B5: keeps alpha open when the target is %s", async (_name, target) => {
    const { api, ask } = await openAlphaThen("old-db", {
      switch: [notReleased(target), staleActivation],
      upgrade: [failedWith(rows.verificationFailed)],
    });
    await screen.findByRole("alert");
    const view = within(workspace());
    expect(view.getByRole("heading", { name: "Project alpha" })).toBeTruthy();
    expect(view.getByText("Read-write")).toBeTruthy();
    expect(view.getByRole("textbox", { name: "Message" })).toBeTruthy();
    expect(alertTexts()).toEqual([notConfirmed]);
    expect(queryCard()).toBeNull();
    expect(upgradeCalls(api.calls)).toEqual([]);

    await ask("beta");
    await screen.findByText("The activation is stale.");
    expect(api.switchSources).toEqual([fromAlpha, fromAlpha]);
    expect(api.projectCalls()).toEqual([
      `activate ${alphaId}`,
      `switch ${alphaId} -> ${oldDbId}`,
      `switch ${alphaId} -> ${betaId}`,
    ]);
  });

  it("SM-B5: keeps a Project that could not be closed, without its earlier reason", async () => {
    const { api, ask } = await openAlphaThen("beta", {
      switch: [releaseFailed, notReleased(needsUpdate), staleActivation],
      upgrade: [failedWith(rows.verificationFailed)],
    });
    await within(workspace()).findByText(releaseReason);
    await ask("old-db");
    await screen.findByText(notConfirmed);
    expect(within(workspace()).getByRole("heading", { name: "Project alpha" })).toBeTruthy();
    expect(within(await findCard()).getByText(releaseTitle)).toBeTruthy();
    expect(screen.queryByText(releaseReason)).toBeNull();
    expect(screen.queryByText(releaseReference)).toBeNull();
    expect(alertTexts()).toEqual([notConfirmed, expect.stringContaining(releaseTitle)]);
    expect(upgradeCalls(api.calls)).toEqual([]);

    await ask("beta");
    await screen.findByText("The activation is stale.");
    expect(api.switchSources).toEqual([fromAlpha, fromAlpha, fromAlpha]);
  });

  it("SM-B5: presents the target of an answer that does not say whether alpha was released", async () => {
    const { api, ask } = await openAlphaThen("old-db", {
      switch: [
        switchAnswer(oldDbId, { status: "target-result", target: active(oldDbId) }),
        decodeStrict(CanonicalProjectSwitchResultSchema, {
          ...staleActivation,
          request: {
            from: { projectId: oldDbId, activationId: activationOf(oldDbId) },
            to: { projectId: betaId },
          },
        }),
      ],
    });
    await within(workspace()).findByRole("heading", { name: "Project old-db" });
    expect(alertTexts()).toEqual([]);
    await ask("beta");
    await screen.findByText("The activation is stale.");
    expect(api.switchSources).toEqual([
      fromAlpha,
      { projectId: oldDbId, activationId: activationOf(oldDbId) },
    ]);
  });
});

describe("SV-B2: a refused target leaves the next switch with the Project that stayed open", () => {
  it("SV-B2: switches from alpha again, with no second activate call", async () => {
    const request = { from: { projectId: alphaId, activationId: activationOf(alphaId) } };
    const refused = switchAnswer(betaId, {
      status: "target-result",
      sourceReleased: false,
      target: {
        status: "unavailable",
        request: { projectId: betaId },
        diagnostic: {
          code: "PROJECT_STORAGE_UNAVAILABLE",
          message: "Target unavailable",
          retryable: true,
        },
      },
    });
    const { api, ask } = await openAlphaThen("beta", { switch: [refused, staleActivation] });
    expect((await screen.findByRole("alert")).textContent).toContain("Target unavailable");
    expect(within(workspace()).getByRole("heading", { name: "Project alpha" })).toBeTruthy();

    await ask("beta");
    await screen.findByText("The activation is stale.");
    expect(api.switchSources).toEqual([request.from, request.from]);
    expect(api.projectCalls()).toEqual([
      `activate ${alphaId}`,
      `switch ${alphaId} -> ${betaId}`,
      `switch ${alphaId} -> ${betaId}`,
    ]);
  });
});

describe("SM-B6: every other failed switch keeps the centre's error line", () => {
  it.each([
    ["stale-activation", "PROJECT_ACTIVATION_STALE", "The activation is stale."],
    ["inactive", "PROJECT_INACTIVE", "No Project is active for switching."],
    ["project-mismatch", "PROJECT_NOT_ACTIVE", "The switch source Project is not active."],
    [
      "coordinator-unavailable",
      "PROJECT_COORDINATOR_UNAVAILABLE",
      "Canonical Project coordination is unavailable.",
    ],
  ])("SM-B6: says why after %s, with no card", async (status, code, message) => {
    await expectErrorLine(status, { code, message, retryable: false });
  });

  it("SM-B6: says why after broken, with no card", async () => {
    await expectErrorLine("broken", harnessFailureRows.HARNESS_INTERNAL_FAILURE);
  });

  async function expectErrorLine(
    status: string,
    diagnostic: Readonly<{ code: string; message: string; retryable: boolean }>,
  ) {
    const { message } = diagnostic;
    await openAlphaThen("beta", { switch: [switchAnswer(betaId, { status, diagnostic })] });
    await screen.findByText(message);
    expect(within(workspace()).getByRole("heading", { name: "Choose a Project" })).toBeTruthy();
    expect(alertTexts()).toEqual([message]);
    expect(queryCard()).toBeNull();
  }
});

describe("SV-B1: the safe-mode card and each state in it carry their icon", () => {
  const names = ["rotate-ccw", "chevron-right", "flame"] as const;

  /** The names of the icons inside `element`, in order; each must be hidden. The sign has none. */
  function icons(element: Element): (RunaIconName | undefined)[] {
    const drawn = render(names.map((name) => <RunaIcon key={name} name={name} />));
    const staves = Array.from(drawn.container.querySelectorAll("path"), (path) =>
      path.getAttribute("d"),
    );
    drawn.unmount();
    return Array.from(element.querySelectorAll("svg"), (svg) => {
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      return names[staves.indexOf(svg.querySelector("path")?.getAttribute("d") ?? "")];
    });
  }

  it("SV-B1: marks the card, the failure and Try again", async () => {
    await openOldDb({ activate: [needsUpdate], upgrade: [failedWith(rows.verificationFailed)] });
    await within(workspace()).findByText(didNotFinish);
    const card = await findCard();
    expect(icons(card)).toEqual([undefined, "rotate-ccw", "chevron-right"]);
    expect(icons(within(card).getByRole("alert"))).toEqual([]);
    expect(icons(within(card).getByRole("button", { name: "Try again" }))).toEqual(["rotate-ccw"]);
  });

  it("SV-B1: marks the running line", async () => {
    await openOldDb({
      activate: [needsUpdate],
      upgrade: [gate<ProjectUpgradeResult>().promise],
    });
    const card = await findCard();
    expect(icons(card)).toEqual([undefined, "chevron-right"]);
  });

  it("SV-B1: marks a Project that needs the person with the flame", async () => {
    const newer = decodeStrict(ProjectDatabaseHealthSchema, {
      status: "unsupported-newer",
      diagnostic: { code: "DATABASE_UNSUPPORTED_NEWER", message: "Newer." },
    });
    await openOldDb({ activate: [safeMode(oldDbId, newer)] });
    expect(icons(await findCard())).toEqual([undefined, "flame", "chevron-right"]);
  });

  it("SV-B1: marks a failure that cannot be tried again, with no button", async () => {
    await openOldDb({ activate: [needsUpdate], upgrade: [failedWith(rows.unsupported)] });
    await within(workspace()).findByText(didNotWork);
    expect(icons(await findCard())).toEqual([undefined, "chevron-right"]);
  });

  it("SV-B1: marks a failed release while its reason shows", async () => {
    const { ask } = await openAlphaThen("beta", {
      switch: [releaseFailed, gate<CanonicalProjectSwitchResult>().promise],
    });
    const card = await findCard();
    const shown = [undefined, "rotate-ccw", "chevron-right"];
    expect(icons(card)).toEqual(shown);
    await ask("old-db");
    expect(screen.queryByText(releaseReason)).toBeNull();
    expect(icons(await findCard())).toEqual(shown);
  });
});

describe("TG-B6: an answer from before a new harness connection changes nothing", () => {
  it("TG-B6: drops a switch answered after a new connection", async () => {
    const switching = gate<CanonicalProjectSwitchResult>();
    const { api } = await openAlphaThen("beta", { switch: [switching.promise] });
    expect(progress().textContent).toBe("Opening Project…");
    await api.restart();
    await switching.release(
      switchAnswer(betaId, {
        status: "target-result",
        sourceReleased: true,
        target: active(betaId),
      }),
    );
    const view = within(workspace());
    expect(view.getByRole("heading", { name: "Choose a Project" })).toBeTruthy();
    expect(view.queryByRole("heading", { name: "Project beta" })).toBeNull();
  });

  it("TG-B6: drops an open rejected after a new connection", async () => {
    let reject: (reason: Error) => void = () => undefined;
    const opening = new Promise<CanonicalProjectActivationResult>((_resolve, fail) => {
      reject = fail;
    });
    const api = scripted({ list: namedList, activate: [opening] });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Open Project alpha" }));
    expect(progress().textContent).toBe("Opening Project…");
    await api.restart();
    await act(async () => reject(new Error("IPC call failed")));
    const view = within(workspace());
    expect(view.getByRole("heading", { name: "Choose a Project" })).toBeTruthy();
    expect(alertTexts()).toEqual([]);
  });
});
