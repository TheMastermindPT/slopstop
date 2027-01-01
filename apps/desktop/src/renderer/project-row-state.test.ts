import {
  CanonicalProjectActivationResultSchema,
  CanonicalProjectSwitchResultSchema,
  decodeStrict,
  type ProjectId,
  ProjectIdSchema,
  type ProjectList,
  ProjectListSchema,
  projectUpgradeDiagnostics,
} from "@slopstop/protocol";
import { describe, expect, it } from "vitest";
import {
  centreState,
  type Finding,
  found,
  type InView,
  newest,
  noFindings,
  type RemovalTold,
  rowDescription,
  rowState,
} from "./project-row-state.js";

const chessId = decodeStrict(ProjectIdSchema, "4a352605-5f71-4ce1-8718-a0588ddf2d56");
const betaId = decodeStrict(ProjectIdSchema, "78277597-5f71-4ce1-8718-a0588ddf2d56");

const healthy = { status: "healthy", storageId: chessId, generationId: chessId };
const safeMode = { ...healthy, status: "safe-mode", runtime: "healthy" };
const present = { status: "present" };

/** The Project chess as a list read gives it. */
function chess(
  storage: object = healthy,
  repositoryLocation: object = present,
  registration: "registered" | "incomplete" = "registered",
) {
  const list: ProjectList = decodeStrict(ProjectListSchema, {
    status: "listed",
    projects: [
      {
        registration,
        projectId: chessId,
        name: "chess",
        repositoryBindingId: chessId,
        workspaceId: chessId,
        access: "not-assessed",
        storage,
        repositoryLocation,
        ...(registration === "incomplete" ? { code: "REGISTRATION_INCOMPLETE" } : {}),
      },
    ],
    hiddenCount: 0,
  });
  const [project] = list.projects;
  if (project === undefined) throw new Error("The list holds no Project.");
  return project;
}
type Listed = ReturnType<typeof chess>;

/** What the window knows beside the list; by default chess is not in view and nothing runs. */
type Around = Readonly<{ view?: InView; updating?: boolean; switchable?: ProjectId }>;

/** The state of the row of chess after these findings. */
function stateAfter(project: Listed, findings: readonly Finding[], around: Around = {}) {
  const after = findings.reduce((known, finding) => found(known, { finding, read: 1 }), noFindings);
  return rowState(newest(project, after), {
    view: around.view,
    updating: around.updating ?? false,
    switchable: around.switchable,
    findings: after,
  });
}

/** The row of a chess that is not in view, after these findings: its tone and all that it says. */
function rowAfter(project: Listed, ...findings: Finding[]) {
  const state = stateAfter(project, findings);
  return { tone: state.tone, line: rowDescription(state) };
}

/** A switch from chess to beta that got no answer: chess may still be open. */
const lost: Finding = { kind: "switch", from: chessId, to: betaId, result: undefined };
const notOpened: Finding = { kind: "not-opened", projectId: chessId };
const notUpdatedWith = (row: keyof typeof projectUpgradeDiagnostics): Finding => ({
  kind: "not-updated",
  projectId: chessId,
  diagnostic: projectUpgradeDiagnostics[row],
});
const notUpdated = notUpdatedWith("verificationFailed");
const damaged = "Saved data is damaged. This version can't repair it. Open it to see the details.";
const noFolder = "Folder not found. Put the folder back, then use Refresh.";
const maybeOpen = "May still be open. Open it again to check.";

const notClosed = "Couldn't be closed. Restart Ragnarok, then open it again.";
const missing = { status: "missing", code: "REPOSITORY_NOT_FOUND" };

/** How an opening of this Project answered. */
const opening = (projectId: ProjectId, answer: object) =>
  decodeStrict(CanonicalProjectActivationResultSchema, { request: { projectId }, ...answer });
const refused = {
  status: "rejected",
  diagnostic: { code: "PROJECT_ALREADY_ACTIVE", message: "Another one is open.", retryable: false },
};
const openedWell = { status: "active", access: "read-write", activationId: chessId };
const databaseHealth = (status: string) =>
  status === "healthy"
    ? { status }
    : {
        status,
        diagnostic: {
          code: `DATABASE_${status.replaceAll("-", "_").toUpperCase()}`,
          message: "It is not healthy.",
        },
      };
