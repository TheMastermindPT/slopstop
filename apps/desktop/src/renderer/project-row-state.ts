import type {
  CanonicalProjectActivationResult,
  CanonicalProjectSwitchResult,
  ProjectDatabaseHealth,
  ProjectId,
  ReleaseFailureDiagnostic,
} from "@slopstop/protocol";
import type { Entry } from "./projects-list.js";
import { onlyUpdateMissing } from "./use-project-upgrade.js";

/**
 * What kind of state a row is in (D9). Calm: `accepted` is ready or updates itself, `frost` is open
 * or working. A fault: only the person can solve `amber`; `blood` failed, and Refresh or opening it
 * can solve it; `broken` should not happen and neither of them repairs it. `dim` is a folder that
 * waits for the person while nothing else is wrong.
 */
type Tone = "accepted" | "frost" | "amber" | "blood" | "broken" | "dim";

/** A row's tone and its one state line. */
export type RowState = Readonly<{ tone: Tone; line: string }>;

const amber = (line: string) => ({ tone: "amber", line }) as const;
const blood = (line: string) => ({ tone: "blood", line }) as const;
const broken = (line: string) => ({ tone: "broken", line }) as const;

/** How the list names an interrupted add; the add flow's outcome quotes it. */
export const interruptedAdd = "Adding it was interrupted";

type Folder = Entry["repositoryLocation"];
type FolderUnavailable = Extract<Folder, { status: "unavailable" }>;

const folderFaults = {
  missing: amber("Folder not found. Put it back, then use Refresh."),
  changed: amber("A different folder is in its place. Put the original back, then use Refresh."),
  invalid: amber("A file is where its folder was. Put the folder back, then use Refresh."),
  broken: blood("Its folder couldn't be checked. Use Refresh to try again."),
} satisfies Record<
  Exclude<Folder["status"], "present" | "not-bound" | FolderUnavailable["status"]>,
  RowState
>;

const unavailableFolders = {
  REPOSITORY_INACCESSIBLE: amber(
    "Windows denied access to its folder. Check the folder's permissions.",
  ),
  IDENTITY_CAPABILITY_UNAVAILABLE: amber("Its folder is on a drive Ragnarok doesn't support."),
} satisfies Record<FolderUnavailable["code"], RowState>;

function folderFault(folder: Folder): RowState | undefined {
  if (folder.status === "present" || folder.status === "not-bound") return undefined;
  return folder.status === "unavailable"
    ? unavailableFolders[folder.code]
    : folderFaults[folder.status];
}

/** What is wrong with a Project's saved data; `toOpen` follows it when only its opening tells more. */
type DataFault = RowState & Readonly<{ toOpen?: string }>;
type Unhealthy = Exclude<ProjectDatabaseHealth["status"], "healthy">;

const dataUnavailable = blood("Saved data can't be read right now. Use Refresh to try again.");
const toOpen = "Open it to see why.";

/** Each database fault. Of two, the one with the lower `order` speaks: it is the worse one. */
const databaseFaults = {
  corrupt: { order: 1, ...broken("Saved data is damaged."), toOpen },
  "identity-conflict": { order: 2, ...broken("Saved data doesn't match this Project."), toOpen },
  missing: { order: 3, ...broken("Some saved data is missing."), toOpen },
  broken: {
    order: 4,
    ...broken("Saved data has an unknown problem."),
    toOpen: "Open it for details.",
  },
  // Blood: opening it first discards an update that was interrupted.
  "recovery-required": { order: 5, ...blood("Saved data needs repair."), toOpen },
  "unsupported-newer": {
    order: 6,
    ...amber("Saved by a newer Ragnarok. Update Ragnarok to open it."),
  },
  "migration-required": {
    order: 7,
    ...broken("Saved data needs an update this version can't make."),
  },
  unavailable: { order: 8, ...dataUnavailable },
} satisfies Record<Unhealthy, DataFault & { order: number }>;

type Listed = Entry["storage"];
type ListedSafeMode = Extract<Listed, { status: "safe-mode" }>;
/** The state of a Project's saved data, as a list or an opening gives it. */
type Storage =
  | Readonly<{ status: Exclude<Listed["status"], "safe-mode"> }>
  | Readonly<Pick<ListedSafeMode, "status" | "canonical" | "runtime">>;
