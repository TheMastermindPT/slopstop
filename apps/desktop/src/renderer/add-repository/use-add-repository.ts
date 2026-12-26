import type {
  ProjectId,
  ProjectRegistrationResult,
  RendererRegistrationRequest,
} from "@slopstop/protocol";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  cancelNotes,
  type Outcome,
  type OutcomeAction,
  outcomeFor,
  type StepAnswer,
  unsettledOutcomeFor,
} from "./outcomes.js";

export type Selection = Readonly<{
  repositorySelectionId: string;
  directory: string;
  folder: string;
  /** The per-folder trust decision (D6), recorded when the user trusts this folder. */
  trustId: string;
}>;
type GitProgram = Readonly<{ selectionId: string; executablePath: string }>;
/** Git approval (D8): reusable across folders until the program changes or can't start. */
export type GitApproval = GitProgram &
  Readonly<{ observationId: string; identityQueryConsentId: string; version: string }>;
type Preparation = Extract<RendererRegistrationRequest, { step: "prepare" }>;
type Proposal = Extract<ProjectRegistrationResult, { status: "proposal-prepared" }>;

export type FlowScreen =
  | Readonly<{ kind: "idle" }>
  | Readonly<{ kind: "trust"; selection: Selection; approval?: GitApproval; busy: boolean }>
  | Readonly<{ kind: "git-version"; selection: Selection; git: GitProgram; busy: boolean }>
  | Readonly<{
      kind: "git-access";
      selection: Selection;
      git: GitProgram;
      observationId: string;
      version: string;
      busy: boolean;
    }>
  | Readonly<{ kind: "preparing"; selection: Selection; approval: GitApproval }>
  | Readonly<{
      kind: "proposal";
      selection: Selection;
      preparation: Preparation;
      proposal: Proposal;
      busy: boolean;
    }>
  | Readonly<{
      kind: "outcome";
      outcome: Outcome;
      selection?: Selection;
      /** "Try again" runs the step again: the outcome stays, and its buttons wait. */
      busy?: boolean;
    }>;

export type FlowHost = Readonly<{
  focusAdd(): void;
  registered(projectId: ProjectId): void;
  /**
   * An outcome asks for the list to be read again. One about `projectId` needs only its row: a list
   * that shows it already stays, so the outcome's Show has its row at once.
   */
  restored(projectId?: ProjectId): void;
  /** Opens the Project, or answers why it cannot now. */
  open(projectId: ProjectId): string | undefined;
  /** Moves focus to the Project's row, or answers why it is not in the page. */
  show(projectId: ProjectId): string | undefined;
  /** Shows the note of how the add ended; called in the update that takes the Sheet away. */
  showNote(note: string): void;
  announce(message: string): void;
  /** Announces a note about a Sheet that has just closed, after `handBack` has moved focus. */
  announceAfterSheet(message: string, handBack: () => void): void;
}>;

const nothingInFlight = (): void => undefined;

const folderName = (directory: string) =>
  directory
    .split(/[\\/]/)
    .filter((segment) => segment.length > 0)
    .pop() ?? directory;

/**
 * The add-repository flow: one screen at a time, each step a preload request. `ready` is whether
 * the harness is ready: a run with a registration call in flight when it stops being ready ends
 * as the no-answer outcome (D21), so the user is never held in a sheet that cannot close.
 */