/** An opening in safe mode, with each database as given. */
const safely = (canonical: string, runtime = "healthy") => ({
  status: "safe-mode",
  identity: {
    storageId: null,
    generationId: null,
    canonicalDatabaseLineageId: null,
    runtimeDatabaseLineageId: null,
  },
  canonicalHealth: databaseHealth(canonical),
  runtimeHealth: databaseHealth(runtime),
});
/** An opening in safe mode, with a damaged database. */
const damagedIn = (database: "canonical" | "runtime", canonical = "healthy") =>
  database === "canonical" ? safely("corrupt") : safely(canonical, "corrupt");
/** A switch from one Project to the other, with this answer. */
const switchOf = (from: ProjectId, to: ProjectId, answer: object): Finding => ({
  kind: "switch",
  from,
  to,
  result: decodeStrict(CanonicalProjectSwitchResultSchema, {
    request: { from: { projectId: from, activationId: chessId }, to: { projectId: to } },
    ...answer,
  }),
});
const releaseFailedWith = (code: string, retryable: boolean) =>
  switchOf(chessId, betaId, {
    status: "release-failed",
    diagnostic: { code, message: "It was not released.", retryable },
  });
const releaseFailed = releaseFailedWith("PROJECT_STORAGE_RELEASE_FAILED", true);
const releaseIsStale = releaseFailedWith("WRITER_FENCE_STALE", false);

const inSafeMode: InView = { projectId: chessId, mode: "safe-mode" };
const isOpen: InView = { projectId: chessId, mode: "active" };
const databases = (canonical: string, runtime = "healthy") => ({
  ...safeMode,
  canonical,
  runtime,
});
const details = "Open it to see the details.";
const openings = (answer: object): Finding => ({
  kind: "opening",
  result: opening(chessId, answer),
});

