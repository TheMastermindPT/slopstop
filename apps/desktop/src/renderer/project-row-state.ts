import type {
  CanonicalProjectActivationResult,
  CanonicalProjectSwitchResult,
  ProjectDatabaseHealth,
  ProjectId,
  ReleaseFailureDiagnostic,
} from "@slopstop/protocol";
import type { Entry } from "./projects-list.js";
import { onlyUpdateMissing, type UpdateProblem } from "./use-project-upgrade.js";

/**
 * What kind of state a Project is in (D9). Calm: `accepted` is ready or updates itself, `frost` is
 * open or working. A fault: only the person can solve `amber`; `blood` failed, and Refresh or a new
 * try can solve it; `broken` should not happen and neither of them repairs it. `dim` is a folder
 * that waits for the person while nothing else is wrong.
 */
type Tone = "accepted" | "frost" | "amber" | "blood" | "broken" | "dim";

/** What a row says: how the Project is, in few words, and what to do about it, when there is. */
export type RowState = Readonly<{ tone: Tone; words: string; solution: string | undefined }>;

/** The words of a row as the owner keeps them; `more` also says that opening it tells more. */
type RowText = Readonly<{ tone: Tone; words: string; solution?: string; more?: true }>;

/** A row's words and its solution as sentences: the description of its button. */
export const rowDescription = ({ words, solution }: RowState): string =>
  solution === undefined ? words : `${words}. ${solution}`;

/** How the list names an interrupted add; the add flow's outcome quotes it. */
export const interruptedAdd = "Adding was interrupted";

type Folder = Entry["repositoryLocation"];
type FolderUnavailable = Extract<Folder, { status: "unavailable" }>;

const folderBack = "Put the folder back, then use Refresh.";
const refreshAgain = "Use Refresh to try again.";

const folderFaults = {
  missing: { tone: "amber", words: "Folder not found", solution: folderBack },
  changed: {
    tone: "amber",
    words: "Another folder in its place",
    solution: "Put the original folder back, then use Refresh.",
  },
  invalid: { tone: "amber", words: "A file replaced its folder", solution: folderBack },
  broken: { tone: "blood", words: "Folder couldn't be checked", solution: refreshAgain },
} satisfies Record<
  Exclude<Folder["status"], "present" | "not-bound" | FolderUnavailable["status"]>,
  RowText
>;

const unavailableFolders = {
  REPOSITORY_INACCESSIBLE: {
    tone: "amber",
    words: "Folder access denied",
    solution: "Check the folder's permissions in Windows, then use Refresh.",
  },
  IDENTITY_CAPABILITY_UNAVAILABLE: {
    tone: "amber",
    words: "Drive not supported",
    solution:
      "Ragnarok can't use folders on this drive. Moving the folder makes it a new Project, without these messages.",
  },
} satisfies Record<FolderUnavailable["code"], RowText>;

function folderFault(folder: Folder): RowText | undefined {
  if (folder.status === "present" || folder.status === "not-bound") return undefined;
  return folder.status === "unavailable"
    ? unavailableFolders[folder.code]
    : folderFaults[folder.status];
}

type Unhealthy = Exclude<ProjectDatabaseHealth["status"], "healthy">;
type StorageFault = Extract<Entry["storage"]["status"], "broken" | "not-registered">;
type CloseFailure = "not-closed-again" | "not-closed";
type UpdateFailure =
  | "update-lost"
  | "update-failed"
  | "update-unknown"
  | "update-restart"
  | "update-refused";

/** What the centre can show of a Project that does not open normally; its row says it too. */
type Condition = CloseFailure | "updating" | Unhealthy | UpdateFailure;

/** The kinds of state of the centre: it needs the person, it failed, it is broken, it works. */
export type CentreTone = Extract<Tone, "amber" | "blood" | "broken" | "frost">;
/** How a condition reads in both places. One tone for both, so they cannot disagree. */
type ConditionText = RowText & Readonly<{ tone: CentreTone; title: string; sentence: string }>;

