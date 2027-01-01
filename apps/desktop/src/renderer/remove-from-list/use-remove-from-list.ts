import {
  isRegistryBrokenCode,
  type ListRemovalFailure,
  type ProjectId,
  type ProjectRegistrationResult,
  type ReleaseFailureDiagnostic,
} from "@slopstop/protocol";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { unknownResult } from "../add-repository/outcomes.js";
import type { RemovalTold } from "../project-row-state.js";
import { registryBrokenWords } from "../registry-broken-words.js";

export type RemovalTarget = Readonly<{
  projectId: ProjectId;
  name: string;
  /** The short id the row shows beside a name another listed Project has too. */
  shortId?: string | undefined;
}>;

export type RemovalFailure = Readonly<{
  tone: "warn" | "error" | "broken";
  word: string;
  title: string;
  body: string;
  nothing?: string;
  retry: boolean;
  reference: string;
  /** Nobody knows whether the list changed, so it is read again. */
  rereadsList?: true;
}>;

/**
 * `closing` is whether the question says that the Project is closed first. Only then does the
 * removal carry the consent to close it.
 */
export type RemovalScreen =
  | Readonly<{ kind: "idle" }>
  | Readonly<{ kind: "confirm"; target: RemovalTarget; closing: boolean; busy: boolean }>
  | Readonly<{
      kind: "failure";
      target: RemovalTarget;
      failure: RemovalFailure;
      /** What "Try again" asks for. */
      closing: boolean;
    }>;

export type RemovalHost = Readonly<{
  /** The visible Projects in list order, read before the list changes. */
  visibleOrder(): readonly ProjectId[];
  refresh(): Promise<void>;
  /** The harness connection now: an answer that crosses a new one proves nothing any more. */
  connection(): number;
  /** Takes what a removal proved of its Project; called in the update that shows its end. */
  settle(projectId: ProjectId, told: RemovalTold): void;
  /** Focuses the row's Open button; `false` when it is not in the page or cannot take focus. */
  focusProject(projectId: ProjectId): boolean;
  /** Focuses the row's Remove button; `false` when it is not in the page. */
  focusRemove(projectId: ProjectId): boolean;
  focusAdd(): void;
  /** Shows the note of a removal that succeeded; called in the update that takes the Sheet away. */
  showNote(note: string): void;
  announce(message: string): void;
  /** Announces a note about a Sheet that has just closed, after `handBack` has moved focus. */
  announceAfterSheet(message: string, handBack: () => Promise<void>): void;
}>;

/** The removal the person answered: its Project, and whether the question said it is closed. */
type Asked = Readonly<{ target: RemovalTarget; closing: boolean }>;
/** The same once it is sent, with the harness connection it was sent on. */
type Sent = Asked & Readonly<{ connection: number }>;

/** What the removal call gave: its result, or no answer (it rejected, or the harness stopped). */
type RemovalAnswer = ProjectRegistrationResult | Readonly<{ status: "no-answer" }>;

/** The question's first line for a Project that is closed first. */
export const closingLine = "It's open now, so Ragnarok closes it first.";

const unchanged = "Your list was not changed.";
/** The rejections the removal's owner gives; any other rejection is not the removal's. */
const ownerRejections: ReadonlySet<string> = new Set([
  "PROJECT_ACTIVE",
  "PROJECT_NOT_FOUND",
  "REGISTRATION_INCOMPLETE",
]);

/** A result nobody can explain: it never says the list was not changed, and the list is re-read. */
const unknownFailure = (
  reference: string,
  what: string = unknownResult.unexplained,
): RemovalFailure => ({
  tone: "broken",
  word: unknownResult.word,
  title: unknownResult.title,
  body: unknownResult.body(what),
  retry: false,
  reference,
  rereadsList: true,
});

const busyFailure = (title: string): RemovalFailure => ({
  tone: "warn",
  word: "Busy",
  title,
  body: "Another Ragnarok window is updating your Projects. Wait a moment, then try again.",
  nothing: unchanged,
  retry: true,
  reference: "REGISTRY_BUSY",
});