describe("what a row says, in few words", () => {
  type Situation = Readonly<{
    what: string;
    project?: Listed;
    findings?: readonly Finding[];
    around?: Around;
    says: readonly [words: string, solution: string | undefined, tone: string];
  }>;
  const situations: Situation[] = [
    {
      what: "could not be closed, and can be tried again",
      findings: [releaseFailed],
      around: { switchable: chessId },
      says: ["Couldn't be closed", "Open it again. If that fails, restart Ragnarok.", "blood"],
    },
    {
      what: "could not be closed, and the same try cannot work",
      findings: [releaseIsStale],
      around: { switchable: chessId },
      says: ["Couldn't be closed", "Restart Ragnarok, then open it again.", "blood"],
    },
    {
      what: "could not be closed, with no activation of it left",
      findings: [releaseFailed],
      around: { switchable: betaId },
      says: ["Couldn't be closed", "Restart Ragnarok, then open it again.", "blood"],
    },
    {
      what: "could not be closed, and its folder is missing",
      project: chess(healthy, missing),
      findings: [releaseFailed],
      around: { switchable: chessId },
      says: ["Couldn't be closed", "Restart Ragnarok, then open it again.", "blood"],
    },
    {
      what: "is being updated",
      project: chess(databases("migration-required")),
      around: { view: inSafeMode, updating: true },
      says: ["Updating…", undefined, "frost"],
    },
    { what: "is open", around: { view: isOpen }, says: ["Open", undefined, "frost"] },
    {
      what: "is open read-only",
      around: { view: { ...isOpen, readOnly: true } },
      says: ["Open, read-only", "Another Ragnarok window is using it.", "frost"],
    },
    {
      what: "was not added to the end",
      project: chess(healthy, present, "incomplete"),
      says: [
        "Adding was interrupted",
        "This version can't finish adding it, so it can't be opened.",
        "broken",
      ],
    },
    {
      what: "has its folder missing",
      project: chess(healthy, missing),
      says: ["Folder not found", "Put the folder back, then use Refresh.", "dim"],
    },
    {
      what: "has its folder missing in front of damaged data",
      project: chess(databases("corrupt"), missing),
      says: ["Folder not found", "Put the folder back, then use Refresh.", "amber"],
    },
    {
      what: "has another folder in its place",
      project: chess(healthy, { status: "changed", code: "REPOSITORY_IDENTITY_CHANGED" }),
      says: [
        "Another folder in its place",
        "Put the original folder back, then use Refresh.",
        "dim",
      ],
    },
    {
      what: "has a file in place of its folder",
      project: chess(healthy, { status: "invalid", code: "OBSERVATION_INVALID" }),
      says: ["A file replaced its folder", "Put the folder back, then use Refresh.", "dim"],
    },
    {
      what: "has a folder that Windows denies",
      project: chess(healthy, { status: "unavailable", code: "REPOSITORY_INACCESSIBLE" }),
      says: [
        "Folder access denied",
        "Check the folder's permissions in Windows, then use Refresh.",
        "dim",
      ],
    },
    {
      what: "is on a drive that cannot be used",
      project: chess(healthy, {
        status: "unavailable",
        code: "IDENTITY_CAPABILITY_UNAVAILABLE",
      }),
      says: [
        "Drive not supported",
        "Ragnarok can't use folders on this drive. Moving the folder makes it a new Project, without these messages.",
        "dim",
      ],
    },
    {
      what: "has a folder that could not be checked",
      project: chess(healthy, { status: "broken", code: "INTERNAL_FAILURE" }),
      says: ["Folder couldn't be checked", "Use Refresh to try again.", "blood"],
    },
    {
      what: "is damaged, not in view",
      project: chess(databases("corrupt")),
      says: ["Saved data is damaged", `This version can't repair it. ${details}`, "broken"],
    },
    {
      what: "is damaged, in view",
      project: chess(databases("corrupt")),
      around: { view: inSafeMode },
      says: ["Saved data is damaged", "This version can't repair it.", "broken"],
    },
    {
      what: "has saved data of another one, not in view",
      project: chess(databases("healthy", "identity-conflict")),
      says: ["Saved data doesn't match", details, "broken"],
    },
    {
      what: "has saved data of another one, in view",
      project: chess(databases("identity-conflict")),
      around: { view: inSafeMode },
      says: ["Saved data doesn't match", undefined, "broken"],
    },
    {
      what: "misses some saved data",
      project: chess(databases("healthy", "missing")),
      says: ["Some saved data is missing", `This version can't restore it. ${details}`, "broken"],
    },
    {
      what: "has an unknown problem",
      project: chess(databases("broken")),
      says: ["Unknown data problem", details, "broken"],
    },
    {
      what: "is in safe mode with both databases healthy, in view",
      project: chess(databases("healthy")),
      around: { view: inSafeMode },
      says: ["Unknown data problem", undefined, "broken"],
    },
    {
      what: "needs repair, and only the list says it",
      project: chess(databases("recovery-required", "recovery-required")),
      says: [
        "Needs repair",
        "Open it again: Ragnarok first clears an interrupted update.",
        "blood",
      ],
    },
    {
      what: "needs repair, and an opening said it",
      findings: [openings(safely("recovery-required"))],
      around: { view: inSafeMode },
      says: ["Needs repair", "This version can't repair it.", "broken"],
    },
    {
      what: "needs repair after an opening, not in view",
      findings: [openings(safely("healthy", "recovery-required"))],
      says: ["Needs repair", `This version can't repair it. ${details}`, "broken"],
    },
    {
      what: "is open while the list says that it needs repair",
      project: chess(databases("recovery-required")),
      around: { view: isOpen },
      says: ["Needs repair", undefined, "blood"],
    },
    {
      what: "was saved by a newer version",
      project: chess(databases("unsupported-newer")),
      says: ["Saved by a newer Ragnarok", "Update Ragnarok to open it.", "amber"],
    },
    {
      what: "has runtime data that no update reaches",
      project: chess(databases("healthy", "migration-required")),
      says: [
        "Update can't run here",
        `This version can't update its saved data. ${details}`,
        "broken",
      ],
    },
    {
      what: "has a database that cannot be read",
      project: chess(databases("unavailable")),
      says: ["Data can't be read now", "Use Refresh to try again.", "blood"],
    },
    {
      what: "has a storage that cannot be read",
      project: chess({ status: "unavailable", code: "PROJECT_STORAGE_UNAVAILABLE" }),
      says: ["Data can't be read now", "Use Refresh to try again.", "blood"],
    },
    {
      what: "has a storage that could not be checked",
      project: chess({ status: "broken", code: "PROJECT_STORAGE_OWNER_FAILED" }),
      says: ["Data couldn't be checked", "Use Refresh to try again.", "blood"],
    },
    {
      what: "has no saved data, as the list says",
      project: chess({ status: "not-registered" }),
      says: ["No saved data found", "This version can't restore it.", "broken"],
    },
    {
      what: "has no saved data, as an opening says",
      findings: [openings({ status: "not-registered" })],
      says: ["No saved data found", "This version can't restore it.", "broken"],
    },
    {
      what: "has no saved data, as its update says",
      project: chess(databases("migration-required")),
      findings: [{ kind: "not-registered", projectId: chessId }],
      says: ["No saved data found", "This version can't restore it.", "broken"],
    },
    {
      what: "may still be open",
      findings: [lost],
      says: ["May still be open", "Open it again to check.", "blood"],
    },
    {
      what: "was not opened",
      findings: [notOpened],
      says: ["Didn't finish opening", "Open it again to try.", "blood"],
    },
    {
      what: "was not updated, and the same update can work",
      project: chess(databases("migration-required")),
      findings: [notUpdated],
      says: ["Update didn't finish", "Open it again to try.", "blood"],
    },
    {
      what: "was not updated, and the same update cannot work, not in view",
      project: chess(databases("migration-required")),
      findings: [notUpdatedWith("unsupported")],
      says: ["Update didn't finish", details, "broken"],
    },
    {
      what: "was not updated, and the same update cannot work, in view",
      project: chess(databases("migration-required")),
      findings: [notUpdatedWith("unsupported")],
      around: { view: inSafeMode },
      says: ["Update didn't finish", undefined, "broken"],
    },
    {
      what: "waits only for its update",
      project: chess(databases("migration-required")),
      says: ["Updates when opened", undefined, "accepted"],
    },
    { what: "has no fault", says: ["Ready to open", undefined, "accepted"] },
  ];

  it.each(situations)("B1: a Project that $what", ({ project, findings, around, says }) => {
    const { words, solution, tone } = stateAfter(project ?? chess(), findings ?? [], around);
    expect([words, solution, tone]).toEqual(says);
  });

  it("B1: keeps a repair that an opening tried broken until something else is said", () => {
    const needsRepair = chess(databases("recovery-required"));
    const tried = openings(safely("recovery-required"));
    const listed = (project: Listed): Finding => ({ kind: "list", projects: [project] });
    /** Each finding is learned after a later list read than the one before it. */
    const after = (...findings: Finding[]) => {
      const known = findings.reduce(
        (before, finding, read) => found(before, { finding, read }),
        noFindings,
      );
      const context = { view: undefined, updating: false, switchable: undefined, findings: known };
      return rowState(newest(needsRepair, known), context).tone;
    };
    expect(after(tried, listed(needsRepair))).toBe("broken");
    expect(after(tried, listed(needsRepair), listed(needsRepair))).toBe("broken");
    // An opening that gave no answer about the data says nothing else.
    expect(after(tried, openings(refused), listed(needsRepair))).toBe("broken");
    expect(after(tried, listed(chess()), listed(needsRepair))).toBe("blood");
    expect(after(tried, listed(chess(databases("corrupt"))), listed(needsRepair))).toBe("blood");
    expect(after(tried, openings(safely("unavailable")), listed(needsRepair))).toBe("blood");
    expect(after(tried, { kind: "new-connection" }, listed(needsRepair))).toBe("blood");
  });

  it("B1: does not let a list read that started before the opening end a tried repair", () => {
    const tried = openings(safely("recovery-required"));
    const older: Finding = { kind: "list", projects: [chess()] };
    const newer: Finding = { kind: "list", projects: [chess(databases("recovery-required"))] };
    const opened = found(noFindings, { finding: tried, read: 2 });
    const known = found(found(opened, { finding: older, read: 2 }), { finding: newer, read: 3 });
    const project = newest(chess(databases("recovery-required")), known);
    const context = { view: undefined, updating: false, switchable: undefined, findings: known };
    expect(rowState(project, context).tone).toBe("broken");
  });
});