const notClosed = {
  tone: "blood",
  words: "Couldn't be closed",
  title: "This Project couldn't be closed",
} as const;
const notUpdated = "Update didn't finish";
const canTryUpdate = {
  tone: "blood",
  words: notUpdated,
  solution: "Open it again to try.",
} as const;
const cannotUpdate = { tone: "broken", words: notUpdated, more: true } as const;
const cannotRepair = "This version can't repair it.";
const cannotRestore = "This version can't restore it.";
const withoutSaving = "Ragnarok opens it without saving, so nothing gets worse.";
const notAffected = "Your repository files are not affected.";
const mayNotHaveFinished = "The update may not have finished";
const didNotWork = "The update didn't work";
const restartAndOpen = "Restart Ragnarok, then open this Project again.";

/** The one owner of how each condition looks and reads, in the row and in the centre. */
const conditions = {
  "not-closed-again": {
    ...notClosed,
    solution: "Open it again. If that fails, restart Ragnarok.",
    sentence: "Nothing can be saved in it now. Try again. If that fails, restart Ragnarok.",
  },
  "not-closed": {
    ...notClosed,
    solution: "Restart Ragnarok, then open it again.",
    sentence: "Nothing can be saved in it now. Restart Ragnarok, then open it again.",
  },
  updating: {
    tone: "frost",
    words: "Updating…",
    title: "Updating saved data…",
    sentence: "This takes a moment. You can open other Projects when it ends.",
  },
  corrupt: {
    tone: "broken",
    words: "Saved data is damaged",
    solution: cannotRepair,
    more: true,
    title: "Saved data is damaged",
    sentence: `${withoutSaving} ${cannotRepair} ${notAffected}`,
  },
  "identity-conflict": {
    tone: "broken",
    words: "Saved data doesn't match",
    more: true,
    title: "Saved data doesn't match",
    sentence: `Ragnarok can't confirm that this saved data is this Project's, so it opens it without saving. ${notAffected}`,
  },
  missing: {
    tone: "broken",
    words: "Some saved data is missing",
    solution: cannotRestore,
    more: true,
    title: "Some saved data is missing",
    sentence: `${withoutSaving} ${cannotRestore} ${notAffected}`,
  },
  broken: {
    tone: "broken",
    words: "Unknown data problem",
    more: true,
    title: "Saved data has an unknown problem",
    sentence: `${withoutSaving} ${notAffected}`,
  },
  // Each opening first clears an interrupted update, so one that still says this cannot help.
  "recovery-required": {
    tone: "broken",
    words: "Needs repair",
    solution: cannotRepair,
    more: true,
    title: "Saved data needs repair",
    sentence: `${withoutSaving} ${cannotRepair} ${notAffected}`,
  },
  "unsupported-newer": {
    tone: "amber",
    words: "Saved by a newer Ragnarok",
    solution: "Update Ragnarok to open it.",
    title: "Saved by a newer Ragnarok",
    sentence:
      "Update Ragnarok to open this Project. Until then it opens without saving, and nothing in it is changed.",
  },
  "migration-required": {
    tone: "broken",
    words: "Update can't run here",
    solution: "This version can't update its saved data.",
    more: true,
    title: "Saved data needs an update this version can't make",
    sentence: `${withoutSaving} ${notAffected}`,
  },
  unavailable: {
    tone: "blood",
    words: "Data can't be read now",
    solution: refreshAgain,
    title: "Saved data can't be read right now",
    sentence: "Nothing was changed. Try again in a moment.",
  },
  "update-lost": {
    ...canTryUpdate,
    title: mayNotHaveFinished,
    sentence:
      "The connection was lost before the answer came, so Ragnarok can't tell whether the update finished. Try again to find out.",
  },
  "update-failed": {
    ...canTryUpdate,
    title: "The update didn't finish",
    sentence:
      "Your saved data is as it was before. Try again; if it fails again, the details say why.",
  },
  "update-unknown": { ...cannotUpdate, title: mayNotHaveFinished, sentence: restartAndOpen },
  "update-restart": { ...cannotUpdate, title: didNotWork, sentence: restartAndOpen },
  "update-refused": {
    ...cannotUpdate,
    title: didNotWork,
    sentence: "Trying again won't help. The reference says why.",
  },
} as const satisfies Record<Condition, ConditionText>;

/** What the page says while a Project's update runs: the centre and the progress paragraph. */
export const updatingText = conditions.updating.title;

/** Faults of the whole storage: the centre never shows one, since such a Project does not open. */
const storageFaults = {
  broken: { tone: "blood", words: "Data couldn't be checked", solution: refreshAgain },
  "not-registered": { tone: "broken", words: "No saved data found", solution: cannotRestore },
} as const satisfies Record<StorageFault, RowText>;

