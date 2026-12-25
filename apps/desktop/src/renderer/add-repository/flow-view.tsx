import type { ReactNode } from "react";
import { RunaIcon } from "../icons/runa-icon.js";
import { Sheet, type SheetMessage } from "../sheet/sheet.js";
import styles from "../sheet/sheet.module.css";
import { sheetHeadingId } from "../shell/focus-headings.js";
import { OutcomeView } from "./outcome-view.js";
import {
  Progress,
  Queries,
  type ScreenOf,
  SheetFoot,
  SheetHead,
  SheetHeading,
  useEscape,
} from "./sheet-parts.js";
import type { Selection, useAddRepository } from "./use-add-repository.js";

type Flow = ReturnType<typeof useAddRepository>;
const gitLabel = (version: string) => `Git ${version}`;

/**
 * One step in the sheet: the head with the folder and the close button, the progress, the body
 * and the foot. Esc is Cancel while the step is idle; while it runs nothing cancels it.
 */
function Step(
  props: Readonly<{
    current: number;
    selection: Selection;
    busy?: boolean;
    primary: string;
    onPrimary(): void;
    onCancel(): void;
    children: ReactNode;
  }>,
) {
  const busy = props.busy === true;
  useEscape(!busy, props.onCancel);
  return (
    <>
      <SheetHead selection={props.selection} close={{ busy, onCancel: props.onCancel }} />
      <Progress current={props.current} />
      <div className={styles["body"]}>{props.children}</div>
      <SheetFoot
        primary={props.primary}
        busy={busy}
        onPrimary={props.onPrimary}
        onCancel={props.onCancel}
      />
    </>
  );
}

function TrustScreen({ screen, flow }: Readonly<{ screen: ScreenOf<"trust">; flow: Flow }>) {
  return (
    <Step
      current={1}
      selection={screen.selection}
      primary="Trust and continue"
      onPrimary={() => flow.trust(screen.selection)}
      onCancel={() => flow.cancel("Cancelled. Nothing was run.")}
    >
      <SheetHeading focusKey="trust">Do you trust this repository?</SheetHeading>
      <p>Confirm this before Ragnarok runs anything on it.</p>
      <p>
        To identify the repository, Git reads its administration folder (<code>.git</code>) and its
        local configuration. That configuration can include other files, even ones outside this
        folder.
      </p>
      <div role="note" className={styles["note"]} data-tone="warn">
        <RunaIcon name="triangle-alert" />
        <strong>This version doesn't protect against a hostile Git configuration</strong>
        <p>
          An include in that configuration can make Windows connect to a network location, such as a
          shared drive. Only continue if you trust where this repository came from.
        </p>
      </div>
      <p>
        {screen.approval === undefined
          ? "Trusting runs nothing by itself. Next, you'll approve the Git program."
          : `Trusting runs nothing by itself. Next, Ragnarok identifies the repository with the Git program you already approved (${gitLabel(screen.approval.version)}).`}
      </p>
      <p>This decision applies only to this folder. Choosing another folder asks again.</p>
    </Step>
  );
}

function GitVersionScreen({
  screen,
  flow,
}: Readonly<{ screen: ScreenOf<"git-version">; flow: Flow }>) {
  return (
    <Step
      current={2}
      selection={screen.selection}
      busy={screen.busy}
      primary="Run version check"
      onPrimary={() => flow.runVersionCheck(screen)}
      onCancel={() => flow.cancel("Cancelled. Git was not run.")}
    >
      <SheetHeading focusKey={`git-version-${screen.busy}`}>Check the Git program</SheetHeading>
      <p>Ragnarok will run this Git program once, only to read its version.</p>
      <div className={styles["program"]}>
        <span>Git program</span>{" "}
        <strong>
          <RunaIcon name="cpu" /> git.exe
        </strong>{" "}
        <code>{screen.git.executablePath}</code>
      </div>
      <p>
        Command: <code>git --version</code>
      </p>
      <p>
        It runs outside the repository, so nothing in <strong>{screen.selection.folder}</strong> is
        read yet.
      </p>
      {screen.busy ? (
        <p role="status" className={styles["busy"]}>
          Checking the Git version…
        </p>
      ) : null}
    </Step>
  );
}