describe("the row and the centre of the same Project", () => {
  const statuses = [
    "healthy",
    "corrupt",
    "identity-conflict",
    "missing",
    "broken",
    "recovery-required",
    "unsupported-newer",
    "migration-required",
    "unavailable",
  ] as const;
  const updates = [undefined, ...Object.values(projectUpgradeDiagnostics)];

  /** The tones of the row and of the centre just after this opening and this failed update. */
  function bothAfter(answer: object, diagnostic: (typeof updates)[number]) {
    const result = opening(chessId, answer);
    if (result.status !== "safe-mode") throw new Error("The opening is not in safe mode.");
    const opened = found(noFindings, { finding: { kind: "opening", result }, read: 1 });
    const findings =
      diagnostic === undefined
        ? opened
        : found(opened, {
            finding: { kind: "not-updated", projectId: chessId, diagnostic },
            read: 1,
          });
    const { canonicalHealth: canonical, runtimeHealth: runtime } = result;
    const needsUpdate = canonical.status === "migration-required" && runtime.status === "healthy";
    const context = {
      updating: needsUpdate && diagnostic === undefined,
      switchable: undefined,
      findings,
    };
    const centre = centreState(
      { mode: "safe-mode", projectId: chessId, canonical, runtime, updated: false },
      context,
    );
    const row = rowState(newest(chess(), findings), { ...context, view: inSafeMode });
    return { needsUpdate, centre, row };
  }

  it.each(statuses)("B4: agree on a canonical database that is %s, whatever else", (canonical) => {
    for (const runtime of statuses)
      for (const diagnostic of updates) {
        const { needsUpdate, centre, row } = bothAfter(safely(canonical, runtime), diagnostic);
        const what = `${canonical} / ${runtime} / ${diagnostic?.code}`;
        expect([what, centre.tone]).toEqual([what, row.tone]);
        expect(["amber", "blood", "broken", "frost"]).toContain(centre.tone);
        // An update is offered again only where its last answer says that the same one can work.
        const offersUpdate = needsUpdate && diagnostic?.retryable === true;
        expect([what, centre.action === "update"]).toEqual([what, offersUpdate]);
        // Every button stands beside a failure, and every failure has its button.
        expect([what, centre.action !== undefined]).toEqual([what, centre.tone === "blood"]);
      }
  });

  it.each([
    { code: "WRITER_LEASE_UNLOCK_FAILED", retryable: true, switchable: chessId, action: "open" },
    { code: "WRITER_LEASE_UNLOCK_FAILED", retryable: true, switchable: undefined },
    { code: "WRITER_FENCE_STALE", retryable: false, switchable: chessId },
  ])("B4: agree on a close that failed ($code, $action)", (close) => {
    const { code, retryable, switchable, action } = close;
    const findings = found(noFindings, { finding: releaseFailedWith(code, retryable), read: 1 });
    const context = { updating: false, switchable, findings };
    const centre = centreState(
      { mode: "release-failed", projectId: chessId, diagnostic: undefined },
      context,
    );
    const view: InView = { projectId: chessId, mode: "release-failed" };
    expect(centre.tone).toBe(rowState(chess(), { ...context, view }).tone);
    expect(centre.action).toBe(action);
  });
});