/** Of two databases at fault, the one with the lower number speaks: it is the worse one. */
const faultOrder = {
  corrupt: 1,
  "identity-conflict": 2,
  missing: 3,
  broken: 4,
  "recovery-required": 5,
  "unsupported-newer": 6,
  "migration-required": 7,
  unavailable: 8,
} as const satisfies Record<Unhealthy, number>;

type Listed = Entry["storage"];
type ListedSafeMode = Extract<Listed, { status: "safe-mode" }>;
/** The state of a Project's saved data, as a list or an opening gives it. */
type Storage =
  | Readonly<{ status: Exclude<Listed["status"], "safe-mode"> }>
  | Readonly<Pick<ListedSafeMode, "status" | "canonical" | "runtime">>;
/** What a row needs of its Project: the newest state of its data and its folder. */
type Known = Pick<Entry, "projectId" | "registration" | "repositoryLocation"> &
  Readonly<{ storage: Storage }>;

/** One of a Project's two databases. */
export type Database = "canonical" | "runtime";
type DatabaseFault = Readonly<{ database: Database; status: Unhealthy }>;

/**
 * The faults of the two databases, the worst first. The canonical database's own update is no
 * fault; the runtime database has none to wait for.
 */
function databaseFaults(
  canonical: ProjectDatabaseHealth["status"],
  runtime: ProjectDatabaseHealth["status"],
): DatabaseFault[] {
  const faults: DatabaseFault[] = [];
  if (canonical !== "healthy" && canonical !== "migration-required")
    faults.push({ database: "canonical", status: canonical });
  if (runtime !== "healthy") faults.push({ database: "runtime", status: runtime });
  return faults.sort((one, other) => faultOrder[one.status] - faultOrder[other.status]);
}

/**
 * What is wrong with data in safe mode; nothing when only the Project's own update is missing. In
 * safe mode with no fault named, the problem is unknown.
 */
function safeModeFault(
  canonical: ProjectDatabaseHealth["status"],
  runtime: ProjectDatabaseHealth["status"],
): Unhealthy | undefined {
  if (onlyUpdateMissing(canonical, runtime)) return undefined;
  return databaseFaults(canonical, runtime)[0]?.status ?? "broken";
}

const needsRepair = (storage: Storage): boolean =>
  storage.status === "safe-mode" &&
  (storage.canonical === "recovery-required" || storage.runtime === "recovery-required");

/**
 * A registered Project opens while its repository is present; a Project without a repository
 * opens in safe mode (to update or recover it) and, once healthy, read-write.
 */
export function canOpen(project: Known): boolean {
  if (project.registration === "registered") return project.repositoryLocation.status === "present";
  return (
    project.registration === "unbound" &&
    (project.storage.status === "safe-mode" || project.storage.status === "healthy")
  );
}

/** The Project the centre shows: active, in safe mode, or still there after a failed release. */
export type InView = Readonly<{
  projectId: ProjectId;
  mode: "active" | "safe-mode" | "release-failed";
  /** Whether an active Project is open read-only. */
  readOnly?: boolean;
}>;

/** A close that failed, and whether the same try can work; or one that nobody confirmed. */
type HeldClose =
  | Readonly<{ close: "not-closed"; retryable: boolean }>
  | Readonly<{ close: "maybe-open" }>;

/**
 * What the window found by itself, beside the list it read: it remembers it until a later answer
 * or a new harness connection.
 */
export type Findings = Readonly<{
  /**
   * The one Project that the harness may still hold after a close that failed or that nobody
   * confirmed. The harness holds one Project at a time.
   */
  held: (Readonly<{ projectId: ProjectId }> & HeldClose) | undefined;
  /** Each Project whose last opening failed. It never replaces `held`, nor `held` it. */
  notOpened: ReadonlySet<ProjectId>;
  /**
   * For each Project, how its last update failed. Only a new answer about that update ends it: the
   * next update, an opening that works, or a proof that the harness does not hold the Project.
   */
  notUpdated: ReadonlyMap<ProjectId, UpdateProblem>;
  /**
   * For each Project, the state of its saved data that an opening or an update gave. An opening
   * also proves that the folder is there. A list read that started later, so with a higher number,
   * replaces it.
   */
  seen: ReadonlyMap<ProjectId, Readonly<{ storage: Storage; read: number }>>;
  /**
   * The Projects that an opening left in need of repair, with the number of the list read before
   * it: a later list that says the same again is no news, so the row stays broken.
   */
  repairTried: ReadonlyMap<ProjectId, number>;
}>;