export function useAddRepository(host: FlowHost, ready: boolean) {
  const [screen, setScreen] = useState<FlowScreen>({ kind: "idle" });
  const approval = useRef<GitApproval | undefined>(undefined);
  const run = useRef(0);
  /** The run whose folder choice has not answered yet: no Sheet shows, but an add has started. */
  const [choosing, setChoosing] = useState<number | undefined>(undefined);
  /** How many registration calls of one run have not answered yet. */
  const flights = useRef({ run: 0, count: 0 });
  const readyNow = useRef(ready);
  readyNow.current = ready;
  /**
   * The latest render's host. An answer, and a step that is repeated, can come many renders after
   * the step's own: its host would still read the list of a harness that has stopped since.
   */
  const hostNow = useRef(host);
  hostNow.current = host;
  /** Makes the latest step's call again: each step sets it as it starts, for "Try again". */
  const repeatStep = useRef(nothingInFlight);
  /**
   * The add sent its confirmation and nothing settled it since: the Project may exist, whichever
   * later step fails or is cancelled. A new add, or a proposal (the harness found nothing saved),
   * settles it; every other settling answer ends the add.
   */
  const unsettled = useRef(false);
  const outcomeNow = (answer: StepAnswer, name: string) =>
    unsettled.current ? unsettledOutcomeFor(answer, name) : outcomeFor(answer, name);
  const register = (request: RendererRegistrationRequest) => {
    const token = run.current;
    if (flights.current.run !== token) flights.current = { run: token, count: 0 };
    flights.current.count += 1;
    const landed = () => {
      if (flights.current.run === token) flights.current.count -= 1;
    };
    // A harness that is not ready is not asked: the step gets no answer at once, so a modal sheet
    // never waits on a call nobody may answer.
    const call = readyNow.current
      ? window.slopstop.registerProject(request)
      : Promise.reject<ProjectRegistrationResult>(new Error("The harness is not ready."));
    // Counted down before the step's own handler runs, which may make the run's next call.
    void call.then(landed, landed);
    return call;
  };

  // Each async step belongs to the run that started it; a cancelled run ignores late answers
  // and late rejections alike.
  const guarded =
    <Settled>(token: number, next: (settled: Settled) => void) =>
    (settled: Settled) => {
      if (token === run.current) next(settled);
    };

  const finish = (outcome: Outcome, rest: Readonly<{ selection?: Selection }> = {}) => {
    if (outcome.forgetsGit) approval.current = undefined;
    // The one place that decides a re-read for an outcome; no step handler does.
    if (outcome.rereadsList) hostNow.current.restored(outcome.projectId);
    setScreen({ kind: "outcome", outcome, ...rest });
    hostNow.current.announce(`${outcome.word}. ${outcome.title}`);
  };

  // A call that rejected ends the wait. It is the second argument of the same `then` as the
  // answer handler, never a `catch` after it: a fault thrown by an answer handler is not "no answer".
  // The outcome keeps the folder the step was about; only a failed folder choice has none.
  const noAnswer = (selection?: Selection) => () =>
    finish(outcomeNow({ status: "no-answer" }, ""), selection === undefined ? {} : { selection });

  const prepare = (selection: Selection, granted: GitApproval) => {
    const token = run.current;
    repeatStep.current = () => prepare(selection, granted);
    setScreen({ kind: "preparing", selection, approval: granted });
    const preparation: Preparation = {
      step: "prepare",
      preparationRequestId: crypto.randomUUID(),
      selectionId: granted.selectionId,
      observationId: granted.observationId,
      identityQueryConsentId: granted.identityQueryConsentId,
      repositorySelectionId: selection.repositorySelectionId,
      trustId: selection.trustId,
    };
    void register(preparation).then(
      guarded(token, (result) => {
        if (result.status !== "proposal-prepared")
          return finish(outcomeNow(result, selection.folder), { selection });
        unsettled.current = false;
        setScreen({ kind: "proposal", selection, preparation, proposal: result, busy: false });
        hostNow.current.announce(`Ready to add ${result.name}.`);
      }),
      guarded(token, noAnswer(selection)),
    );
  };

  const prepareGit = (selection: Selection) => {
    const token = run.current;
    repeatStep.current = () => prepareGit(selection);
    void register({ step: "prepare-git" }).then(
      guarded(token, (git) => {
        if (git.status !== "git-prepared")
          return finish(outcomeNow(git, selection.folder), { selection });
        setScreen({ kind: "git-version", selection, git, busy: false });
      }),
      guarded(token, noAnswer(selection)),
    );
  };

  const start = () => {
    run.current += 1;
    const token = run.current;
    repeatStep.current = start;
    unsettled.current = false;
    setChoosing(token);
    // The choice ended, whatever it answered and whichever run is current by then.
    const chosen = () => setChoosing((current) => (current === token ? undefined : current));
    const choice = window.slopstop.chooseRepository();
    void choice.then(chosen, chosen);
    void choice.then(
      guarded(token, (choice) => {
        if (choice.status === "cancelled") {
          setScreen({ kind: "idle" });
          hostNow.current.focusAdd();
          return;
        }
        if (choice.status !== "repository-selected") return finish(outcomeNow(choice, ""));
        const selection = {
          repositorySelectionId: choice.repositorySelectionId,
          directory: choice.directory,
          folder: folderName(choice.directory),
          trustId: crypto.randomUUID(),
        };
        setScreen(
          approval.current === undefined
            ? { kind: "trust", selection, busy: false }
            : { kind: "trust", selection, approval: approval.current, busy: false },
        );
      }),
      guarded(token, noAnswer()),
    );
  };

  /**
   * Makes a consent step wait for its answer, so a second press sends nothing. "Try again" repeats
   * the step under its outcome, whose own buttons wait already: that outcome stays.
   */
  const waitOn = (current: Extract<FlowScreen, { kind: "trust" | "git-access" }>) =>
    setScreen((shown) => (shown.kind === "outcome" ? shown : { ...current, busy: true }));

  const trust = (current: Extract<FlowScreen, { kind: "trust" }>) => {
    const token = run.current;
    const { selection } = current;
    repeatStep.current = () => trust(current);
    waitOn(current);
    void register({
      step: "decide-trust",
      repositorySelectionId: selection.repositorySelectionId,
      trustId: selection.trustId,
      decision: "accepted",
    }).then(
      guarded(token, (trusted) => {
        if (trusted.status !== "trust-recorded")
          return finish(outcomeNow(trusted, selection.folder), { selection });
        if (approval.current !== undefined) return prepare(selection, approval.current);
        prepareGit(selection);
      }),
      guarded(token, noAnswer(selection)),
    );
  };

  const runVersionCheck = (current: Extract<FlowScreen, { kind: "git-version" }>) => {
    const token = run.current;
    repeatStep.current = () => runVersionCheck(current);
    setScreen({ ...current, busy: true });
    void register({
      step: "decide-git-version",
      selectionId: current.git.selectionId,
      executableConsentId: crypto.randomUUID(),
      decision: "accepted",
    }).then(
      guarded(token, (version) => {
        if (version.status !== "git-version-observed")
          return finish(outcomeNow(version, current.selection.folder), {
            selection: current.selection,
          });
        setScreen({
          kind: "git-access",
          selection: current.selection,
          git: current.git,
          observationId: version.observationId,
          version: version.version,
          busy: false,
        });
      }),
      guarded(token, noAnswer(current.selection)),
    );
  };

  const allowQueries = (current: Extract<FlowScreen, { kind: "git-access" }>) => {
    const token = run.current;
    repeatStep.current = () => allowQueries(current);
    waitOn(current);
    const granted: GitApproval = {
      ...current.git,
      observationId: current.observationId,
      identityQueryConsentId: crypto.randomUUID(),
      version: current.version,
    };
    void register({
      step: "decide-identity-queries",
      selectionId: granted.selectionId,
      observationId: granted.observationId,
      identityQueryConsentId: granted.identityQueryConsentId,
      decision: "accepted",
    }).then(
      guarded(token, (recorded) => {
        if (recorded.status !== "identity-queries-recorded")
          return finish(outcomeNow(recorded, current.selection.folder), {
            selection: current.selection,
          });
        approval.current = granted;
        prepare(current.selection, granted);
      }),
      guarded(token, noAnswer(current.selection)),
    );
  };

  const confirm = (current: Extract<FlowScreen, { kind: "proposal" }>) => {
    const token = run.current;
    repeatStep.current = () => confirm(current);
    unsettled.current = true;
    setScreen({ ...current, busy: true });
    const { step: _step, ...preparation } = current.preparation;
    void register({
      step: "confirm",
      requestId: crypto.randomUUID(),
      ...preparation,
      proposalId: current.proposal.proposalId,
      proposalFingerprint: current.proposal.proposalFingerprint,
    }).then(
      guarded(token, (result) => {
        if (result.status === "registered") hostNow.current.registered(result.projectId);
        finish(outcomeNow(result, current.proposal.name), { selection: current.selection });
      }),
      guarded(token, noAnswer(current.selection)),
    );
  };

  /** Closes the Sheet; `usual` is the note it leaves, unless the add may have created the Project. */
  const cancel = (usual?: string) => {
    run.current += 1;
    const note = usual !== undefined && unsettled.current ? cancelNotes.unsettled : usual;
    // The Sheet leaves first: focus goes back to the page, and only then is the note announced there.
    flushSync(() => {
      setScreen({ kind: "idle" });
      if (note !== undefined) host.showNote(note);
    });
    if (note === undefined) host.focusAdd();
    else host.announceAfterSheet(note, host.focusAdd);
  };

  type OutcomeScreen = Extract<FlowScreen, { kind: "outcome" }>;
  // Leaves the outcome for the workspace, then hands the Project to the host. A host that refuses
  // says why: the page speaks it, and focus goes to Add, so the press never ends in silence.
  const toProject =
    (forward: (projectId: ProjectId) => string | undefined) => (current: OutcomeScreen) => {
      const { projectId } = current.outcome;
      if (projectId === undefined) return cancel();
      // The Sheet leaves first: the page's progress text is written after the dialog has left.
      flushSync(() => setScreen({ kind: "idle" }));
      const refusal = forward(projectId);
      if (refusal !== undefined) host.announceAfterSheet(refusal, host.focusAdd);
    };
  // With no folder, the choice itself is what failed: it is asked for again.
  const withSelection = (next: (selection: Selection) => void) => (current: OutcomeScreen) =>
    current.selection === undefined ? start() : next(current.selection);
  const retryPreparation = withSelection((selection) =>
    approval.current === undefined ? prepareGit(selection) : prepare(selection, approval.current),
  );
  const actions: Record<OutcomeAction, (current: OutcomeScreen) => void> = {
    open: toProject(host.open),
    show: toProject(host.show),
    "add-another": start,
    "choose-another": start,
    back: () => cancel(),
    cancel: () => cancel(cancelNotes.created),
    "retry-git": withSelection(prepareGit),
    "check-git": withSelection(prepareGit),
    "retry-preparation": retryPreparation,
    "retry-step": (current) => {
      // A step with a running screen of its own replaces this one in the same update.
      setScreen({ ...current, busy: true });
      repeatStep.current();
    },
  };
  const act = (action: OutcomeAction, current: OutcomeScreen) => actions[action](current);

  // The harness stopped being ready: a run that still waits for an answer gets none. Its late
  // answer, if one ever comes, belongs to a run that is over.
  const harnessStopped = useRef(nothingInFlight);
  harnessStopped.current = () => {
    if (flights.current.run !== run.current || flights.current.count === 0) return;
    run.current += 1;
    noAnswer("selection" in screen ? screen.selection : undefined)();
  };
  useEffect(() => {
    if (!ready) harnessStopped.current();
  }, [ready]);

  return {
    screen,
    /** The folder choice is pending: the add has started and shows no Sheet yet. */
    choosing: choosing !== undefined,
    start,
    trust,
    runVersionCheck,
    allowQueries,
    confirm,
    cancel,
    act,
  };
}
