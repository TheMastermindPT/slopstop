import {
  isRegistryBrokenCode,
  type ProjectId,
  type ProjectRegistrationResult,
} from "@slopstop/protocol";
import { interruptedAdd } from "../project-row-state.js";
import { registryBrokenWords } from "../registry-broken-words.js";

export type OutcomeAction =
  | "open"
  | "add-another"
  | "choose-another"
  | "back"
  | "show"
  | "retry-preparation"
  | "retry-step"
  | "retry-git"
  | "check-git"
  | "cancel";

/** `broken` is for an outcome nobody can explain; a known failure is `error`. */
type OutcomeTone = "success" | "neutral" | "warn" | "error" | "broken";

export type Outcome = Readonly<{
  tone: OutcomeTone;
  word: string;
  title: string;
  body: readonly string[];
  /** What the failure left: that nothing was created, or, after a confirmation, what may exist. */
  nothing?: string;
  actions: readonly OutcomeAction[];
  reference?: string;
  projectId?: ProjectId;
  /** The Project the outcome refers to, for its Open and Show actions. */
  projectName?: string;
  /** Clears the remembered Git approval: the program changed or can't be started. */
  forgetsGit?: boolean;
  /** The Projects list may no longer match what is shown; it must be read again. */
  rereadsList?: boolean;
}>;

const created = "Nothing was created.";
const mayExist = "The Project may already be in your list.";
const notAdded = "Not added";
const leave: readonly OutcomeAction[] = ["choose-another", "back"];

/** A step's answer: the harness result, or a preload call that rejected (IPC failure or decode). */
export type StepAnswer = ProjectRegistrationResult | Readonly<{ status: "no-answer" }>;

type Coded = Extract<ProjectRegistrationResult, { code: string }>;
/** The protocol's codes: a misspelt lookup key does not compile. */
type Code = Coded["code"];
type FixedOutcome = Omit<Outcome, "reference" | "projectId">;

const invalidFolder: ReadonlySet<string> = new Set<Code>([
  "NOT_WORKING_TREE",
  "BARE_REPOSITORY",
  "REPOSITORY_INVALID",
]);

// Outcomes that only depend on the code; each carries the code as its reference.
const byCode: Readonly<Partial<Record<Code, (name: string) => FixedOutcome>>> = {
  REGISTRATION_INCOMPLETE: (name) => ({
    tone: "warn",
    word: "Needs recovery",
    title: `Adding ${name} was interrupted`,
    body: [
      `Ragnarok stopped before the Project was fully created. It appears in your list as “${interruptedAdd}”.`,
      "Recovery is not available in this version, so this repository stays blocked for now. Nothing was deleted.",
    ],
    actions: ["back"],
    rereadsList: true,
  }),
  REPOSITORY_NOT_FOUND: () => ({
    tone: "error",
    word: notAdded,
    title: "The selected folder can't be found",
    body: ["It may have been moved, renamed or deleted after you chose it."],
    nothing: created,
    actions: leave,
  }),
  REPOSITORY_INACCESSIBLE: () => ({
    tone: "error",
    word: notAdded,
    title: "Ragnarok can't open this folder",
    body: ["Windows denied access to it. Check the folder's permissions, then try again."],
    nothing: created,
    actions: ["retry-preparation", "choose-another"],
  }),
  GIT_QUERY_FAILED: () => ({
    tone: "error",
    word: notAdded,
    title: "Git couldn't read this folder as a repository",
    body: [
      "The folder may not be a Git repository, or Git may have refused its configuration. Git's own messages are not shown here.",
    ],
    nothing: created,
    actions: leave,
  }),
  IDENTITY_CAPABILITY_UNAVAILABLE: () => ({
    tone: "error",
    word: "Not supported",
    title: "Ragnarok can't identify this drive reliably",
    body: [
      "Projects need a local drive whose folders keep a stable identity. Network and virtual drives are not supported in this version.",
    ],
    nothing: created,
    actions: leave,
  }),
  REPOSITORY_IDENTITY_CHANGED: () => ({
    tone: "error",
    word: notAdded,
    title: "The folder changed since it was checked",
    body: ["Something went wrong while checking it."],
    nothing: created,
    actions: leave,
  }),
  GIT_CONFIRMATION_REQUIRED: () => ({
    tone: "warn",
    word: "Confirmation needed",
    title: "Confirm Git again",
    body: [
      "The Git program changed since you approved it, for example after an update. Ragnarok won't run it until you check it again.",
    ],
    nothing: created,
    actions: ["check-git", "cancel"],
    forgetsGit: true,
  }),
  GIT_UNAVAILABLE: () => ({
    tone: "error",
    word: "Git unavailable",
    title: "Git can't be started",
    body: ["Ragnarok couldn't find or start Git. Install Git for Windows, then try again."],
    nothing: "Nothing in the repository was read.",
    actions: ["retry-git", "cancel"],
    forgetsGit: true,
  }),
  REGISTRY_BUSY: () => ({
    tone: "warn",
    word: "Busy",
    title: "Projects are busy",
    body: ["Another Ragnarok window is updating your Projects. Wait a moment, then try again."],
    nothing: created,
    actions: ["retry-step", "cancel"],
  }),
};

const invalidFolderOutcome: FixedOutcome = {
  tone: "error",
  word: notAdded,
  title: "This folder can't be added as a Project",
  body: [
    "Choose the repository's working folder: the one that contains your checked-out files. A .git folder or a bare repository can't be added.",
  ],
  nothing: created,
  actions: leave,
};