export const noFindings: Findings = {
  held: undefined,
  notOpened: new Set(),
  notUpdated: new Map(),
  seen: new Map(),
  repairTried: new Map(),
};

/** A switch from the open Project to another; its result is `undefined` when the call failed. */
type SwitchFinding = Readonly<{
  kind: "switch";
  from: ProjectId;
  to: ProjectId;
  result: CanonicalProjectSwitchResult | undefined;
}>;

/**
 * What a removal proves of the Project it was about.
 * `closed`: this request closed it, so the harness holds no Project now.
 * `not-held`: the harness does not hold it.
 * `not-closed`: the harness holds it, and its close failed.
 * `held`: the harness holds it.
 * `unconfirmed`: a removal that closes it ended, and nobody knows how.
 */
export type RemovalTold =
  | Readonly<{ kind: "closed" | "not-held" | "held" | "unconfirmed" }>
  | Readonly<{ kind: "not-closed"; diagnostic: ReleaseFailureDiagnostic }>;

/** One answer that the window got. */
export type Finding =
  /** A read of the list answered. */
  | Readonly<{ kind: "list"; projects: readonly Pick<Entry, "projectId" | "storage">[] }>
  /** An opening that is no switch answered. */
  | Readonly<{ kind: "opening"; result: CanonicalProjectActivationResult }>
  | SwitchFinding
  /** A call of the try failed. */
  | Readonly<{ kind: "not-opened"; projectId: ProjectId }>
  /** An update of the Project starts. */
  | Readonly<{ kind: "update-started"; projectId: ProjectId }>
  /** Its update did not work. */
  | Readonly<{ kind: "not-updated"; projectId: ProjectId; diagnostic: UpdateProblem }>
  /** Its update answered that the harness has no saved data of it. */
  | Readonly<{ kind: "not-registered"; projectId: ProjectId }>
  /** A removal ended. */
  | Readonly<{ kind: "removal"; projectId: ProjectId; told: RemovalTold }>
  | Readonly<{ kind: "new-connection" }>;

function without<Value>(map: ReadonlyMap<ProjectId, Value>, projectId: ProjectId) {
  const rest = new Map(map);
  rest.delete(projectId);
  return rest;
}

const withNotOpened = (findings: Findings, projectId: ProjectId): Findings => ({
  ...findings,
  notOpened: new Set(findings.notOpened).add(projectId),
});

/** Forgets the failed tries of a Project: its last opening and its last update. */
function withoutFailures(findings: Findings, projectId: ProjectId): Findings {
  const notOpened = new Set(findings.notOpened);
  notOpened.delete(projectId);
  return { ...findings, notOpened, notUpdated: without(findings.notUpdated, projectId) };
}

const withSeen = (
  findings: Findings,
  projectId: ProjectId,
  seen: Readonly<{ storage: Storage; read: number }>,
): Findings => ({ ...findings, seen: new Map(findings.seen).set(projectId, seen) });

/** An answer that the harness has no saved data of a Project: a fact about its data. */
const afterNotRegistered = (findings: Findings, projectId: ProjectId, read: number): Findings =>
  withSeen(withNotOpened(findings, projectId), projectId, {
    storage: { status: "not-registered" },
    read,
  });

/** An opening that answered active or safe mode proves that the harness holds no other Project. */
function afterOpening(
  findings: Findings,
  result: CanonicalProjectActivationResult,
  read: number,
): Findings {
  const { projectId } = result.request;
  if (result.status === "not-registered") return afterNotRegistered(findings, projectId, read);
  if (result.status !== "active" && result.status !== "safe-mode")
    return withNotOpened(findings, projectId);
  const storage: Storage =
    result.status === "active"
      ? { status: "healthy" }
      : {
          status: "safe-mode",
          canonical: result.canonicalHealth.status,
          runtime: result.runtimeHealth.status,
        };
  const others = without(findings.repairTried, projectId);
  return {
    ...withSeen(withoutFailures(findings, projectId), projectId, { storage, read }),
    held: undefined,
    repairTried: needsRepair(storage) ? others.set(projectId, read) : others,
  };
}

