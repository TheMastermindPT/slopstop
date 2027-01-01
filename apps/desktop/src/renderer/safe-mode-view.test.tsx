import {
  CanonicalProjectActivationResultSchema,
  CanonicalProjectSwitchResultSchema,
  decodeStrict,
  type HarnessStatus,
  ProjectListResultSchema,
  ProjectUpgradeRequestSchema,
  ProjectUpgradeResultSchema,
  projectUpgradeDiagnostics as rows,
} from "@slopstop/protocol";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { upgradeResultForRow } from "../shared/upgrade-result-fixtures.js";
import { App } from "./app.js";
import { workHeadingId } from "./shell/focus-headings.js";
import { exposeApi, readyApi, readyStatus } from "./test-api.js";

const ids = {
  chess: "4a352605-5f71-4ce1-8718-a0588ddf2d56",
  beta: "78277597-5f71-4ce1-8718-a0588ddf2d56",
};
type Name = keyof typeof ids;
const activationId = "c1d9e0aa-5f71-4ce1-8718-a0588ddf2d56";

const messages = {
  corrupt: "The database is damaged.",
  "identity-conflict": "The database is of another Project.",
  missing: "The database is missing.",
  broken: "The database has an unknown problem.",
  "recovery-required": "The database must be recovered.",
  "unsupported-newer": "The database is newer.",
  "migration-required": "The database must be migrated.",
  unavailable: "The database cannot be read.",
} as const;
type Status = keyof typeof messages | "healthy";
const codeOf = (status: Status) => `DATABASE_${status.replaceAll("-", "_").toUpperCase()}`;
const health = (status: Status) =>
  status === "healthy"
    ? { status }
    : { status, diagnostic: { code: codeOf(status), message: messages[status] } };

/** One listed Project, with the states of its two databases when it is not healthy. */
function listed(name: Name, canonical: Status = "healthy", runtime: Status = "healthy") {
  const id = ids[name];
  const identity = { storageId: id, generationId: id };
  const calm = canonical === "healthy" && runtime === "healthy";
  return {
    registration: "registered",
    projectId: id,
    name,
    repositoryBindingId: id,
    workspaceId: id,
    access: "not-assessed",
    repositoryLocation: { status: "present" },
    storage: calm
      ? { status: "healthy", ...identity }
      : { status: "safe-mode", ...identity, canonical, runtime },
  };
}

type Call = "list" | "activate" | "switch" | "upgrade";
/** Makes a call's answer from its request; without one the call fails. */
type Make = (request: unknown) => object;

/** The app over chess and beta, with every Project call held until the test answers it. */
async function start(...projects: object[]) {
  const held: Record<Call, Array<(make: Make | undefined) => void>> = {
    list: [],
    activate: [],
    switch: [],
    upgrade: [],
  };
  const calls: string[] = [];
  const hold =
    <Answer,>(call: Call, decode: (answer: object) => Answer) =>
    (request?: unknown) => {
      if (call !== "list") calls.push(`${call} ${JSON.stringify(request)}`);
      return new Promise<Answer>((resolve, reject) => {
        held[call].push((make) => {
          if (make === undefined) reject(new Error(`The ${call} call failed.`));
          else resolve(decode(make(request)));
        });
      });
    };
  let tell = (_status: HarnessStatus): void => undefined;
  exposeApi(
    readyApi({
      listProjects: hold("list", (answer) => decodeStrict(ProjectListResultSchema, answer)),
      activateProject: hold("activate", (answer) =>
        decodeStrict(CanonicalProjectActivationResultSchema, answer),
      ),
      switchProject: hold("switch", (answer) =>
        decodeStrict(CanonicalProjectSwitchResultSchema, answer),
      ),
      // Never answers: once a conversation is read, its message box takes the focus (G26).
      readConversation: () => new Promise(() => undefined),
      chooseRepository: async () => ({ status: "cancelled" }),
      upgradeProject: hold("upgrade", (answer) => decodeStrict(ProjectUpgradeResultSchema, answer)),
      subscribeHarnessStatus: (listener) => {
        tell = listener;
        return () => undefined;
      },
    }),
  );
  render(<App />);
  const user = userEvent.setup();
  const settle = async (call: Call, make: Make | undefined) => {
    await waitFor(() => expect(held[call].length).toBeGreaterThan(0));
    await act(async () => held[call].shift()?.(make));
  };
  const lists = (...next: object[]) =>
    settle("list", () => ({ status: "listed", projects: next, hiddenCount: 0 }));
  await lists(...(projects.length === 0 ? [listed("chess"), listed("beta")] : projects));
  const pressButton = async (name: string) =>
    user.click(await screen.findByRole("button", { name }));
  return {
    user,
    calls,
    pressButton,
    press: (name: Name) => pressButton(`Open Project ${name}`),
    answer: (call: Exclude<Call, "list">, make: Make) => settle(call, make),
    lose: (call: Call) => settle(call, undefined),
    lists,
    refresh: async (...next: object[]) => {
      await pressButton("Refresh");
      await lists(...next);
    },
    reconnect: () => act(async () => tell({ ...readyStatus, attempt: 2 })),
  };
}
type Session = Awaited<ReturnType<typeof start>>;