/** The saved list is damaged; `state` says how the Project is now. */
const damagedFailure = (reference: string, state: string): RemovalFailure => ({
  tone: "broken",
  word: "Not removed",
  title: "Saved Projects can't be updated",
  body: `${state} ${registryBrokenWords.problem}, so nothing was removed, changed or reset.`,
  retry: false,
  reference,
});

/** The Project could not be closed: it is neither out of the list nor open and well. */
const notClosedFailure = (
  { code, retryable }: ReleaseFailureDiagnostic,
  name: string,
): RemovalFailure => ({
  tone: "error",
  word: "Not closed",
  title: `${name} couldn't be closed`,
  body: `It's still in your list, and nothing can be saved in it.${retryable ? "" : " Restart Ragnarok, then remove it."}`,
  retry: retryable,
  reference: code,
});

/** The Project was closed, and then the list could not take it out. It says both. */
function closedNotRemovedFailure({ code }: ListRemovalFailure, name: string): RemovalFailure {
  if (code === "REGISTRY_BUSY") return busyFailure(`${name} was closed, but not removed`);
  if (isRegistryBrokenCode(code))
    return damagedFailure(code, `${name} was closed, but is still in your list.`);
  return {
    ...unknownFailure(code),
    body: `${name} was closed, but Ragnarok couldn't confirm that it left the list. Check your Projects list before trying again.`,
  };
}

/** An answer that did not take the Project out of the list. */
type Failed = Exclude<RemovalAnswer, { status: "removed" }>;
/** A failure that does not say by itself how the Project is. */
type Unsaid = Exclude<Failed, { status: "not-closed" | "closed-not-removed" }>;
type Coded = Extract<Unsaid, { code: string }>;
type Closed = "nothing" | "nobody-knows";

/**
 * Whether a removal with the consent closed the Project, for every failure with a code (D13). The
 * harness gives `nothing` only for a failure of its own list step or refusal, before the close;
 * what belongs to another step, or never reached the harness, tells nobody. A new code of the
 * protocol does not compile until it has a place here.
 */
const closedBy: {
  readonly [Status in Coded["status"]]: Readonly<
    Record<Extract<Coded, { status: Status }>["code"], Closed>
  >;
} = {
  broken: {
    REGISTRY_SCHEMA_UNKNOWN: "nothing",
    REGISTRY_SCHEMA_NEWER: "nothing",
    REGISTRY_CORRUPT: "nothing",
    INTERNAL_FAILURE: "nothing",
    PROJECT_REGISTRATION_TRANSPORT_FAILED: "nobody-knows",
  },
  unavailable: {
    REGISTRY_BUSY: "nothing",
    PROJECT_REGISTRATION_UNAVAILABLE: "nobody-knows",
    IDENTITY_CAPABILITY_UNAVAILABLE: "nobody-knows",
    REPOSITORY_INACCESSIBLE: "nobody-knows",
    REPOSITORY_TRUST_REQUIRED: "nobody-knows",
    GIT_UNAVAILABLE: "nobody-knows",
    GIT_CONFIRMATION_REQUIRED: "nobody-knows",
    OBSERVATION_LIMIT_EXCEEDED: "nobody-knows",
    GIT_QUERY_FAILED: "nobody-knows",
  },
  rejected: {
    PROJECT_ACTIVE: "nothing",
    PROJECT_NOT_FOUND: "nothing",
    REGISTRATION_INCOMPLETE: "nothing",
    REGISTRATION_IDEMPOTENCY_CONFLICT: "nothing",
    REPOSITORY_NOT_FOUND: "nobody-knows",
    OBSERVATION_INVALID: "nobody-knows",
    REPOSITORY_INVALID: "nobody-knows",
    NOT_WORKING_TREE: "nobody-knows",
    BARE_REPOSITORY: "nobody-knows",
    REPOSITORY_UNSUPPORTED: "nobody-knows",
    REPOSITORY_IDENTITY_CHANGED: "nobody-knows",
  },
  "pending-recovery": {
    REGISTRY_MISSING_WITH_WITNESS: "nothing",
    OBSERVER_CLEANUP_UNCONFIRMED: "nothing",
    REGISTRATION_INCOMPLETE: "nobody-knows",
    PRIOR_STATE_WITNESS: "nobody-knows",
  },
};