describe("what the window remembers of an open Project", () => {
  it.each([
    { what: "could not be closed", bad: releaseFailed, line: notClosed },
    { what: "may still be open", bad: lost, line: maybeOpen },
  ])("B11: a Project that $what stays so until an opening works", ({ bad, line }) => {
    const beta: Finding = { kind: "opening", result: opening(betaId, refused) };
    const itself: Finding = { kind: "opening", result: opening(chessId, refused) };
    const list: Finding = { kind: "list", projects: [chess()] };
    for (const later of [[], [list], [beta], [itself], [notOpened]])
      expect(rowAfter(chess(), bad, ...later)).toEqual({ tone: "blood", line });
    const works: Finding = { kind: "opening", result: opening(betaId, damagedIn("canonical")) };
    expect(rowAfter(chess(), bad, works)).toEqual({ tone: "accepted", line: "Ready to open" });
  });

  it("B11: a Project that could not be closed says so before any fault", () => {
    const says = { tone: "blood", line: notClosed };
    expect(rowAfter(chess(healthy, missing), releaseFailed)).toEqual(says);
    expect(rowAfter(chess({ ...safeMode, canonical: "corrupt" }), releaseFailed)).toEqual(says);
  });

  it("B11: a switch that does not say whether it released the open Project released it", () => {
    const target = opening(chessId, damagedIn("canonical"));
    const answer = switchOf(betaId, chessId, { status: "target-result", target });
    expect(rowAfter(chess(), answer)).toEqual({ tone: "broken", line: damaged });
  });
});

