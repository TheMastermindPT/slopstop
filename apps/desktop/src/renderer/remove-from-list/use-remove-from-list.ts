import {
  isRegistryBrokenCode,
  type ProjectId,
  type ProjectRegistrationResult,
} from "@slopstop/protocol";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { unknownResult } from "../add-repository/outcomes.js";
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

export type RemovalScreen =
  | Readonly<{ kind: "idle" }>
  | Readonly<{ kind: "confirm"; target: RemovalTarget; busy: boolean }>
  | Readonly<{ kind: "failure"; target: RemovalTarget; failure: RemovalFailure }>;

export type RemovalHost = Readonly<{
  /** The visible Projects in list order, read before the list changes. */
  visibleOrder(): readonly ProjectId[];
  refresh(): Promise<void>;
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

/** What the removal call gave: its result, or no answer (it rejected, or the harness stopped). */
type RemovalAnswer = ProjectRegistrationResult | Readonly<{ status: "no-answer" }>;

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

/**
 * Why a removal did not happen. An answer is known only by its status and code together: busy, a
 * damaged registry and the owner's three rejections keep their words; every other answer, and no
 * answer at all, is the Unknown result.
 */
function removalFailure(answer: RemovalAnswer, name: string): RemovalFailure {
  if (answer.status === "no-answer")
    return unknownFailure(unknownResult.references.noAnswer, unknownResult.noAnswer);
  if (!("code" in answer)) return unknownFailure(unknownResult.references.unexplained);
  const { status, code } = answer;
  if (status === "unavailable" && code === "REGISTRY_BUSY")
    return {
      tone: "warn",
      word: "Busy",
      title: `${name} wasn't removed`,
      body: "Another Ragnarok window is updating your Projects. Wait a moment, then try again.",
      nothing: unchanged,
      retry: true,
      reference: code,
    };
  if (status === "broken" && isRegistryBrokenCode(code))
    return {
      tone: "broken",
      word: "Not removed",
      title: "Saved Projects can't be updated",
      body: `${name} is still in your list. ${registryBrokenWords.problem}, so nothing was removed, changed or reset.`,
      retry: false,
      reference: code,
    };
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
  const flight = useRef<Readonly<{ run: number; target: RemovalTarget }> | undefined>(undefined);
  const readyNow = useRef(ready);
  readyNow.current = ready;

  const ask = (target: RemovalTarget) => {
    run.current += 1;
    setScreen({ kind: "confirm", target, busy: false });
  };

  const back = (target: RemovalTarget) => {
    run.current += 1;
    setScreen({ kind: "idle" });
    // The row may have left the page (the list is loading, broken, or no longer holds it).
    if (!host.focusRemove(target.projectId)) host.focusAdd();
  };

  const succeed = (target: RemovalTarget) => {
    const next = neighbours(host.visibleOrder(), target.projectId);
    const note = `${target.name} was removed from the list. Its data is still saved; adding its folder again brings it back.`;
    // The dialog leaves first; the list is read and focus goes back before the page speaks.
    flushSync(() => {
      setScreen({ kind: "idle" });
      host.showNote(note);
    });
    host.announceAfterSheet(note, async () => {
      await host.refresh();
      if (!next.some((projectId) => host.focusProject(projectId))) host.focusAdd();
    });
  };

  const fail = (target: RemovalTarget, answer: RemovalAnswer) => {
    const failure = removalFailure(answer, target.name);
    setScreen({ kind: "failure", target, failure });
    host.announce(`${failure.word}. ${failure.title}`);
    // A harness that is not ready is not asked; the workspace reads the list when it is back.
    if (failure.rereadsList && readyNow.current) void host.refresh();
  };

  const remove = (target: RemovalTarget) => {
    const token = ++run.current;
    flight.current = { run: token, target };
    setScreen({ kind: "confirm", target, busy: true });
    /** Runs `next` only for the run that is still current: a late answer changes nothing. */
    const landed =
      <Value>(next: (value: Value) => void) =>
      (value: Value) => {
        if (token !== run.current) return;
        flight.current = undefined;
        next(value);
      };
    void window.slopstop
      .registerProject({ step: "remove-from-list", projectId: target.projectId })
      .then(
        landed((result) => (result.status === "removed" ? succeed(target) : fail(target, result))),
        landed(() => fail(target, { status: "no-answer" })),
      );
  };

  const harnessStopped = useRef(nothingInFlight);
  harnessStopped.current = () => {
    const inFlight = flight.current;
    if (inFlight === undefined || inFlight.run !== run.current) return;
    run.current += 1;
    flight.current = undefined;
    fail(inFlight.target, { status: "no-answer" });
  };
  useEffect(() => {
    if (!ready) harnessStopped.current();
  }, [ready]);

  return { screen, ask, back, remove };
}