/** The same for every answer with no code: no answer at all, or another step's. */
const closedWithNoCode: Readonly<Record<Exclude<Unsaid, Coded>["status"], Closed>> = {
  "no-answer": "nobody-knows",
  cancelled: "nobody-knows",
  "repository-selected": "nobody-knows",
  "trust-recorded": "nobody-knows",
  "git-prepared": "nobody-knows",
  "git-version-observed": "nobody-knows",
  "identity-queries-recorded": "nobody-knows",
  "proposal-prepared": "nobody-knows",
  registered: "nobody-knows",
  "already-registered": "nobody-knows",
  "belongs-to-project": "nobody-knows",
  "restored-to-list": "nobody-knows",
};

function closedByAny(answer: Unsaid): Closed {
  if (!("code" in answer)) return closedWithNoCode[answer.status];
  const codes: Readonly<Partial<Record<string, Closed>>> = closedBy[answer.status];
  // A code may come under a status it does not belong to.
  return codes[answer.code] ?? "nobody-knows";
}

/** Whether the harness refused the removal because it holds the Project. */
const stillHeld = (answer: Failed): boolean =>
  answer.status === "rejected" && answer.code === "PROJECT_ACTIVE";

/**
 * What a removal that did not happen proves of its Project; `undefined` when nothing new. Only a
 * removal with the consent (`closing`) can have closed it.
 */
function toldBy(answer: Failed, closing: boolean): RemovalTold | undefined {
  if (answer.status === "closed-not-removed") return { kind: "closed" };
  if (answer.status === "not-closed") return { kind: "not-closed", diagnostic: answer.diagnostic };
  if (stillHeld(answer)) return { kind: "held" };
  return closing && closedByAny(answer) === "nobody-knows" ? { kind: "unconfirmed" } : undefined;
}

/**
 * Why a removal did not happen: a failed close, a list that failed after the close, a failure with
 * a code, or the Unknown result.
 */
function removalFailure(answer: Failed, name: string): RemovalFailure {
  if (answer.status === "no-answer")
    return unknownFailure(unknownResult.references.noAnswer, unknownResult.noAnswer);
  if (answer.status === "not-closed") return notClosedFailure(answer.diagnostic, name);
  if (answer.status === "closed-not-removed") return closedNotRemovedFailure(answer.failure, name);
  return "code" in answer
    ? codedFailure(answer, name)
    : unknownFailure(unknownResult.references.unexplained);
}

/**
 * A failure is known only by its status and code together: busy, a damaged registry and the
 * owner's three rejections keep their words; every other one is the Unknown result.
 */
function codedFailure({ status, code }: Coded, name: string): RemovalFailure {
  if (status === "unavailable" && code === "REGISTRY_BUSY")
    return busyFailure(`${name} wasn't removed`);
  if (status === "broken" && isRegistryBrokenCode(code))
    return damagedFailure(code, `${name} is still in your list.`);
  if (status === "rejected" && ownerRejections.has(code))
    return {
      tone: "error",
      word: "Not removed",
      title: `${name} wasn't removed`,
      body: "Ragnarok couldn't remove it from the list.",
      nothing: unchanged,
      retry: false,
      reference: code,
    };
  return unknownFailure(code);
}

/**
 * The rows to try after a removal, nearest first: every following row, then every preceding one.
 * The first whose Open button takes focus gets it; when none does, Add does.
 */
function neighbours(order: readonly ProjectId[], removed: ProjectId): readonly ProjectId[] {
  const index = order.indexOf(removed);
  if (index === -1) return [];
  return [...order.slice(index + 1), ...order.slice(0, index).reverse()];
}

const nothingInFlight = (): void => undefined;

/**
 * Remove from list (option A): confirm in a Sheet, then hide the Project. `ready` is whether the
 * harness is ready: a removal whose call is in flight when it stops being ready ends as the
 * no-answer outcome, so the user is never held in a sheet that cannot close.
 */