/**
 * The words of a result nobody can explain, and of a step that got no answer. The add flow and the
 * removal both say them; this is their one owner.
 */
export const unknownResult = {
  word: "Unknown result",
  title: "Ragnarok couldn't confirm what happened",
  unexplained: "Ragnarok got an answer it can't explain.",
  noAnswer: "Ragnarok got no answer for this step.",
  /** The whole body: what happened, then what to do. */
  body: (what: string) => `${what} Check your Projects list before trying again.`,
  references: { unexplained: "UNKNOWN_RESULT", noAnswer: "NO_ANSWER" },
} as const;

/**
 * An answer the renderer has no words for: it can't say that nothing was created, so the list
 * is read again and the reference is all the user gets to report.
 */
function unknownOutcome(reference: string, what: string = unknownResult.unexplained): Outcome {
  return {
    tone: "broken",
    word: unknownResult.word,
    title: unknownResult.title,
    body: [unknownResult.body(what)],
    actions: ["back"],
    reference,
    rereadsList: true,
  };
}

/**
 * A damaged registry is a known cause, in the list's own words: nothing was changed. The list is
 * read again so the sidebar says the same.
 */
function registryBrokenOutcome(reference: string): Outcome {
  return {
    tone: "error",
    word: notAdded,
    title: registryBrokenWords.title,
    body: [registryBrokenWords.body],
    actions: ["back"],
    reference,
    rereadsList: true,
  };
}

function codedOutcome(result: Coded, name: string): Outcome {
  if (isRegistryBrokenCode(result.code)) return registryBrokenOutcome(result.code);
  if (invalidFolder.has(result.code)) return { ...invalidFolderOutcome, reference: result.code };
  // The code may be outside the union at run time (a newer harness); only own keys count.
  const known = Object.hasOwn(byCode, result.code) ? byCode[result.code] : undefined;
  if (known === undefined) return unknownOutcome(result.code);
  return { ...known(name), reference: result.code };
}

// The owning Project is hidden, so there is nothing to show; the text says how to bring it
// back, and the way forward (another folder) comes first.
function hiddenOwnerOutcome(name: string): Outcome {
  return {
    tone: "neutral",
    word: notAdded,
    title: "This worktree is part of a Project you removed from your list",
    body: [
      `This worktree belongs to Project ${name}, which is hidden from your list. Add ${name}'s own folder again to bring it back. Adding further worktrees is not supported yet.`,
    ],
    nothing: "Nothing was created or changed.",
    actions: leave,
  };
}

/** The outcome screen for a registration result that ends the flow. */
export function outcomeFor(result: StepAnswer, name: string): Outcome {
  switch (result.status) {
    case "no-answer":
      return unknownOutcome(unknownResult.references.noAnswer, unknownResult.noAnswer);
    case "registered":
      return {
        tone: "success",
        word: "Added",
        title: `${result.name} was added`,
        body: ["It is now in your Projects list. Opening it checks access to its local storage."],
        actions: ["open", "add-another"],
        projectId: result.projectId,
        projectName: result.name,
      };
    case "already-registered":
      return {
        tone: "neutral",
        word: "Already registered",
        title: `${result.name} is already registered`,
        body: [
          `This folder already belongs to Project ${result.name}. No second Project was created.`,
        ],
        actions: ["open", "back"],
        projectId: result.projectId,
        projectName: result.name,
        rereadsList: true,
      };
    case "restored-to-list":
      return {
        tone: "success",
        word: "Back in your list",
        title: `${result.name} is back in your list`,
        body: [
          "This folder was already registered, so Ragnarok brought back the same Project with its saved data. No second Project was created.",
        ],
        actions: ["open", "back"],
        projectId: result.projectId,
        projectName: result.name,
        rereadsList: true,
      };
    case "belongs-to-project":
      if (result.hiddenFromList === true) return hiddenOwnerOutcome(result.name);
      return {
        tone: "neutral",
        word: notAdded,
        title: "This worktree is part of a Project you already have",
        body: [
          `This worktree belongs to Project ${result.name}. Adding further worktrees is not supported yet.`,
        ],
        nothing: "Nothing was created or changed.",
        actions: ["show", "back"],
        projectId: result.projectId,
        projectName: result.name,
        rereadsList: true,
      };
    default:
      // No code and not a status of its own: a step's `cancelled`, or a status out of place.
      return "code" in result
        ? codedOutcome(result, name)
        : unknownOutcome(unknownResult.references.unexplained);
  }
}

/**
 * The outcome of an answer in an add whose confirmation was sent and is not settled. A failure can
 * come after the harness saved the Project, in whole or in part, and its code does not tell: such an
 * outcome never says that nothing was created or changed, and the list is read again.
 */
export function unsettledOutcomeFor(result: StepAnswer, name: string): Outcome {
  if (!("code" in result)) return outcomeFor(result, name);
  if (isRegistryBrokenCode(result.code))
    return unknownOutcome(result.code, registryBrokenWords.cause);
  const outcome = outcomeFor(result, name);
  if (outcome.nothing === undefined) return outcome;
  const word = outcome.word === notAdded ? unknownResult.word : outcome.word;
  return { ...outcome, word, nothing: mayExist, rereadsList: true };
}

/** The notes a cancelled add leaves on the page: the usual one of an outcome, and the unsettled one. */
export const cancelNotes = {
  created: `Cancelled. ${created}`,
  unsettled: `Cancelled. ${mayExist}`,
} as const;
