import {
  CanonicalProjectActivationResultSchema,
  CanonicalProjectSwitchResultSchema,
  decodeStrict,
  type ProjectId,
  ProjectIdSchema,
  type ProjectList,
  ProjectListSchema,
} from "@slopstop/protocol";
import { describe, expect, it } from "vitest";
import {
  type Finding,
  found,
  newest,
  noFindings,
  type RemovalTold,
  rowState,
} from "./project-row-state.js";

const chessId = decodeStrict(ProjectIdSchema, "4a352605-5f71-4ce1-8718-a0588ddf2d56");
const betaId = decodeStrict(ProjectIdSchema, "78277597-5f71-4ce1-8718-a0588ddf2d56");

const healthy = { status: "healthy", storageId: chessId, generationId: chessId };
const safeMode = { ...healthy, status: "safe-mode", runtime: "healthy" };

/** The Project chess as a list read gives it. */
function chess(storage: object = healthy, repositoryLocation: object = { status: "present" }) {
  const list: ProjectList = decodeStrict(ProjectListSchema, {
    status: "listed",
    projects: [
      {
        registration: "registered",
        projectId: chessId,
        name: "chess",
        repositoryBindingId: chessId,
        workspaceId: chessId,
        access: "not-assessed",
        storage,
        repositoryLocation,
      },
    ],
    hiddenCount: 0,
  });
  const [project] = list.projects;
  if (project === undefined) throw new Error("The list holds no Project.");
  return project;
}

/** The row of a chess that is not in view, after these findings. */
function rowAfter(project: ReturnType<typeof chess>, ...findings: Finding[]) {
  const after = findings.reduce((known, finding) => found(known, { finding, read: 1 }), noFindings);
  return rowState(newest(project, after), { view: undefined, updating: false, findings: after });
}

/** A switch from chess to beta that got no answer: chess may still be open. */
const lost: Finding = { kind: "switch", from: chessId, to: betaId, result: undefined };
const notOpened: Finding = { kind: "not-opened", projectId: chessId };
const notUpdated: Finding = { kind: "not-updated", projectId: chessId };
const damaged = "Saved data is damaged. Open it to see why.";
const noFolder = "Folder not found. Put it back, then use Refresh.";
const maybeOpen = "It may still be open. Open it again to check.";

const notClosed = "Couldn't be closed. Nothing can be saved in it.";
const missing = { status: "missing", code: "REPOSITORY_NOT_FOUND" };

/** How an opening of this Project answered. */
const opening = (projectId: ProjectId, answer: object) =>
  decodeStrict(CanonicalProjectActivationResultSchema, { request: { projectId }, ...answer });
const refused = {
  status: "rejected",
  diagnostic: { code: "PROJECT_ALREADY_ACTIVE", message: "Another one is open.", retryable: false },
};
/** An opening in safe mode, with a damaged database. */
const damagedIn = (database: "canonical" | "runtime", canonical = "healthy") => {
  const health = (status: string) =>
    status === "healthy"
      ? { status }
      : {
          status,
          diagnostic: {
            code: `DATABASE_${status.replaceAll("-", "_").toUpperCase()}`,
            message: "It is not healthy.",
          },
        };
  return {
    status: "safe-mode",
    identity: {
      storageId: null,
      generationId: null,
      canonicalDatabaseLineageId: null,
      runtimeDatabaseLineageId: null,
    },
    canonicalHealth: health(database === "canonical" ? "corrupt" : canonical),
    runtimeHealth: health(database === "runtime" ? "corrupt" : "healthy"),
  };
};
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
const releaseFailed = switchOf(chessId, betaId, {
  status: "release-failed",
  diagnostic: {
    code: "PROJECT_STORAGE_RELEASE_FAILED",
    message: "It was not released.",
    retryable: true,
  },
});

describe("what the window remembers of an open Project", () => {
  it.each([
    { what: "could not be closed", bad: releaseFailed, line: notClosed },
    { what: "may still be open", bad: lost, line: maybeOpen },
  ])("B11: a Project that $what stays so until an opening works", ({ bad, line }) => {
    const beta: Finding = { kind: "opening", result: opening(betaId, refused) };
    const itself: Finding = { kind: "opening", result: opening(chessId, refused) };
    for (const later of [[], [{ kind: "list" } as const], [beta], [itself], [notOpened]])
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
      line: "Not updated yet. Open it again to try.",
    });
  });
});