/** A close that nobody confirmed; one already known to have failed stays known. */
const unconfirmed = ({ held }: Findings, projectId: ProjectId): Findings["held"] =>
  held?.projectId === projectId ? held : { projectId, close: "maybe-open" };

const closeFailed = (
  projectId: ProjectId,
  { retryable }: ReleaseFailureDiagnostic,
): Findings["held"] => ({ projectId, close: "not-closed", retryable });

function afterSwitch(
  findings: Findings,
  { from, to, result }: SwitchFinding,
  read: number,
): Findings {
  const targetNotOpened = withNotOpened(findings, to);
  switch (result?.status) {
    case "target-result":
      // While the open Project is still held, no answer about the target can be trusted.
      if (result.sourceReleased === false) return targetNotOpened;
      return afterOpening({ ...findings, held: undefined }, result.target, read);
    case "release-failed":
      return { ...findings, held: closeFailed(from, result.diagnostic) };
    case "inactive":
    case "project-mismatch":
      return { ...targetNotOpened, held: undefined };
    default:
      return { ...targetNotOpened, held: unconfirmed(findings, from) };
  }
}

/**
 * The harness holds one Project at a time, so a removal that proves which one, or that it holds
 * none, also ends what the window remembered of another as held.
 */
function afterRemoval(findings: Findings, projectId: ProjectId, told: RemovalTold): Findings {
  switch (told.kind) {
    case "closed":
      return { ...withoutFailures(findings, projectId), held: undefined };
    case "not-held": {
      const held = findings.held?.projectId === projectId ? undefined : findings.held;
      return { ...withoutFailures(findings, projectId), held };
    }
    case "not-closed":
      return { ...findings, held: closeFailed(projectId, told.diagnostic) };
    case "held":
    case "unconfirmed":
      return { ...findings, held: unconfirmed(findings, projectId) };
  }
}

/** A list replaces what was seen before it was asked for, and ends a repair it no longer names. */
function afterList(
  findings: Findings,
  projects: Extract<Finding, { kind: "list" }>["projects"],
  read: number,
): Findings {
  const stillNeedRepair = new Set(
    projects.flatMap(({ projectId, storage }) => (needsRepair(storage) ? [projectId] : [])),
  );
  return {
    ...findings,
    seen: new Map([...findings.seen].filter(([, by]) => by.read >= read)),
    repairTried: new Map(
      [...findings.repairTried].filter(([id, by]) => by >= read || stillNeedRepair.has(id)),
    ),
  };
}

/**
 * The findings after one more answer. `read` is the number of the latest list read that had
 * started when it came; for the answer of a list read, its own.
 */
export function found(
  findings: Findings,
  { finding, read }: Readonly<{ finding: Finding; read: number }>,
): Findings {
  switch (finding.kind) {
    case "list":
      return afterList(findings, finding.projects, read);
    case "opening":
      return afterOpening(findings, finding.result, read);
    case "switch":
      return afterSwitch(findings, finding, read);
    case "not-opened":
      return withNotOpened(findings, finding.projectId);
    case "update-started":
      return { ...findings, notUpdated: without(findings.notUpdated, finding.projectId) };
    case "not-updated":
      return {
        ...findings,
        notUpdated: new Map(findings.notUpdated).set(finding.projectId, finding.diagnostic),
      };
    case "not-registered":
      return afterNotRegistered(findings, finding.projectId, read);
    case "removal":
      return afterRemoval(findings, finding.projectId, finding.told);
    case "new-connection":
      return noFindings;
  }
}

/** What the window knows of a row's Project. `view` is given when the centre shows it. */
export type RowContext = Readonly<{
  view: InView | undefined;
  /** Its own update is running. */
  updating: boolean;
  /** The Project whose activation the window still has, so that it can switch from it. */
  switchable: ProjectId | undefined;
  findings: Findings;
}>;

/** The Project as the newest answer describes it. */
export function newest(project: Entry, findings: Findings): Known {
  const seen = findings.seen.get(project.projectId);
  if (seen === undefined) return project;
  // An answer that there is no saved data says nothing about the folder.
  return seen.storage.status === "not-registered"
    ? { ...project, storage: seen.storage }
    : { ...project, storage: seen.storage, repositoryLocation: { status: "present" } };
}

/**
 * How the last close of a Project failed: `not-closed-again` when a new try can work, which needs
 * the activation to switch from.
 */