/** What a row needs of its Project: the newest state of its data and its folder. */
type Known = Pick<Entry, "projectId" | "registration" | "repositoryLocation"> &
  Readonly<{ storage: Storage }>;

const storageFaults = {
  unavailable: dataUnavailable,
  broken: blood("Saved data couldn't be checked. Use Refresh to try again."),
  "not-registered": broken("No saved data was found for it."),
} satisfies Record<Exclude<Storage["status"], "healthy" | "safe-mode">, DataFault>;

/** The fault of a storage in safe mode; none when only the Project's own update is missing. */
function databaseFault({
  canonical,
  runtime,
}: Extract<Storage, { status: "safe-mode" }>): DataFault | undefined {
  if (onlyUpdateMissing(canonical, runtime)) return undefined;
  // The canonical database's own update is no fault; the runtime database has none to wait for.
  const canonicalFault = canonical === "migration-required" ? "healthy" : canonical;
  const [worst] = [canonicalFault, runtime]
    .flatMap((status) => (status === "healthy" ? [] : [databaseFaults[status]]))
    .sort((one, other) => one.order - other.order);
  return worst ?? databaseFaults.broken;
}

function dataFault(storage: Storage): DataFault | undefined {
  if (storage.status === "healthy") return undefined;
  return storage.status === "safe-mode" ? databaseFault(storage) : storageFaults[storage.status];
}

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

type FailedTry = "not-opened" | "not-updated";

/**
 * What the window found by itself, beside the list it read: it remembers it until a later answer
 * or a new harness connection.
 */
export type Findings = Readonly<{
  /**
   * The one Project that the harness may still hold after a close that failed or that nobody
   * confirmed. The harness holds one Project at a time.
   */
  held: Readonly<{ projectId: ProjectId; close: "not-closed" | "maybe-open" }> | undefined;
  /** For each Project, a try that failed. It never replaces `held`, nor `held` it. */
  failed: ReadonlyMap<ProjectId, FailedTry>;
  /**
   * For each Project, the state of its saved data that an opening gave. It also proves that the
   * folder is there. A list read that started later, so with a higher number, replaces it.
   */
  seen: ReadonlyMap<ProjectId, Readonly<{ storage: Storage; read: number }>>;
}>;

export const noFindings: Findings = { held: undefined, failed: new Map(), seen: new Map() };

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
  | Readonly<{ kind: "list" }>
  /** An opening that is no switch answered. */
  | Readonly<{ kind: "opening"; result: CanonicalProjectActivationResult }>
  | SwitchFinding
  /** A call of the try failed (`not-opened`), or its update did not work. */
  | Readonly<{ kind: FailedTry; projectId: ProjectId }>
  /** A removal ended. */
  | Readonly<{ kind: "removal"; projectId: ProjectId; told: RemovalTold }>
  | Readonly<{ kind: "new-connection" }>;

function withFailed(findings: Findings, projectId: ProjectId, failure?: FailedTry): Findings {
  const failed = new Map(findings.failed);
  if (failure === undefined) failed.delete(projectId);
  else failed.set(projectId, failure);
  return { ...findings, failed };
}

/** An opening that answered active or safe mode proves that the harness holds no other Project. */
function afterOpening(
  findings: Findings,
  result: CanonicalProjectActivationResult,
  read: number,
): Findings {
  const { projectId } = result.request;
  if (result.status !== "active" && result.status !== "safe-mode")
    return withFailed(findings, projectId, "not-opened");
  const storage: Storage =
    result.status === "active"
      ? { status: "healthy" }
      : {
          status: "safe-mode",
          canonical: result.canonicalHealth.status,
          runtime: result.runtimeHealth.status,
        };
  return {
    ...withFailed(findings, projectId),
    held: undefined,
    seen: new Map(findings.seen).set(projectId, { storage, read }),
  };
}

/** A close that nobody confirmed; one already known to have failed stays known. */
const unconfirmed = ({ held }: Findings, projectId: ProjectId): Findings["held"] =>
  held?.projectId === projectId ? held : { projectId, close: "maybe-open" };