const removalOf = (projectId: ProjectId, told: RemovalTold): Finding => ({
  kind: "removal",
  projectId,
  told,
});

describe("what a removal proves of the Project that may still be open", () => {
  const betaMaybeOpen: Finding = { kind: "switch", from: betaId, to: chessId, result: undefined };
  const ready = { tone: "accepted", line: "Ready to open" };
  const doubt = { tone: "blood", line: maybeOpen };
  const diagnostic = {
    code: "PROJECT_STORAGE_RELEASE_FAILED",
    message: "No.",
    retryable: true,
  } as const;

  it.each([
    { told: { kind: "closed" }, row: ready },
    { told: { kind: "held" }, row: ready },
    { told: { kind: "not-closed", diagnostic }, row: ready },
    { told: { kind: "not-held" }, row: doubt },
  ] as const)("B21: $told.kind about another Project leaves $row.line", ({ told, row }) => {
    expect(rowAfter(chess(), lost, removalOf(betaId, told))).toEqual(row);
  });

  it.each([{ kind: "closed" }, { kind: "not-held" }] as const)(
    "B18: $kind forgets its failed close and its failed try",
    (told) => {
      expect(rowAfter(chess(), releaseFailed, notOpened, removalOf(chessId, told))).toEqual(ready);
    },
  );

  it.each([{ kind: "held" }, { kind: "unconfirmed" }] as const)(
    "B22: $kind leaves a failed close as it was known, else a doubt",
    (told) => {
      const after = removalOf(chessId, told);
      expect(rowAfter(chess(), releaseFailed, after)).toEqual({ tone: "blood", line: notClosed });
      expect(rowAfter(chess(), after)).toEqual(doubt);
      expect(rowAfter(chess(), betaMaybeOpen, after)).toEqual(doubt);
    },
  );
});

describe("what an opening in safe mode proves", () => {
  it.each([
    { what: "its runtime database is damaged", answer: damagedIn("runtime") },
    {
      what: "its runtime database is damaged beside an update that waits",
      answer: damagedIn("runtime", "migration-required"),
    },
  ])("B6: shows that $what", ({ answer }) => {
    const found: Finding = { kind: "opening", result: opening(chessId, answer) };
    expect(rowAfter(chess(), found)).toEqual({ tone: "broken", line: damaged });
  });

  it("B9: has no folder fault left once the Project opened in safe mode", () => {
    const found: Finding = {
      kind: "opening",
      result: opening(chessId, damagedIn("canonical")),
    };
    expect(rowAfter(chess(healthy, missing), found)).toEqual({ tone: "broken", line: damaged });
  });

  it("B9: keeps its folder fault when an answer finds no saved data, which proves no folder", () => {
    const found: Finding = { kind: "not-registered", projectId: chessId };
    expect(rowAfter(chess(healthy, missing), found)).toEqual({ tone: "amber", line: noFolder });
  });
});