function closeFailure(
  projectId: ProjectId,
  { findings: { held }, switchable }: Pick<RowContext, "findings" | "switchable">,
): CloseFailure | undefined {
  if (held?.projectId !== projectId || held.close !== "not-closed") return undefined;
  return held.retryable && switchable === projectId ? "not-closed-again" : "not-closed";
}

/** Nobody knows how an update ended after one of these codes. */
const unknownEnds: ReadonlySet<string> = new Set([
  "PROTOCOL_MESSAGE_INVALID",
  "HARNESS_INTERNAL_FAILURE",
]);
/** What a new start of Ragnarok solves. */
const restartHelps: ReadonlySet<string> = new Set([
  "PROJECT_ALREADY_ACTIVE",
  "PROJECT_COORDINATOR_UNAVAILABLE",
]);

/** How an update failed: first whether the same one can work, then what its code tells. */
function updateFailure({ code, retryable }: UpdateProblem): UpdateFailure {
  if (retryable)
    return code === "PROJECT_COORDINATOR_UNAVAILABLE" ? "update-lost" : "update-failed";
  if (unknownEnds.has(code)) return "update-unknown";
  return restartHelps.has(code) ? "update-restart" : "update-refused";
}

/**
 * Whether removing this Project closes it first, as far as the window knows: it is open, or its
 * close failed. One that may still be open is not known to be: the harness tells.
 */
export const closesFirst = (
  projectId: ProjectId,
  { view, findings }: Readonly<{ view: InView | null; findings: Findings }>,
): boolean =>
  (view?.projectId === projectId && view.mode === "active") ||
  (findings.held?.projectId === projectId && findings.held.close === "not-closed");

/** Data that needs repair, as only a list says it: an opening can still help. */
const repairListed = (view: InView | undefined): RowText => {
  const listed = { tone: "blood", words: conditions["recovery-required"].words } as const;
  return view?.mode === "active"
    ? listed
    : { ...listed, solution: "Open it again: Ragnarok first clears an interrupted update." };
};

/** The data fault of a row. Only an opening tells that a repair cannot work. */
function rowDataFault(
  { projectId, storage }: Known,
  { view, findings }: RowContext,
): RowText | undefined {
  switch (storage.status) {
    case "healthy":
      return undefined;
    case "safe-mode": {
      const fault = safeModeFault(storage.canonical, storage.runtime);
      if (fault === undefined) return undefined;
      return fault === "recovery-required" && !findings.repairTried.has(projectId)
        ? repairListed(view)
        : conditions[fault];
    }
    case "unavailable":
      return conditions.unavailable;
    default:
      return storageFaults[storage.status];
  }
}

/** The row of the open Project, with no known fault. */
const openText = ({ readOnly }: InView): RowText =>
  readOnly
    ? {
        tone: "frost",
        words: "Open, read-only",
        solution: "Another Ragnarok window is using it.",
      }
    : { tone: "frost", words: "Open" };

/** The row of a Project with no known fault that is not open: calm unless a try says otherwise. */
function idleText({ projectId, storage }: Known, { held, ...findings }: Findings): RowText {
  // With no fault, a storage that is not healthy waits only for the Project's own update.
  const waits = storage.status !== "healthy";
  const failed = waits ? findings.notUpdated.get(projectId) : undefined;
  if (failed !== undefined) return conditions[updateFailure(failed)];
  if (held?.projectId === projectId)
    return { tone: "blood", words: "May still be open", solution: "Open it again to check." };
  if (findings.notOpened.has(projectId))
    return { tone: "blood", words: "Didn't finish opening", solution: "Open it again to try." };
  return { tone: "accepted", words: waits ? "Updates when opened" : "Ready to open" };
}

/** What the row says of its folder, its data and its last tries; the first fault gives it. */
function restingText(project: Known, context: RowContext): RowText {
  const { view, findings } = context;
  const folder = folderFault(project.repositoryLocation);
  const data = rowDataFault(project, context);
  if (view?.mode === "active") return folder ?? data ?? openText(view);
  if (project.registration === "incomplete")
    return {
      tone: "broken",
      words: interruptedAdd,
      solution: "This version can't finish adding it, so it can't be opened.",
    };
  /** What the row says once its folder has no fault. */
  const behind = data ?? idleText(project, findings);
  if (folder === undefined) return behind;
  // Dim is for a folder that waits for the person while nothing else is wrong; never for a failure.
  const waits = folder.tone === "amber" && view === undefined && behind.tone === "accepted";
  return waits ? { ...folder, tone: "dim" } : folder;
}