function afterSwitch(
  findings: Findings,
  { from, to, result }: SwitchFinding,
  read: number,
): Findings {
  const targetNotOpened = withFailed(findings, to, "not-opened");
  switch (result?.status) {
    case "target-result":
      // While the open Project is still held, no answer about the target can be trusted.
      if (result.sourceReleased === false) return targetNotOpened;
      return afterOpening({ ...findings, held: undefined }, result.target, read);
    case "release-failed":
      return { ...findings, held: { projectId: from, close: "not-closed" } };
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
      return { ...withFailed(findings, projectId), held: undefined };
    case "not-held": {
      const held = findings.held?.projectId === projectId ? undefined : findings.held;
      return { ...withFailed(findings, projectId), held };
    }
    case "not-closed":
      return { ...findings, held: { projectId, close: "not-closed" } };
    case "held":
    case "unconfirmed":
      return { ...findings, held: unconfirmed(findings, projectId) };
  }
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
      return { ...findings, seen: new Map([...findings.seen].filter(([, by]) => by.read >= read)) };
    case "opening":
      return afterOpening(findings, finding.result, read);
    case "switch":
      return afterSwitch(findings, finding, read);
    case "not-opened":
    case "not-updated":
      return withFailed(findings, finding.projectId, finding.kind);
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
  findings: Findings;
}>;

/** The Project as the newest answer describes it. */
export function newest(project: Entry, findings: Findings): Known {
  const seen = findings.seen.get(project.projectId);
  if (seen === undefined) return project;
  return { ...project, storage: seen.storage, repositoryLocation: { status: "present" } };
}

function dataState(project: Known, view: InView | undefined): RowState | undefined {
  const fault = dataFault(project.storage);
  if (fault === undefined) return undefined;
  const { tone, line, toOpen } = fault;
  const opensToTell = toOpen !== undefined && view === undefined && canOpen(project);
  return { tone, line: opensToTell ? `${line} ${toOpen}` : line };
}

/** How the last close of this Project ended, while the harness may still hold it. */
const heldClose = ({ projectId }: Known, { held }: Findings) =>
  held?.projectId === projectId ? held.close : undefined;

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

/** The row of the open Project, with no known fault. */
const openState = ({ readOnly }: InView): RowState => ({
  tone: "frost",
  line: readOnly ? "Open, read-only. Another Ragnarok window is using it." : "Open",
});

/** The row of a Project with no known fault that is not open: calm unless a try says otherwise. */
function idleState(project: Known, findings: Findings): RowState {
  if (heldClose(project, findings) === "maybe-open")
    return blood("It may still be open. Open it again to check.");
  const failed = findings.failed.get(project.projectId);
  if (failed === "not-opened") return blood("Opening it didn't finish. Open it again to try.");
  if (project.storage.status === "healthy") return { tone: "accepted", line: "Ready to open" };
  // With no fault, a storage that is not healthy waits only for the Project's own update.
  return failed === "not-updated"
    ? blood("Not updated yet. Open it again to try.")
    : { tone: "accepted", line: "Updates when opened" };
}

/**
 * The tone and the line of a row; the first match gives the line. A row is calm only when it is
 * proved: ready, waiting for its own update, updating, or open with no known fault. Of several
 * faults only one shows, with its own tone.
 */
export function rowState(project: Known, { view, updating, findings }: RowContext): RowState {
  if (heldClose(project, findings) === "not-closed")
    return blood("Couldn't be closed. Nothing can be saved in it.");
  if (view !== undefined && updating) return { tone: "frost", line: "Updating now…" };
  const folder = folderFault(project.repositoryLocation);
  const data = dataState(project, view);
  if (view?.mode === "active") return folder ?? data ?? openState(view);
  if (project.registration === "incomplete")
    return broken(`${interruptedAdd}, so it can't be opened.`);
  /** What the row says once its folder has no fault. */
  const behind = data ?? idleState(project, findings);
  if (folder === undefined) return behind;
  // Dim is for a folder that waits for the person while nothing else is wrong; never for a failure.
  const waits = folder.tone === "amber" && view === undefined && behind.tone === "accepted";
  return waits ? { ...folder, tone: "dim" } : folder;
}