function GitAccessScreen({
  screen,
  flow,
}: Readonly<{ screen: ScreenOf<"git-access">; flow: Flow }>) {
  return (
    <Step
      current={3}
      selection={screen.selection}
      primary="Allow 6 queries"
      onPrimary={() => flow.allowQueries(screen)}
      onCancel={() =>
        flow.cancel("Cancelled. Git only read its own version; no repository query was run.")
      }
    >
      <SheetHeading focusKey="git-access">
        Allow Git to identify {screen.selection.folder}?
      </SheetHeading>
      <p>
        Ragnarok needs six read-only Git queries to recognise this repository and to check whether
        it already belongs to a Project.
      </p>
      <dl className={styles["facts"]}>
        <dt>Git program</dt>
        <dd>
          <code>{screen.git.executablePath}</code>
        </dd>
        <dt>Observed version</dt>
        <dd>
          <code>git version {screen.version}</code>
        </dd>
        <dt>Runs in</dt>
        <dd>{screen.selection.folder}</dd>
      </dl>
      <Queries open={false} />
      <p>
        These queries only read. Ragnarok does not ask Git to change files, run hooks or contact
        remotes. The configuration warning you accepted still applies.
      </p>
      <p>
        This approval covers this Git program and version. If either changes, Ragnarok asks again.
      </p>
    </Step>
  );
}

const nothing = () => undefined;

function PreparingScreen({ screen }: Readonly<{ screen: ScreenOf<"preparing"> }>) {
  return (
    <Step
      current={4}
      selection={screen.selection}
      busy
      primary="Confirm registration"
      onPrimary={nothing}
      onCancel={nothing}
    >
      <SheetHeading focusKey="preparing">Identifying {screen.selection.folder}…</SheetHeading>
      <p role="status" className={styles["busy"]}>
        Running the six read-only queries…
      </p>
      <Queries open />
    </Step>
  );
}

function ProposalScreen({ screen, flow }: Readonly<{ screen: ScreenOf<"proposal">; flow: Flow }>) {
  const { proposal } = screen;
  return (
    <Step
      current={4}
      selection={screen.selection}
      busy={screen.busy}
      primary="Confirm registration"
      onPrimary={() => flow.confirm(screen)}
      onCancel={() => flow.cancel("Cancelled. Nothing was created.")}
    >
      <SheetHeading focusKey={`proposal-${screen.busy}`}>Ready to add {proposal.name}</SheetHeading>
      <p>Check the details, then confirm.</p>
      <dl className={styles["facts"]}>
        <dt>Project name</dt>
        <dd>
          {proposal.name} <span>from the folder name</span>
        </dd>
        <dt>Repository folder</dt>
        <dd>
          <code>{proposal.repositoryDirectory}</code>
        </dd>
        <dt>Working tree</dt>
        <dd>Main working tree</dd>
        <dt>Git</dt>
        <dd>{proposal.gitVersion}</dd>
      </dl>
      <div className={styles["note"]} data-tone="info">
        <RunaIcon name="info" />
        <strong>What confirming does</strong>
        <p>
          Ragnarok creates a Project and its storage on this computer. Your repository is not
          changed.
        </p>
      </div>
      <p>Just before creating the Project, Ragnarok checks the folder and Git again.</p>
      {screen.busy ? (
        <p role="status" className={styles["busy"]}>
          Checking again and creating the Project…
        </p>
      ) : null}
    </Step>
  );
}

/** Whether a step is running and the workspace is busy. */
export function flowRunning(screen: Flow["screen"]): boolean {
  if (screen.kind === "preparing") return true;
  if (screen.kind === "outcome") return screen.busy === true;
  return (screen.kind === "git-version" || screen.kind === "proposal") && screen.busy;
}

/** The current step or outcome, as the sheet's content. */
function SheetContent({ flow }: Readonly<{ flow: Flow }>) {
  const { screen } = flow;
  switch (screen.kind) {
    case "idle":
      return null;
    case "trust":
      return <TrustScreen screen={screen} flow={flow} />;
    case "git-version":
      return <GitVersionScreen screen={screen} flow={flow} />;
    case "git-access":
      return <GitAccessScreen screen={screen} flow={flow} />;
    case "preparing":
      return <PreparingScreen screen={screen} />;
    case "proposal":
      return <ProposalScreen screen={screen} flow={flow} />;
    case "outcome":
      return <OutcomeView screen={screen} onAction={(action) => flow.act(action, screen)} />;
  }
}

/**
 * The add-repository flow as one modal Sheet over the Projects screen, or nothing while the flow
 * is idle. The Sheet stays the same element from the first step to the outcome.
 */
export function AddRepositorySheet(
  props: Readonly<{ flow: Flow; message: SheetMessage; since: number }>,
) {
  const { screen } = props.flow;
  if (screen.kind === "idle") return null;
  return (
    <Sheet
      labelledBy={sheetHeadingId}
      kind={screen.kind === "outcome" ? "outcome" : "step"}
      message={props.message}
      since={props.since}
    >
      <SheetContent flow={props.flow} />
    </Sheet>
  );
}