describe("a row's state: which line speaks", () => {
  it.each([
    { what: "that may be open", finding: lost },
    { what: "that was not opened", finding: notOpened },
    { what: "that was not updated", finding: notUpdated },
  ])("B9: a known fault speaks before a Project $what", ({ finding }) => {
    const corrupt = chess({ ...safeMode, canonical: "corrupt" });
    expect(rowAfter(corrupt, finding)).toEqual({ tone: "broken", line: damaged });
    const moved = chess({ ...safeMode, canonical: "migration-required" }, missing);
    expect(rowAfter(moved, finding)).toEqual({ tone: "amber", line: noFolder });
  });

  it("B2: a folder fault is dim only when nothing else is wrong", () => {
    const rowOf = (storage: object, ...findings: Finding[]) =>
      rowAfter(chess(storage, missing), ...findings);
    const dim = { tone: "dim", line: noFolder };
    const updateDue = { ...safeMode, canonical: "migration-required" };
    expect(rowOf(healthy)).toEqual(dim);
    expect(rowOf(updateDue)).toEqual(dim);
    // An update that failed is over once the list says that none is missing.
    expect(rowOf(healthy, notUpdated)).toEqual(dim);
    expect(rowOf(updateDue, notUpdated)).toEqual({ tone: "amber", line: noFolder });
  });

  it.each([
    { order: "before", findings: [lost, notOpened] },
    { order: "after", findings: [notOpened, lost] },
  ])("B11: may still be open, with a failed try learned $order it", ({ findings }) => {
    expect(rowAfter(chess(), ...findings)).toEqual({ tone: "blood", line: maybeOpen });
  });

  it("B5: has no update to try again once the list says that it is ready", () => {
    expect(rowAfter(chess(), notUpdated)).toEqual({ tone: "accepted", line: "Ready to open" });
    expect(rowAfter(chess({ ...safeMode, canonical: "migration-required" }), notUpdated)).toEqual({
      tone: "blood",
      line: "Update didn't finish. Open it again to try.",
    });
  });
});

describe("what ends the memory of a failed update", () => {
  const updateDue = chess(databases("migration-required"));
  const failed = {
    tone: "broken",
    line: "Update didn't finish. Open it to see the details.",
  };
  const calm = { tone: "accepted", line: "Updates when opened" };
  const refusedUpdate = notUpdatedWith("unsupported");
  const betaOpens: Finding = { kind: "opening", result: opening(betaId, safely("corrupt")) };
  const diagnostic = {
    code: "PROJECT_STORAGE_RELEASE_FAILED",
    message: "No.",
    retryable: true,
  } as const;

  it.each<{ what: string; later: Finding }>([
    { what: "a list read", later: { kind: "list", projects: [updateDue] } },
    { what: "an opening of it that fails", later: openings(refused) },
    { what: "an opening of it with no answer", later: notOpened },
    { what: "another Project's opening", later: betaOpens },
    { what: "a doubt whether it is open", later: lost },
    { what: "a removal that finds it held", later: removalOf(chessId, { kind: "held" }) },
    { what: "a removal that nobody confirms", later: removalOf(chessId, { kind: "unconfirmed" }) },
    { what: "another Project's removal", later: removalOf(betaId, { kind: "not-held" }) },
  ])("B6: $what keeps it", ({ later }) => {
    expect(rowAfter(updateDue, refusedUpdate, later)).toEqual(failed);
  });

  it.each<{ what: string; later: Finding }>([
    { what: "an opening in safe mode", later: openings(safely("migration-required")) },
    { what: "a new update of it", later: { kind: "update-started", projectId: chessId } },
    { what: "a removal that closed it", later: removalOf(chessId, { kind: "closed" }) },
    { what: "a removal of a Project not held", later: removalOf(chessId, { kind: "not-held" }) },
    { what: "a new harness connection", later: { kind: "new-connection" } },
  ])("B6: $what ends it", ({ later }) => {
    expect(rowAfter(updateDue, refusedUpdate, later)).toEqual(calm);
  });

  it("B6: an opening that answers active ends it", () => {
    expect(rowAfter(updateDue, refusedUpdate)).toEqual(failed);
    const opens = openings({ ...openedWell, writerGeneration: 1 });
    const after = [refusedUpdate, opens, { kind: "list", projects: [updateDue] } as const];
    const known = after.reduce(
      (before, finding, read) => found(before, { finding, read }),
      noFindings,
    );
    const context = { view: undefined, updating: false, switchable: undefined, findings: known };
    expect(rowState(newest(updateDue, known), context).tone).toBe("accepted");
  });

  it("B6: is kept behind a close that failed", () => {
    const release = removalOf(chessId, { kind: "not-closed", diagnostic });
    const nothingHeld = removalOf(betaId, { kind: "closed" });
    expect(rowAfter(updateDue, refusedUpdate, release).line).toBe(notClosed);
    expect(rowAfter(updateDue, refusedUpdate, release, nothingHeld)).toEqual(failed);
  });
});