export function useRemoveFromList(host: RemovalHost, ready: boolean) {
  const [screen, setScreen] = useState<RemovalScreen>({ kind: "idle" });
  const run = useRef(0);
  /** The removal whose call has not answered yet. */
  const flight = useRef<Readonly<{ run: number; sent: Sent }> | undefined>(undefined);
  const readyNow = useRef(ready);
  readyNow.current = ready;

  const ask = (target: RemovalTarget, closing: boolean) => {
    run.current += 1;
    setScreen({ kind: "confirm", target, closing, busy: false });
  };

  const back = (target: RemovalTarget) => {
    run.current += 1;
    setScreen({ kind: "idle" });
    // The row may have left the page (the list is loading, broken, or no longer holds it).
    if (!host.focusRemove(target.projectId)) host.focusAdd();
  };

  const succeed = ({ target, connection }: Sent, closed: boolean) => {
    const next = neighbours(host.visibleOrder(), target.projectId);
    const note = `${target.name} was ${closed ? "closed and " : ""}removed from the list. Its data is still saved; adding its folder again brings it back.`;
    // The dialog leaves first; the list is read and focus goes back before the page speaks.
    flushSync(() => {
      setScreen({ kind: "idle" });
      if (connection === host.connection())
        host.settle(target.projectId, { kind: closed ? "closed" : "not-held" });
      host.showNote(note);
    });
    host.announceAfterSheet(note, async () => {
      await host.refresh();
      if (!next.some((projectId) => host.focusProject(projectId))) host.focusAdd();
    });
  };

  const fail = ({ target, closing, connection }: Sent, answer: Failed) => {
    const failure = removalFailure(answer, target.name);
    const told = toldBy(answer, closing);
    // Once it was closed, a new try only takes it out of the list.
    setScreen({ kind: "failure", target, failure, closing: closing && told?.kind !== "closed" });
    if (told !== undefined && connection === host.connection()) host.settle(target.projectId, told);
    host.announce(`${failure.word}. ${failure.title}`);
    // A harness that is not ready is not asked; the workspace reads the list when it is back.
    if (failure.rereadsList && readyNow.current) void host.refresh();
  };

  /**
   * The harness holds the Project and the window did not know it: nothing closes without a question
   * that said so, so it is asked again, now with the sentence about closing.
   */
  const askAgain = ({ target, connection }: Sent) => {
    setScreen({ kind: "confirm", target, closing: true, busy: false });
    if (connection === host.connection()) host.settle(target.projectId, { kind: "held" });
    host.announce(closingLine);
  };

  const remove = (asked: Asked) => {
    const { target, closing } = asked;
    const token = ++run.current;
    const sent = { ...asked, connection: host.connection() };
    flight.current = { run: token, sent };
    setScreen({ kind: "confirm", target, closing, busy: true });
    /** Runs `next` only for the run that is still current: a late answer changes nothing. */
    const landed =
      <Value>(next: (value: Value) => void) =>
      (value: Value) => {
        if (token !== run.current) return;
        flight.current = undefined;
        next(value);
      };
    void window.slopstop
      .registerProject({
        step: "remove-from-list",
        projectId: target.projectId,
        ...(closing ? { closeFirst: true } : {}),
      })
      .then(
        landed((result) => {
          if (result.status === "removed") succeed(sent, result.closed === true);
          else if (stillHeld(result) && !closing) askAgain(sent);
          else fail(sent, result);
        }),
        landed(() => fail(sent, { status: "no-answer" })),
      );
  };

  const harnessStopped = useRef(nothingInFlight);
  harnessStopped.current = () => {
    const inFlight = flight.current;
    if (inFlight === undefined || inFlight.run !== run.current) return;
    run.current += 1;
    flight.current = undefined;
    fail(inFlight.sent, { status: "no-answer" });
  };
  useEffect(() => {
    if (!ready) harnessStopped.current();
  }, [ready]);

  return { screen, ask, back, remove };
}