/**
 * How a row's Project is; the first match gives it. A row is calm only when it is proved: ready,
 * waiting for its own update, updating, or open with no known fault. Of several faults only one
 * shows, with its own tone.
 */
export function rowState(project: Known, context: RowContext): RowState {
  const { view, updating, switchable, findings } = context;
  const opens = canOpen(project);
  // Only its own row can ask for the close again, so a row that cannot be opened cannot.
  const closing = closeFailure(project.projectId, {
    findings,
    switchable: opens ? switchable : undefined,
  });
  const running = view !== undefined && updating ? "updating" : undefined;
  const condition = closing ?? running;
  const text: RowText =
    condition === undefined ? restingText(project, context) : conditions[condition];
  const details =
    text.more && view === undefined && opens ? "Open it to see the details." : undefined;
  const solution = [text.solution, details].filter((part) => part !== undefined).join(" ");
  return { tone: text.tone, words: text.words, solution: solution === "" ? undefined : solution };
}

/** A Project in view that cannot be written, with what its last answer said. */
export type UnwritableView = Readonly<{ projectId: ProjectId }> &
  (
    | Readonly<{
        mode: "safe-mode";
        canonical: ProjectDatabaseHealth;
        runtime: ProjectDatabaseHealth;
        /** An update changed its saved data just before this opening. */
        updated: boolean;
      }>
    /** It could not be closed. The reason leaves when a new selection starts (D44). */
    | Readonly<{ mode: "release-failed"; diagnostic: ReleaseFailureDiagnostic | undefined }>
  );

/** What the button of the centre asks for: the Project opened again, or its update. */
export type CentreAction = "open" | "update";

/** What the centre says of a Project that does not open normally. */
export type CentreState = Readonly<{
  tone: CentreTone;
  title: string;
  sentence: string;
  /** Given only when the same request can work. */
  action?: CentreAction | undefined;
  /** The code of the fault that the title names. */
  reference?: string | undefined;
  /** The database at fault beside the one that the title names. */
  other?: Database | undefined;
  /** Why the last close or update failed, also when another fault gives the title. */
  failure?: Readonly<{ code: string; message: string }> | undefined;
}>;

type SafeModeView = Extract<UnwritableView, { mode: "safe-mode" }>;

const centreText = (condition: Condition) => {
  const { tone, title, sentence } = conditions[condition];
  return { tone, title, sentence };
};

const codeOf = (health: ProjectDatabaseHealth) =>
  health.status === "healthy" ? undefined : health.diagnostic.code;

/** The centre of data in safe mode, by the same order as the row. */
function safeModeState(view: SafeModeView, findings: Findings): CentreState {
  const failure = findings.notUpdated.get(view.projectId);
  const { canonical, runtime } = view;
  const fault = safeModeFault(canonical.status, runtime.status);
  if (fault === undefined && failure !== undefined)
    return {
      ...centreText(updateFailure(failure)),
      action: failure.retryable ? "update" : undefined,
      reference: failure.code,
      failure,
    };
  const [named, other] = databaseFaults(canonical.status, runtime.status);
  const text = centreText(fault ?? "broken");
  return {
    ...text,
    // The update changed the data, so the sentence cannot say that nothing was.
    sentence: fault === "unavailable" && view.updated ? "Try again in a moment." : text.sentence,
    action: fault === "unavailable" ? "open" : undefined,
    reference: named && codeOf(view[named.database]),
    other: other?.database,
    failure,
  };
}

/**
 * What the centre says, from the same facts and the same words as the row: a close that failed,
 * then a running update, then the data, then an update that failed.
 */
export function centreState(
  view: UnwritableView,
  context: Pick<RowContext, "updating" | "switchable" | "findings">,
): CentreState {
  if (view.mode === "release-failed") {
    const closing = closeFailure(view.projectId, context) ?? "not-closed";
    return {
      ...centreText(closing),
      action: closing === "not-closed-again" ? "open" : undefined,
      reference: view.diagnostic?.code,
      failure: view.diagnostic,
    };
  }
  return context.updating ? centreText("updating") : safeModeState(view, context.findings);
}