const opens: Make = (request) => ({
  status: "active",
  request,
  access: "read-write",
  activationId,
  writerGeneration: 1,
});
/** An opening in safe mode, with each database as given. */
const safely =
  (canonical: Status, runtime: Status = "healthy"): Make =>
  (request) => ({
    status: "safe-mode",
    request,
    identity: {
      storageId: null,
      generationId: null,
      canonicalDatabaseLineageId: null,
      runtimeDatabaseLineageId: null,
    },
    canonicalHealth: health(canonical),
    runtimeHealth: health(runtime),
  });
/** An opening that gives no Project. */
const refuses =
  (code: "REGISTRY_BUSY" | "REPOSITORY_NOT_FOUND" | "PROJECT_STORAGE_UNAVAILABLE"): Make =>
  (request) => ({
    status: code === "REPOSITORY_NOT_FOUND" ? "rejected" : "unavailable",
    request,
    diagnostic: { code, message: "Not now.", retryable: true },
  });
const needsUpdate = safely("migration-required");
const updateFails =
  (row: keyof typeof rows): Make =>
  (request) =>
    upgradeResultForRow(decodeStrict(ProjectUpgradeRequestSchema, request), rows[row]);
const upgraded: Make = (request) => ({
  status: "upgraded",
  request,
  sourceGenerationId: ids.chess,
  generationId: ids.beta,
  upgradeId: activationId,
});
const notRequired: Make = (request) => ({ status: "not-required", request });
const notRegistered: Make = (request) => ({ status: "not-registered", request });

const releaseMessage = "Project activation resources could not be released.";
const notReleased =
  (code: string): Make =>
  (request) => ({
    status: "release-failed",
    request,
    diagnostic: { code, message: releaseMessage, retryable: code !== "WRITER_FENCE_STALE" },
  });
/** A switch that answered with its target's opening. */
const switched =
  (target: Make, sourceReleased = true): Make =>
  (request) => ({
    status: "target-result",
    sourceReleased,
    request,
    target: target((request as { to: object }).to),
  });

const centre = () => within(screen.getByRole("region", { name: "Project workspace" }));
/** The elements of the centre's sign: its title, the block that says it, and its section. */
function parts() {
  const title = centre().getByRole("heading", { level: 3 });
  const block = title.parentElement;
  const section = title.closest("section");
  if (block === null || section === null) throw new Error("The title is in no section.");
  return { title, block, section, details: section.querySelector("details") };
}
/** What the centre says outside its closed Details. */
function shown() {
  const { title, block, section } = parts();
  const [word, sentence, ...reference] = [...block.querySelectorAll("p")].map(
    (line) => line.textContent,
  );
  const buttons = within(section)
    .queryAllByRole("button")
    .map((button) => button.textContent);
  return { word, title: title.textContent, sentence, reference, buttons };
}
/** What Details holds, in order: each term, and each text of its value. */
const detailLines = () =>
  [...(parts().details?.querySelectorAll("dt, dd, p") ?? [])].flatMap((line) =>
    line.tagName === "DD" && line.childElementCount > 0
      ? [...line.children].map((part) => part.textContent)
      : [line.textContent],
  );
const alerts = () => screen.queryAllByRole("alert");
const tryAgain = () => centre().getByRole("button", { name: "Try again" });
const noProject = () => centre().getByRole("heading", { level: 2, name: "Choose a Project" });
const progress = () => document.getElementById("ws-progress")?.textContent;

const row = (name: Name) => screen.getByRole("button", { name: `Open Project ${name}` });
/** What a row says, with its solution, and its tone. */
const rowSays = (name: Name) => [
  document.getElementById(row(name).getAttribute("aria-describedby") ?? "")?.textContent,
  row(name).closest("li")?.getAttribute("data-tone"),
];

const notAffected = "Your repository files are not affected.";
const withoutSaving = "Ragnarok opens it without saving, so nothing gets worse.";
const openedWithoutSaving = "Opened without saving. Nothing is written until this is solved.";

/** Opens chess, whose only need is its update, up to that update's answer. */
async function chessUpdating() {
  const app = await start(listed("chess", "migration-required"), listed("beta"));
  await app.press("chess");
  await app.answer("activate", needsUpdate);
  return app;
}
async function chessNotUpdated(why: keyof typeof rows) {
  const app = await chessUpdating();
  await app.answer("upgrade", updateFails(why));
  return app;
}
/** Opens chess and asks for beta, and the harness cannot close chess. */
async function chessNotClosed(code = "WRITER_LEASE_UNLOCK_FAILED") {
  const app = await start();
  await app.press("chess");
  await app.answer("activate", opens);
  await app.press("beta");
  await app.answer("switch", notReleased(code));
  return app;
}
async function chessOpenedWith(...databases: Parameters<typeof safely>) {
  const app = await start();
  await app.press("chess");
  await app.answer("activate", safely(...databases));
  return app;
}

type Shown = ReturnType<typeof shown>;
const mayNotHaveFinished = "The update may not have finished";
const didNotWork = "The update didn't work";
const restart = "Restart Ragnarok, then open this Project again.";

describe("the centre of a Project that does not open normally", () => {
  const states: ReadonlyArray<
    Readonly<{ what: string; reach: () => Promise<unknown>; says: Shown }>
  > = [
    {
      what: "could not be closed, and can be tried again",
      reach: () => chessNotClosed(),
      says: {
        word: "Failed",
        title: "This Project couldn't be closed",
        sentence: "Nothing can be saved in it now. Try again. If that fails, restart Ragnarok.",
        reference: [],
        buttons: ["Try again"],
      },
    },
    {
      what: "could not be closed, and cannot be tried again",
      reach: () => chessNotClosed("WRITER_FENCE_STALE"),
      says: {
        word: "Failed",
        title: "This Project couldn't be closed",
        sentence: "Nothing can be saved in it now. Restart Ragnarok, then open it again.",
        reference: [],
        buttons: [],
      },
    },
    {
      what: "is being updated",
      reach: chessUpdating,
      says: {
        word: "Working",
        title: "Updating saved data…",
        sentence: "This takes a moment. You can open other Projects when it ends.",
        reference: [],
        buttons: [],
      },
    },
    {
      what: "is damaged",
      reach: () => chessOpenedWith("corrupt"),
      says: {
        word: "Broken",
        title: "Saved data is damaged",
        sentence: `${withoutSaving} This version can't repair it. ${notAffected}`,
        reference: ["Reference: DATABASE_CORRUPT"],
        buttons: [],
      },
    },
    {
      what: "has the saved data of another one",
      reach: () => chessOpenedWith("healthy", "identity-conflict"),
      says: {
        word: "Broken",
        title: "Saved data doesn't match",
        sentence: `Ragnarok can't confirm that this saved data is this Project's, so it opens it without saving. ${notAffected}`,
        reference: ["Reference: DATABASE_IDENTITY_CONFLICT"],
        buttons: [],
      },
    },
    {
      what: "misses some saved data",
      reach: () => chessOpenedWith("healthy", "missing"),
      says: {
        word: "Broken",
        title: "Some saved data is missing",
        sentence: `${withoutSaving} This version can't restore it. ${notAffected}`,
        reference: ["Reference: DATABASE_MISSING"],
        buttons: [],
      },
    },
    {
      what: "has an unknown problem",
      reach: () => chessOpenedWith("broken"),
      says: {
        word: "Broken",
        title: "Saved data has an unknown problem",
        sentence: `${withoutSaving} ${notAffected}`,
        reference: ["Reference: DATABASE_BROKEN"],
        buttons: [],
      },
    },
    {
      what: "is in safe mode with both databases healthy",
      reach: () => chessOpenedWith("healthy"),
      says: {
        word: "Broken",
        title: "Saved data has an unknown problem",
        sentence: `${withoutSaving} ${notAffected}`,
        reference: [],
        buttons: [],
      },
    },
    {
      what: "needs repair",
      reach: () => chessOpenedWith("recovery-required"),
      says: {
        word: "Broken",
        title: "Saved data needs repair",
        sentence: `${withoutSaving} This version can't repair it. ${notAffected}`,
        reference: ["Reference: DATABASE_RECOVERY_REQUIRED"],
        buttons: [],
      },
    },
    {
      what: "was saved by a newer version",
      reach: () => chessOpenedWith("unsupported-newer"),
      says: {
        word: "Needs you",
        title: "Saved by a newer Ragnarok",
        sentence:
          "Update Ragnarok to open this Project. Until then it opens without saving, and nothing in it is changed.",
        reference: [],
        buttons: [],
      },
    },
    {
      what: "has runtime data that no update reaches",
      reach: () => chessOpenedWith("healthy", "migration-required"),
      says: {
        word: "Broken",
        title: "Saved data needs an update this version can't make",
        sentence: `${withoutSaving} ${notAffected}`,
        reference: ["Reference: DATABASE_MIGRATION_REQUIRED"],
        buttons: [],
      },
    },
    {
      what: "has a database that cannot be read",
      reach: () => chessOpenedWith("unavailable"),
      says: {
        word: "Failed",
        title: "Saved data can't be read right now",
        sentence: "Nothing was changed. Try again in a moment.",
        reference: [],
        buttons: ["Try again"],
      },
    },
    {
      what: "lost the connection while it was updated",
      reach: () => chessNotUpdated("connectionLost"),
      says: {
        word: "Failed",
        title: mayNotHaveFinished,
        sentence:
          "The connection was lost before the answer came, so Ragnarok can't tell whether the update finished. Try again to find out.",
        reference: [],
        buttons: ["Try again"],
      },
    },
    ...(["backupInvalid", "verificationFailed", "storageUnavailable", "storageBusy"] as const).map(
      (why) => ({
        what: `was not updated and can be tried again (${why})`,
        reach: () => chessNotUpdated(why),
        says: {
          word: "Failed",
          title: "The update didn't finish",
          sentence:
            "Your saved data is as it was before. Try again; if it fails again, the details say why.",
          reference: [],
          buttons: ["Try again"],
        },
      }),
    ),
    ...(["protocolMessageInvalid", "harnessInternalFailure"] as const).map((why) => ({
      what: `was updated with an end that nobody knows (${why})`,
      reach: () => chessNotUpdated(why),
      says: {
        word: "Broken",
        title: mayNotHaveFinished,
        sentence: restart,
        reference: [`Reference: ${rows[why].code}`],
        buttons: [],
      },
    })),
    ...(["alreadyActive", "coordinatorStopped"] as const).map((why) => ({
      what: `was not updated until Ragnarok restarts (${why})`,
      reach: () => chessNotUpdated(why),
      says: {
        word: "Broken",
        title: didNotWork,
        sentence: restart,
        reference: [`Reference: ${rows[why].code}`],
        buttons: [],
      },
    })),
    ...(["unsupported", "notEligible", "storageBroken", "protocolVersionUnsupported"] as const).map(
      (why) => ({
        what: `cannot be updated (${why})`,
        reach: () => chessNotUpdated(why),
        says: {
          word: "Broken",
          title: didNotWork,
          sentence: "Trying again won't help. The reference says why.",
          reference: [`Reference: ${rows[why].code}`],
          buttons: [],
        },
      }),
    ),
  ];

  it.each(states)("B3: says that a Project $what", async ({ reach, says }) => {
    await reach();
    expect(shown()).toEqual(says);
  });

  it("B3: keeps the heading above, and the databases in a closed Details", async () => {
    await chessOpenedWith("corrupt");
    const heading = centre().getByRole("heading", { level: 2, name: "Project chess" });
    expect(heading.id).toBe(workHeadingId);
    expect(heading.tabIndex).toBe(-1);
    const { section, title, details } = parts();
    // Both take the focus from the page, and neither is a stop of Tab.
    expect(title.tabIndex).toBe(-1);
    expect(section.getAttribute("aria-labelledby")).toBe(title.id);
    expect(heading.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toBe("Details");
    expect(detailLines()).toEqual([
      "Access",
      openedWithoutSaving,
      "Project ID",
      ids.chess,
      "Project data Canonical",
      "Damaged",
      messages.corrupt,
      "Working data Runtime",
      "Healthy",
    ]);
    expect(screen.queryByText("Writes unavailable")).toBeNull();
    expect(screen.queryByText(/Safe mode/)).toBeNull();
  });

  it.each([
    ["healthy", "Healthy"],
    ["migration-required", "Needs its update"],
    ["corrupt", "Damaged"],
    ["unsupported-newer", "Saved by a newer version"],
    ["missing", "Missing"],
    ["identity-conflict", "Doesn't match"],
    ["recovery-required", "Needs repair"],
    ["unavailable", "Can't be read now"],
    ["broken", "Unknown problem"],
  ] as const)("B3: calls a database that is %s “%s”", async (status, words) => {
    await chessOpenedWith("corrupt", status);
    const value = parts().details?.querySelectorAll("dl:nth-of-type(2) dd")[1];
    const [word, ...rest] = [...(value?.children ?? [])].map((part) => part.textContent);
    expect(word).toBe(words);
    expect(rest).toEqual(
      status === "healthy" ? [] : [messages[status], `Reference: ${codeOf(status)}`],
    );
  });

  it("B3: asks for no update while the runtime database cannot be read", async () => {
    const app = await chessOpenedWith("migration-required", "unavailable");
    expect(shown().title).toBe("Saved data can't be read right now");
    expect(shown().buttons).toEqual(["Try again"]);
    expect(app.calls.filter((call) => call.startsWith("upgrade"))).toEqual([]);
    expect(detailLines()).toEqual([
      "Access",
      openedWithoutSaving,
      "Project ID",
      ids.chess,
      "Project data Canonical",
      "Needs its update",
      messages["migration-required"],
      "Working data Runtime",
      "Can't be read now",
      messages.unavailable,
      "Reference: DATABASE_UNAVAILABLE",
    ]);
  });

  it("B3: names the worse of two faults, and both in Details", async () => {
    await chessOpenedWith("identity-conflict", "corrupt");
    expect(shown().title).toBe("Saved data is damaged");
    expect(shown().reference).toEqual(["Reference: DATABASE_CORRUPT"]);
    expect(detailLines().slice(4)).toEqual([
      "Project data Canonical",
      "Doesn't match",
      messages["identity-conflict"],
      "Reference: DATABASE_IDENTITY_CONFLICT",
      "Working data Runtime",
      "Damaged",
      messages.corrupt,
    ]);
  });

  it("B3: keeps the code of a Project saved by a newer version in Details, with no alert", async () => {
    await chessOpenedWith("unsupported-newer");
    expect(alerts()).toEqual([]);
    expect(screen.getAllByText(/DATABASE_UNSUPPORTED_NEWER/)).toHaveLength(1);
    expect(detailLines().at(-1)).toBe("Reference: DATABASE_UNSUPPORTED_NEWER");
  });
});

describe("the row and the centre of the same Project", () => {
  it("B4: both name another fault that the opening after the update found", async () => {
    const app = await chessUpdating();
    await app.answer("upgrade", upgraded);
    await app.answer("activate", safely("migration-required", "recovery-required"));
    expect(shown()).toEqual({
      word: "Broken",
      title: "Saved data needs repair",
      sentence: `${withoutSaving} This version can't repair it. ${notAffected}`,
      reference: ["Reference: DATABASE_RECOVERY_REQUIRED"],
      buttons: [],
    });
    expect(detailLines().slice(-2)).toEqual([
      "Project Storage upgrade failed.",
      "Reference: PROJECT_STORAGE_BROKEN",
    ]);
    expect(rowSays("chess")).toEqual(["Needs repair. This version can't repair it.", "broken"]);
  });

  it("B4: says that the data changed with an update, when it then cannot be read", async () => {
    const app = await chessUpdating();
    await app.answer("upgrade", upgraded);
    await app.answer("activate", safely("unavailable"));
    expect(shown().title).toBe("Saved data can't be read right now");
    expect(shown().sentence).toBe("Try again in a moment.");
    expect(rowSays("chess")).toEqual([
      "Data can't be read now. Use Refresh to try again.",
      "blood",
    ]);
    await app.pressButton("Try again");
    await app.answer("activate", safely("unavailable"));
    expect(shown().sentence).toBe("Nothing was changed. Try again in a moment.");
  });

  it("B4: an update that had nothing to do changed nothing", async () => {
    const app = await chessUpdating();
    await app.answer("upgrade", notRequired);
    await app.answer("activate", safely("unavailable"));
    expect(shown().sentence).toBe("Nothing was changed. Try again in a moment.");
  });

  it.each([
    {
      what: "the opening after an update that worked does not answer",
      end: async (app: Session) => {
        await app.answer("upgrade", upgraded);
        await app.answer("activate", refuses("PROJECT_STORAGE_UNAVAILABLE"));
      },
      error: "PROJECT_STORAGE_UNAVAILABLE: Not now.",
      says: ["Didn't finish opening. Open it again to try.", "blood"],
    },
    {
      what: "the opening after an update with nothing to do does not answer",
      end: async (app: Session) => {
        await app.answer("upgrade", notRequired);
        await app.answer("activate", refuses("REGISTRY_BUSY"));
      },
      error: "REGISTRY_BUSY: Not now.",
      says: ["Didn't finish opening. Open it again to try.", "blood"],
    },
    {
      what: "the update finds no saved data",
      end: (app: Session) => app.answer("upgrade", notRegistered),
      error: "This Project is not registered.",
      says: ["No saved data found. This version can't restore it.", "broken"],
    },
  ])("B4: no Project is in view when $what", async ({ end, error, says }) => {
    const app = await chessUpdating();
    await end(app);
    expect(noProject()).toBeTruthy();
    expect(alerts().map((alert) => alert.textContent)).toEqual([error]);
    expect(rowSays("chess")).toEqual(says);
  });

  it("B4: no Project is in view when its new opening finds no saved data", async () => {
    const app = await chessOpenedWith("unavailable");
    await app.pressButton("Try again");
    await app.answer("activate", notRegistered);
    expect(alerts().map((alert) => alert.textContent)).toEqual(["This Project is not registered."]);
    expect(document.activeElement).toBe(noProject());
    expect(rowSays("chess")).toEqual([
      "No saved data found. This version can't restore it.",
      "broken",
    ]);
  });

  it("B4: another Project with no saved data leaves the centre as it is", async () => {
    const app = await chessOpenedWith("unavailable");
    const before = shown();
    await app.press("beta");
    await app.answer("activate", notRegistered);
    expect(shown()).toEqual(before);
    expect(rowSays("beta")[1]).toBe("broken");
  });

  it("B4: the row follows a newer list, and the centre keeps what the opening said", async () => {
    const app = await chessOpenedWith("unavailable");
    const before = shown();
    await app.refresh(listed("chess"), listed("beta"));
    expect(rowSays("chess")).toEqual(["Ready to open", "accepted"]);
    expect(shown()).toEqual(before);
    await app.refresh(listed("chess", "migration-required"), listed("beta"));
    expect(rowSays("chess")).toEqual(["Updates when opened", "accepted"]);
    expect(shown()).toEqual(before);
  });
});

const cannotTell = "Open it to see the details.";

describe("a failed update", () => {
  it("B5: offers a new try when it can work, and runs it once", async () => {
    const app = await chessNotUpdated("verificationFailed");
    expect(document.activeElement).toBe(tryAgain());
    expect(detailLines().slice(-2)).toEqual([
      rows.verificationFailed.message,
      "Reference: PROJECT_UPGRADE_VERIFICATION_FAILED",
    ]);
    expect(screen.getAllByText(/PROJECT_UPGRADE_VERIFICATION_FAILED/)).toHaveLength(1);
    expect(rowSays("chess")).toEqual(["Update didn't finish. Open it again to try.", "blood"]);
    const before = app.calls.length;
    await app.user.keyboard("{Enter}");
    expect(app.calls.slice(before)).toEqual([`upgrade {"projectId":"${ids.chess}"}`]);
    expect(shown().title).toBe("Updating saved data…");
    expect(shown().buttons).toEqual([]);
    expect(document.activeElement).toBe(
      centre().getByRole("heading", { level: 2, name: "Project chess" }),
    );
  });

  it("B5: says it again, in a new alert, when the new try fails in the same way", async () => {
    const app = await chessNotUpdated("verificationFailed");
    const before = shown();
    const { block } = parts();
    await app.pressButton("Try again");
    await app.answer("upgrade", updateFails("verificationFailed"));
    expect(shown()).toEqual(before);
    expect(parts().block).not.toBe(block);
    expect(alerts()).toEqual([parts().block]);
    expect(document.activeElement).toBe(tryAgain());
  });

  it("B5: offers none when it cannot, and the title has the focus", async () => {
    await chessNotUpdated("unsupported");
    expect(shown().reference).toEqual(["Reference: PROJECT_UPGRADE_UNSUPPORTED"]);
    expect(shown().buttons).toEqual([]);
    expect(document.activeElement).toBe(parts().title);
    expect(detailLines().at(-1)).toBe(rows.unsupported.message);
    expect(rowSays("chess")).toEqual(["Update didn't finish", "broken"]);
  });

  it.each([
    { what: "worked", answer: upgraded },
    { what: "had nothing to do", answer: notRequired },
  ])("B5: says that it didn't work when it $what and is still missing", async ({ answer }) => {
    const app = await chessUpdating();
    await app.answer("upgrade", answer);
    await app.answer("activate", needsUpdate);
    expect(shown().title).toBe(didNotWork);
    expect(shown().reference).toEqual(["Reference: PROJECT_STORAGE_BROKEN"]);
    expect(app.calls.filter((call) => call.startsWith("upgrade"))).toHaveLength(1);
    expect(document.activeElement).toBe(parts().title);
    await app.press("beta");
    await app.answer("activate", opens);
    expect(rowSays("chess")).toEqual([`Update didn't finish. ${cannotTell}`, "broken"]);
  });
});

describe("what does not end a failed update", () => {
  const cannot = ["Update didn't finish", "broken"];
  const can = ["Update didn't finish. Open it again to try.", "blood"];
  const due = () => [listed("chess", "migration-required"), listed("beta")];

  const steps: ReadonlyArray<Readonly<{ what: string; happen(app: Session): Promise<unknown> }>> = [
    { what: "Refresh", happen: (app) => app.refresh(...due()) },
    {
      what: "a cancelled Add",
      happen: async (app) => {
        await app.pressButton("Add existing repository");
      },
    },
    {
      what: "a cancelled Remove",
      happen: async (app) => {
        await app.pressButton("Remove chess from list");
        await screen.findByRole("dialog");
        await app.user.keyboard("{Escape}");
        expect(screen.queryByRole("dialog")).toBeNull();
      },
    },
    {
      what: "another Project that does not open",
      happen: async (app) => {
        await app.press("beta");
        await app.answer("activate", refuses("REGISTRY_BUSY"));
      },
    },
    {
      what: "an opening of itself that fails",
      happen: async (app) => {
        await app.press("chess");
        await app.answer("activate", refuses("REGISTRY_BUSY"));
        expect(screen.getByText("REGISTRY_BUSY: Not now.")).toBeTruthy();
      },
    },
  ];
  it.each(steps)("B6: $what keeps it, in the centre and in the row", async ({ happen }) => {
    for (const [why, says] of [
      ["unsupported", cannot],
      ["verificationFailed", can],
    ] as const) {
      const app = await chessNotUpdated(why);
      const before = shown();
      expect(before.title).toBe(why === "unsupported" ? didNotWork : "The update didn't finish");
      const { block } = parts();
      await happen(app);
      expect(shown()).toEqual(before);
      // The same element: nothing reads it out again.
      expect(parts().block).toBe(block);
      expect(rowSays("chess")).toEqual(says);
      cleanup();
    }
  });

  it("B6: a new harness connection ends it", async () => {
    const app = await chessNotUpdated("unsupported");
    await app.reconnect();
    await app.lists(...due());
    expect(noProject()).toBeTruthy();
    expect(rowSays("chess")).toEqual(["Updates when opened", "accepted"]);
  });

  it("B6: an opening that finds the same need runs the update again", async () => {
    const app = await chessNotUpdated("unsupported");
    await app.press("chess");
    expect(shown().title).toBe(didNotWork);
    await app.answer("activate", needsUpdate);
    expect(shown().title).toBe("Updating saved data…");
    expect(rowSays("chess")).toEqual(["Updating…", "frost"]);
    expect(app.calls.filter((call) => call.startsWith("upgrade"))).toHaveLength(2);
  });

  it.each<{ what: string; end(app: Session): Promise<void>; error: string }>([
    {
      what: "works, and the opening after it fails",
      end: async (app) => {
        await app.answer("upgrade", upgraded);
        await app.answer("activate", refuses("REGISTRY_BUSY"));
      },
      error: "REGISTRY_BUSY: Not now.",
    },
    {
      what: "finds no saved data",
      end: (app) => app.answer("upgrade", notRegistered),
      error: "This Project is not registered.",
    },
    {
      what: "gets no answer",
      end: (app) => app.lose("upgrade"),
      error:
        "Project selection could not be confirmed. Refresh the connection before trying again.",
    },
  ])("B6: a new try that $what leaves no Project, and the focus there", async ({ end, error }) => {
    const app = await chessNotUpdated("verificationFailed");
    await app.pressButton("Try again");
    await end(app);
    expect(alerts().map((alert) => alert.textContent)).toEqual([error]);
    expect(document.activeElement).toBe(noProject());
  });
});

const chessToChess = `switch ${JSON.stringify({
  from: { projectId: ids.chess, activationId },
  to: { projectId: ids.chess },
})}`;

describe("a Project that could not be closed", () => {
  const reason = ["Project data Canonical", "Not checked", "Working data Runtime", "Not checked"];

  it("B7: closes and opens it again from the centre", async () => {
    const app = await chessNotClosed();
    expect(detailLines()).toEqual([
      "Access",
      "Nothing can be saved in it now.",
      "Project ID",
      ids.chess,
      ...reason,
      releaseMessage,
      "Reference: WRITER_LEASE_UNLOCK_FAILED",
    ]);
    expect(rowSays("chess")).toEqual([
      "Couldn't be closed. Open it again. If that fails, restart Ragnarok.",
      "blood",
    ]);
    await app.pressButton("Try again");
    expect(app.calls.at(-1)).toBe(chessToChess);
    // While it runs, the button waits and the earlier reason is gone.
    expect(tryAgain().getAttribute("aria-disabled")).toBe("true");
    expect(detailLines().slice(4)).toEqual(reason);
    await app.answer("switch", switched(opens));
    expect(centre().getByText("Read-write")).toBeTruthy();
    expect(document.activeElement).toBe(
      centre().getByRole("heading", { level: 2, name: "Project chess" }),
    );
  });

  it("B7: offers nothing when a new try cannot work, during and after another switch", async () => {
    const app = await chessNotClosed("WRITER_FENCE_STALE");
    const says = ["Couldn't be closed. Restart Ragnarok, then open it again.", "blood"];
    const before = shown();
    expect(before.buttons).toEqual([]);
    expect(rowSays("chess")).toEqual(says);
    await app.press("beta");
    expect(shown()).toEqual(before);
    expect(rowSays("chess")).toEqual(says);
    await app.answer("switch", switched(refuses("PROJECT_STORAGE_UNAVAILABLE"), false));
    expect(shown()).toEqual(before);
    expect(rowSays("chess")).toEqual(says);
  });

  it("B7: says no Project is in view when it closed and did not open", async () => {
    const app = await chessNotClosed();
    await app.pressButton("Try again");
    await app.answer("switch", switched(refuses("PROJECT_STORAGE_UNAVAILABLE")));
    expect(alerts().map((alert) => alert.textContent)).toEqual([
      "PROJECT_STORAGE_UNAVAILABLE: Not now.",
    ]);
    expect(document.activeElement).toBe(noProject());
  });

  it("B7: says it again, in a new alert, when the new try fails too", async () => {
    const app = await chessNotClosed();
    const { block } = parts();
    await app.pressButton("Try again");
    expect(parts().block).toBe(block);
    await app.answer("switch", notReleased("WRITER_LEASE_CLOSE_FAILED"));
    expect(parts().block).not.toBe(block);
    expect(alerts()).toEqual([parts().block]);
    expect(detailLines().at(-1)).toBe("Reference: WRITER_LEASE_CLOSE_FAILED");
    expect(document.activeElement).toBe(tryAgain());
  });
});

describe("data that could not be read", () => {
  it("B8: Try again opens the Project once more", async () => {
    const app = await chessOpenedWith("unavailable");
    // An opening from the list does not take the focus to the centre.
    expect(document.activeElement).not.toBe(tryAgain());
    await app.pressButton("Try again");
    const openChess = `activate {"projectId":"${ids.chess}"}`;
    expect(app.calls).toEqual([openChess, openChess]);
    await app.answer("activate", opens);
    expect(document.activeElement).toBe(
      centre().getByRole("heading", { level: 2, name: "Project chess" }),
    );
    expect(centre().getByText("Read-write")).toBeTruthy();
  });

  it("B8: runs the update when the new opening needs only that", async () => {
    const app = await chessOpenedWith("unavailable");
    await app.pressButton("Try again");
    await app.answer("activate", needsUpdate);
    expect(shown().title).toBe("Updating saved data…");
    expect(app.calls.at(-1)).toBe(`upgrade {"projectId":"${ids.chess}"}`);
  });

  it("B8: says it again, in a new alert, when it still cannot be read", async () => {
    const app = await chessOpenedWith("unavailable");
    const { block } = parts();
    await app.pressButton("Try again");
    await app.answer("activate", safely("unavailable"));
    expect(parts().block).not.toBe(block);
    expect(alerts()).toEqual([parts().block]);
    expect(document.activeElement).toBe(tryAgain());
  });

  it("B8: gives the title the focus when the new opening finds another fault", async () => {
    const app = await chessOpenedWith("unavailable");
    await app.pressButton("Try again");
    await app.answer("activate", safely("corrupt"));
    expect(document.activeElement).toBe(parts().title);
  });

  it.each(["REGISTRY_BUSY", "REPOSITORY_NOT_FOUND"] as const)(
    "B8: keeps the view when the new opening fails (%s)",
    async (code) => {
      const app = await chessOpenedWith("unavailable");
      const before = shown();
      const { block } = parts();
      await app.pressButton("Try again");
      await app.answer("activate", refuses(code));
      expect(screen.getByText(`${code}: Not now.`)).toBeTruthy();
      expect(shown()).toEqual(before);
      expect(parts().block).toBe(block);
      expect(document.activeElement).toBe(tryAgain());
    },
  );

  it("B8: a later opening from the list that fails leaves the focus out of the centre", async () => {
    const app = await chessOpenedWith("unavailable");
    await app.pressButton("Try again");
    await app.answer("activate", safely("unavailable"));
    expect(document.activeElement).toBe(tryAgain());
    await app.press("beta");
    await app.answer("activate", refuses("REGISTRY_BUSY"));
    expect(screen.getByText("REGISTRY_BUSY: Not now.")).toBeTruthy();
    expect(parts().section.contains(document.activeElement)).toBe(false);
  });

  it("B8: waits and sends nothing while a Project opens", async () => {
    const app = await chessOpenedWith("unavailable");
    expect(tryAgain().getAttribute("aria-disabled")).toBeNull();
    await app.press("beta");
    const before = app.calls.length;
    expect(tryAgain().getAttribute("aria-disabled")).toBe("true");
    await app.pressButton("Try again");
    expect(app.calls).toHaveLength(before);
    expect(
      screen.getByText("A Project is being opened or updated. Try again when it finishes."),
    ).toBeTruthy();
  });
});

describe("how a screen reader hears it", () => {
  it("B9: reads a failed update out once, with its title and its sentence", async () => {
    await chessNotUpdated("verificationFailed");
    const { title, sentence } = shown();
    const [alert, ...others] = alerts();
    expect(others).toEqual([]);
    expect(alert).toBe(parts().block);
    expect(alert?.textContent).toContain(title);
    expect(alert?.textContent).toContain(sentence);
  });

  it("B9: leaves a running update to the page's progress paragraph", async () => {
    await chessUpdating();
    expect(progress()).toBe("Updating saved data…");
    const live = centre()
      .getByRole("heading", { level: 3 })
      .closest("section")
      ?.querySelectorAll("[role=alert], [role=status], [aria-live]");
    expect(live).toHaveLength(0);
    expect(alerts()).toEqual([]);
  });
});
